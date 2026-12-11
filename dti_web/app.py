"""Loopback-only web UI over the same recorded tool used by agents."""

import asyncio
from collections import OrderedDict
from contextlib import asynccontextmanager
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from uuid import uuid4

from filelock import FileLock, Timeout
from starlette.applications import Starlette
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import FileResponse, JSONResponse, RedirectResponse
from starlette.routing import Mount, Route
from starlette.staticfiles import StaticFiles

from dti_tool.__main__ import status
from dti_tool.codex_judge import judge_catalog, judge_saved_run, judge_settings
from dti_tool.models import PROJECT
from dti_tool.profiler import execute_profile
from dti_tool.router import execute_route, plan_pipelines
from dti_tool.profile_structures import structure_catalog
from dti_tool.processes import process_options, request_timeout, terminate_process_tree
from dti_tool.runs import append_event, create_run, fail_run, get_run, list_runs, read_json, run_dir, write_json
from dti_web.examples import load_examples
from dti_web.projects import create_project, get_project, project_index

STATIC = Path(__file__).parent / "static"


def eligible_for_judgment(run):
    return run["status"] in ("success", "partial") and bool(run.get("result"))


def judge_once(run_id, retry, settings):
    try:
        with FileLock(run_dir(run_id) / ".final.lock", timeout=0):
            run = get_run(run_id)
            if not eligible_for_judgment(run) or run.get("final_decision"):
                return
            if not retry and any(event["event"] == "final.failed" for event in run["events"]):
                return
            try:
                if settings is not None:
                    path = run_dir(run_id) / "run.json"
                    write_json(path, {**read_json(path), "judge_settings": settings})
                judge_saved_run(run_id)
            except Exception as exc:
                message = str(exc) if isinstance(exc, RuntimeError) else "판정 입력 또는 Codex 응답을 검증하지 못했습니다."
                append_event(run_id, "final.failed", "final_agent", message, error_type=type(exc).__name__)
    except Timeout:
        pass  # Another workbench process owns this run's judgment.


def schedule_judgment(app, run_id, *, retry=False, settings=None):
    if run_id in app.state.judgments:
        return

    async def work():
        try:
            async with app.state.judge_slot:
                await asyncio.to_thread(judge_once, run_id, retry, settings)
        finally:
            app.state.judgments.pop(run_id, None)

    app.state.judgments[run_id] = asyncio.create_task(work())


async def predict_then_judge(app, run_id):
    await run_worker(run_id, app.state.semaphore)
    run = await asyncio.to_thread(get_run, run_id)
    if eligible_for_judgment(run):
        schedule_judgment(app, run_id)


async def run_worker(run_id, semaphore):
    process = None
    timeout = 180
    try:
        async with semaphore:
            folder = run_dir(run_id)
            timeout = request_timeout(get_run(run_id)["request"])
            with (folder / "worker.stdout.log").open("wb") as stdout, (folder / "worker.stderr.log").open("wb") as stderr:
                process = subprocess.Popen(
                    [sys.executable, "-m", "dti_tool", "execute-run", "--id", run_id],
                    cwd=PROJECT, stdin=subprocess.DEVNULL, stdout=stdout, stderr=stderr,
                    env={**os.environ, "PYTHONIOENCODING": "utf-8"},
                    **process_options(),
                )
                await asyncio.to_thread(process.wait, timeout=timeout)
            if get_run(run_id)["status"] not in {"success", "partial", "error"}:
                fail_run(run_id, "WORKER_FAILED", "Prediction worker exited without a result. See worker.stderr.log.")
    except (Exception, asyncio.CancelledError) as exc:
        if process is not None and process.poll() is None:
            await asyncio.to_thread(terminate_process_tree, process)
        if isinstance(exc, subprocess.TimeoutExpired):
            code, message = "INFERENCE_TIMEOUT", f"Inference exceeded the selected models' {timeout}-second budget."
        elif isinstance(exc, asyncio.CancelledError):
            code, message = "SERVER_STOPPED", "The web server stopped before this run completed."
        else:
            code, message = "WORKER_FAILED", str(exc)
        fail_run(run_id, code, message)
        if isinstance(exc, asyncio.CancelledError):
            raise


@asynccontextmanager
async def lifespan(app):
    app.state.tasks = {}
    app.state.semaphore = asyncio.Semaphore(1)
    app.state.judgments = {}
    app.state.judge_slot = asyncio.Semaphore(1)
    yield
    tasks = list(app.state.tasks.values())
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)
    await asyncio.gather(*list(app.state.judgments.values()), return_exceptions=True)


class LocalRequests(BaseHTTPMiddleware):
    async def dispatch(self, request, call_next):
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            origin = request.headers.get("origin")
            if origin and origin != f"{request.url.scheme}://{request.headers.get('host')}":
                return JSONResponse({"error": "Cross-origin requests are not allowed."}, status_code=403)
            if request.headers.get("content-type", "").split(";")[0].strip() != "application/json":
                return JSONResponse({"error": "Use application/json."}, status_code=415)
        response = await call_next(request)
        response.headers["Cache-Control"] = "no-store"
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Content-Security-Policy"] = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
        return response


async def index(request):
    return FileResponse(STATIC / "projects.html")


async def workbench(request):
    try:
        await asyncio.to_thread(get_project, request.path_params["project_id"])
    except FileNotFoundError:
        return RedirectResponse("/?missing=1", status_code=303)
    return FileResponse(STATIC / "workbench.html")


async def examples(request):
    return JSONResponse(await asyncio.to_thread(load_examples))


async def health(request):
    state = await asyncio.to_thread(status)
    return JSONResponse({**state, "skill": "predict-dta", "mode": "local_tool_workflow"})


async def codex_models(request):
    try:
        return JSONResponse(await asyncio.to_thread(judge_catalog))
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=503)


async def parse_judge_settings(value):
    try:
        return await asyncio.to_thread(judge_settings, value)
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    except RuntimeError as exc:
        return JSONResponse({"error": str(exc)}, status_code=503)


async def request_object(request):
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > 65536:
            return JSONResponse({"error": "요청이 너무 큽니다. 최대 64 KiB입니다."}, status_code=413)
    try:
        arguments = json.loads(body)
        if not isinstance(arguments, dict):
            raise ValueError("입력은 JSON 객체여야 합니다.")
        return arguments
    except (ValueError, UnicodeError) as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)


async def profile(request):
    arguments = await request_object(request)
    if isinstance(arguments, JSONResponse):
        return arguments
    result = await asyncio.to_thread(execute_profile, arguments)
    response = JSONResponse(result)
    if result.get("status") == "success":
        response.headers["X-Profile-Token"] = remember(request.app.state.profiles, result)
    return response


async def projects(request):
    if request.method == "GET":
        return JSONResponse(await asyncio.to_thread(project_index, request.query_params.get("view") == "overview"))
    arguments = await request_object(request)
    if isinstance(arguments, JSONResponse):
        return arguments
    try:
        project = await asyncio.to_thread(create_project, arguments.get("name"), arguments.get("description", ""))
    except ValueError as exc:
        return JSONResponse({"error": str(exc)}, status_code=400)
    return JSONResponse(project, status_code=201)


async def project_detail(request):
    try:
        record = await asyncio.to_thread(get_project, request.path_params["project_id"])
    except FileNotFoundError:
        return JSONResponse({"error": "프로젝트를 찾을 수 없습니다."}, status_code=404)
    return JSONResponse(record)


def remember(cache, value):
    token = uuid4().hex
    cache[token] = value
    if len(cache) > 32:
        cache.popitem(last=False)
    return token


async def model_route(request):
    arguments = await request_object(request)
    if isinstance(arguments, JSONResponse):
        return arguments
    saved = request.app.state.profiles.get(request.headers.get("x-profile-token"))
    pair = {k: arguments.get(k) for k in ("smiles", "protein_sequence")}
    profile = saved if saved and saved.get("original") == pair else None
    planner = plan_pipelines if "purposes" in arguments else execute_route
    plan = await asyncio.to_thread(planner, arguments, profile, allow_pocket_setup=True)
    response = JSONResponse(plan)
    if plan.get("action") == "execute":
        response.headers["X-Route-Token"] = remember(request.app.state.plans, (pair, plan))
    return response


async def history(request):
    project_id = request.path_params.get("project_id")
    if project_id == "legacy" and request.method == "POST":
        return JSONResponse({"error": "새 실행을 저장할 프로젝트를 선택하세요."}, status_code=409)
    if project_id is not None:
        try:
            await asyncio.to_thread(get_project, project_id)
        except FileNotFoundError:
            return JSONResponse({"error": "프로젝트를 찾을 수 없습니다."}, status_code=404)
    if request.method == "GET":
        limit = None if project_id else 30
        return JSONResponse({"runs": await asyncio.to_thread(list_runs, limit, project_id=project_id)})
    if len(request.app.state.tasks) >= 8:
        return JSONResponse({"error": "실행 대기열이 가득 찼습니다. 잠시 후 다시 시도하세요."}, status_code=429)
    arguments = await request_object(request)
    if isinstance(arguments, JSONResponse):
        return arguments
    plan = None
    if "x-route-token" in request.headers:
        saved = request.app.state.plans.get(request.headers["x-route-token"])
        models = arguments.get("models", [arguments.get("model")])
        if (not saved or saved[0] != {k: arguments.get(k) for k in ("smiles", "protein_sequence")}
                or models != saved[1]["selected_models"]):
            return JSONResponse({"error": "입력과 추천 계획을 다시 확인하세요."}, status_code=409)
        plan = saved[1]
    settings = await parse_judge_settings(arguments.pop("judge_settings", {}))
    if isinstance(settings, JSONResponse):
        return settings
    metadata = await asyncio.to_thread(create_run, arguments, "web", True, plan, project_id=project_id, judge_settings=settings)
    task = asyncio.create_task(predict_then_judge(request.app, metadata["run_id"]))
    run_id = metadata["run_id"]
    request.app.state.tasks[run_id] = task
    task.add_done_callback(lambda _: request.app.state.tasks.pop(run_id, None))
    return JSONResponse(metadata, status_code=202)


async def detail(request):
    try:
        record = await asyncio.to_thread(get_run, request.path_params["run_id"])
        run_id = record["run_id"]
        active = run_id in request.app.state.judgments or run_id in request.app.state.tasks
        record["judgment"] = await asyncio.to_thread(judgment_view, record, active)
    except (OSError, ValueError):
        return JSONResponse({"error": "실행 기록을 찾을 수 없습니다."}, status_code=404)
    return JSONResponse(record)


def judgment_view(run, active):
    final = run.get("final_decision")
    if final:
        folder = run_dir(run["run_id"])
        record = read_json(folder / "final-input.json")
        packet = record["packet"]
        observations = [{**o, "tool": step["tool"]} for step in packet["steps"] for o in step["observations"]]
        plan_path = folder / "routing.json"
        plan = read_json(plan_path) if plan_path.is_file() else {}
        routes = plan.get("routes", [plan])
        steps = [{**step, "observations": [o["id"] for o in step["observations"]],
                  "purposes": [r["purpose"] for r in routes if r.get("purpose") and step["tool"] in r.get("selected_models", [])]}
                 for step in packet["steps"]]
        lookup, measurement_rows = {}, {}
        if packet["evidence_policy"] == "with_assays":
            path = folder / "input-profile.json"
            if path.is_file():
                assays = read_json(path).get("public_evidence", {}).get("assays", {})
                lookup = {k: assays[k] for k in ("status", "matched_assays", "reviewed_assays") if k in assays}
            references = record.get("audit", {}).get("references", {})
            for measurement in packet["measurements"]:
                ref = references.get(measurement["id"], {})
                prefix = {"result.json": "/harmonized/rows/", "final-harmonized.json": "/rows/"}.get(ref.get("artifact"))
                pointer = ref.get("pointer", "")
                if prefix and pointer.startswith(prefix) and pointer[len(prefix):].isdigit():
                    measurement_rows[pointer[len(prefix):]] = measurement["id"]
        return {"status": "complete", "task": packet["task"],
                "steps": steps, "evidence_policy": packet["evidence_policy"],
                "assay_lookup": lookup, "measurement_rows": measurement_rows,
                "pocket_sources": {step["tool"]: step["pocket_source"] for step in packet["steps"] if "pocket_source" in step},
                "evidence": {row["id"]: row for row in observations + packet["measurements"] + packet.get("structures", [])}}
    if not eligible_for_judgment(run):
        return {"status": "unavailable"}
    latest = next((e for e in reversed(run["events"]) if e["event"].startswith("final.")), {})
    if active:
        return {"status": "running" if latest.get("event") == "final.started" else "queued"}
    if latest.get("event") == "final.failed":
        return {"status": "failed", "message": latest["message"]}
    return {"status": "ready"}


async def request_judgment(request):
    run_id = request.path_params["run_id"]
    run = await asyncio.to_thread(get_run, run_id)
    if run.get("final_decision"):
        return JSONResponse({"status": "complete"})
    if not eligible_for_judgment(run):
        return JSONResponse({"error": "파이프라인 결과가 준비된 뒤 판정할 수 있습니다."}, status_code=409)
    body = await request_object(request)
    if isinstance(body, JSONResponse):
        return body
    settings = None
    if "judge_settings" in body:
        settings = await parse_judge_settings(body["judge_settings"])
        if isinstance(settings, JSONResponse):
            return settings
        if run_id in request.app.state.judgments:
            return JSONResponse({"error": "이미 최종 판정을 진행하고 있습니다."}, status_code=409)
    schedule_judgment(request.app, run_id, retry=True, settings=settings)
    return JSONResponse({"status": "queued"}, status_code=202)


async def upgrade_judgment(request):
    from dti_tool.final_agent import upgrade_judgment as upgrade
    try:
        run_id = await asyncio.to_thread(upgrade, request.path_params["run_id"])
    except (KeyError, OSError, ValueError, Timeout) as exc:
        return JSONResponse({"error": str(exc)}, status_code=409)
    schedule_judgment(request.app, run_id)
    return JSONResponse({"run_id": run_id}, status_code=202)


async def download(request):
    kind = request.path_params["kind"]
    files = {"result": ("result.json", "application/json"), "events": ("events.jsonl", "application/x-ndjson"),
             "profile": ("input-profile.json", "application/json"), "route": ("routing.json", "application/json"),
             "final-input": ("final-input.json", "application/json"), "final-decision": ("final-decision.json", "application/json")}
    try:
        if kind == "harmonized":
            record = await asyncio.to_thread(get_run, request.path_params["run_id"])
            if record["result"] is None:
                raise ValueError()
            return JSONResponse(record["result"]["harmonized"], headers={"Content-Disposition": 'attachment; filename="harmonized.json"'})
        if kind in ("gnina-poses", "vina-poses"):
            from dti_tool.docking import docking_jobs
            record = await asyncio.to_thread(get_run, request.path_params["run_id"])
            result = record["result"] or {}
            model, filename = ("GNINA", "poses.sdf") if kind == "gnina-poses" else ("Vina", "poses.pdbqt")
            for item in result.get("results", [result]):
                if item.get("requested_model") == model and item.get("status") == "success":
                    path = Path(item["artifacts"]["docked_poses"]).resolve()
                    parts = path.relative_to(docking_jobs()).parts
                    if len(parts) == 2 and re.fullmatch("[a-f0-9]{32}", parts[0]) and parts[1] == filename and path.is_file():
                        return FileResponse(path, filename=model + "-" + filename)
            raise ValueError()
        name, media_type = files[kind]
        path = run_dir(request.path_params["run_id"]) / name
        if not path.is_file():
            raise ValueError()
    except (OSError, KeyError, ValueError):
        return JSONResponse({"error": "다운로드할 파일이 없습니다."}, status_code=404)
    return FileResponse(path, media_type=media_type, filename=f"{request.path_params['run_id']}-{name}")


async def reference_structure(request):
    pdb = request.path_params["pdb"]
    if pdb not in {entry["pdb_id"] for entry in structure_catalog().values()}:
        return JSONResponse({"error": "등록된 실험 구조가 없습니다."}, status_code=404)
    path = PROJECT / "examples" / "structures" / (pdb + ".cif.gz")
    if not path.is_file():
        return JSONResponse({"error": "좌표 파일이 없습니다."}, status_code=404)
    return FileResponse(path, media_type="chemical/x-cif", headers={"Content-Encoding": "gzip"}, filename=pdb + ".cif")


def complex_path(run_id):
    result = json.loads((run_dir(run_id) / "result.json").read_bytes())
    root = Path(os.environ.get("DTI_BOLTZ_RUNS_DIR", PROJECT / "runs" / "boltz2-jobs")).resolve()
    for item in result.get("results", [result]):
        if item.get("status") != "success" or item.get("requested_model") != "Boltz2":
            continue
        raw_path = item.get("artifacts", {}).get("complex_cif")
        if not raw_path:
            continue
        path = Path(raw_path).resolve()
        parts = path.relative_to(root).parts
        if (len(parts) == 5 and re.fullmatch("[a-f0-9]{32}", parts[0])
                and parts[1:] == ("boltz_results_input", "predictions", "input", "input_model_0.cif")
                and path.is_file()):
            return path
    raise ValueError("No saved complex")


async def predicted_complex(request):
    try:
        path = await asyncio.to_thread(complex_path, request.path_params["run_id"])
    except (OSError, ValueError):
        return JSONResponse({"error": "이 실행의 복합체 좌표 파일을 찾을 수 없습니다."}, status_code=404)
    return FileResponse(path, media_type="chemical/x-cif", filename="boltz2-complex.cif")


def project_resource(handler):
    async def scoped(request):
        try:
            path = run_dir(request.path_params["run_id"]) / "run.json"
            metadata = await asyncio.to_thread(read_json, path)
        except (OSError, ValueError):
            metadata = {}
        if not metadata or metadata.get("project_id", "legacy") != request.path_params["project_id"]:
            return JSONResponse({"error": "이 프로젝트의 실행 기록을 찾을 수 없습니다."}, status_code=404)
        return await handler(request)
    return scoped


def create_app():
    app = Starlette(lifespan=lifespan, routes=[
        Route("/", index), Route("/static/workbench.html", index),
        Route("/projects/{project_id}", workbench),
        Route("/api/projects", projects, methods=["GET", "POST"]),
        Route("/api/projects/{project_id}", project_detail),
        Route("/api/projects/{project_id}/runs", history, methods=["GET", "POST"]),
        Route("/api/projects/{project_id}/runs/{run_id}", project_resource(detail)),
        Route("/api/projects/{project_id}/runs/{run_id}/judgment", project_resource(request_judgment), methods=["POST"]),
        Route("/api/projects/{project_id}/runs/{run_id}/judgment/upgrade", project_resource(upgrade_judgment), methods=["POST"]),
        Route("/api/projects/{project_id}/runs/{run_id}/download/{kind}", project_resource(download)),
        Route("/api/projects/{project_id}/runs/{run_id}/complex.cif", project_resource(predicted_complex)),
        Route("/api/status", health), Route("/api/examples", examples), Route("/api/codex/models", codex_models),
        Route("/api/profile", profile, methods=["POST"]),
        Route("/api/route", model_route, methods=["POST"]),
        Route("/api/structures/{pdb}.cif", reference_structure),
        Route("/api/runs/{run_id}/complex.cif", predicted_complex),
        Route("/api/runs", history, methods=["GET", "POST"]),
        Route("/api/runs/{run_id}", detail),
        Route("/api/runs/{run_id}/download/{kind}", download),
        Mount("/static", StaticFiles(directory=STATIC), name="static"),
    ])
    app.state.profiles = OrderedDict()
    app.state.plans = OrderedDict()
    app.add_middleware(LocalRequests)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost", "testserver"])
    return app


app = create_app()
