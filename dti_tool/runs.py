"""Durable execution records shared by the web app, CLI, Python and MCP.

Each run has one writer and its own directory. Metadata/result updates are atomic;
events are flushed JSONL records. A skill.loaded event means the wrapper really
read the skill document, not that an LLM reasoned about it.
"""

from datetime import datetime, timezone
from contextlib import nullcontext
import hashlib
import json
import os
from pathlib import Path
import re
import uuid

from .models import PROJECT
from .harmonizer import harmonize

SKILL_PATH = PROJECT / "skills" / "predict-dta" / "SKILL.md"
SOURCES = {"web", "agent", "cli", "python", "mcp"}


def now():
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds")


def runs_root():
    return Path(os.environ.get("DTI_RUNS_DIR", PROJECT / "runs" / "predictions")).resolve()


def run_dir(run_id):
    if not isinstance(run_id, str) or not re.fullmatch(r"[a-f0-9]{32}", run_id):
        raise ValueError("Invalid run ID.")
    return runs_root() / run_id


def write_json(path, value):
    temporary = path.with_name(path.name + "." + uuid.uuid4().hex + ".tmp")
    temporary.write_text(json.dumps(value, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")
    temporary.replace(path)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def append_event(run_id, event, component, message, **details):
    record = {"timestamp": now(), "run_id": run_id, "event": event,
              "component": component, "message": message, "details": details}
    with (run_dir(run_id) / "events.jsonl").open("a", encoding="utf-8") as handle:
        handle.write(json.dumps(record, ensure_ascii=False, allow_nan=False) + "\n")
        handle.flush()


def create_run(arguments, source="cli", use_skill=False, plan=None, *, final_task=None, project_id=None, judge_settings=None):
    if source not in SOURCES:
        raise ValueError("Unknown request source.")
    if final_task and plan is not None:
        raise ValueError("A final task must route from its own evidence policy.")
    run_id = uuid.uuid4().hex
    folder = run_dir(run_id)
    folder.mkdir(parents=True)
    write_json(folder / "request.json", arguments)
    # Publish metadata last, so readers never see a half-created request.
    append_event(run_id, "request.received", source, "예측 요청을 접수했습니다.", source=source)
    if plan is not None:
        write_json(folder / "routing.json", plan)
        for route in plan.get("routes", [plan]):
            append_event(run_id, "route.selected", "router", route["reason"], purpose=route["purpose"],
                         action=route["action"], selected_models=route["selected_models"],
                         budget_seconds=route["budget_seconds"], endpoint=route.get("endpoint"))
    metadata = {"run_id": run_id, "source": source, "status": "queued",
                "created_at": now(), "finished_at": None, "use_skill": use_skill}
    if project_id is not None:
        metadata["project_id"] = project_id
    if final_task is not None:
        metadata["final_task"] = final_task
    if judge_settings is not None:
        metadata["judge_settings"] = judge_settings
    write_json(folder / "run.json", metadata)
    return metadata


def finish_run(run_id, result):
    folder = run_dir(run_id)
    result["trace"] = {"run_id": run_id, "events_path": str(folder / "events.jsonl")}
    write_json(folder / "result.json", result)
    metadata = read_json(folder / "run.json")
    metadata.update(status=result["status"], finished_at=now(),
                    error_code=result.get("error", {}).get("code"))
    append_event(run_id, {"success": "run.completed", "partial": "run.partial", "error": "run.failed"}[result["status"]],
                 "workflow", "모델별 결과를 저장했습니다." if result["status"] != "error" else "오류 결과를 저장했습니다.",
                 status=result["status"], error_code=metadata["error_code"])
    write_json(folder / "run.json", metadata)
    return result


def fail_run(run_id, code, message):
    from .core import error_result
    append_event(run_id, "worker.failed", "workflow", message, code=code)
    return finish_run(run_id, error_result(code, message))


def execute_run(run_id):
    from .docking import blind_pockets
    task = read_json(run_dir(run_id) / "run.json").get("final_task", {})
    blind = task.get("evidence_policy") == "blind"
    with blind_pockets(task.get("approved_pockets", [])) if blind else nullcontext():
        return _execute_run(run_id, task, blind)


def _rescore_saved(run_id, metadata, args):
    import time
    from .core import error_result
    from .rfscore import rescore
    from .models import ToolError
    started = time.monotonic()
    append_event(run_id, "tool.started", "tool", "저장된 자세에서 RF-Score를 계산합니다.", name="rescore_docking")
    try:
        source = args["pose_source"]
        if set(args) != {"smiles", "protein_sequence", "model", "pose_source"} or not isinstance(source, dict):
            raise ToolError("INVALID_ARGUMENT", "Expected a saved docking run and engine.")
        parent = run_dir(source["run_id"])
        info = read_json(parent / "run.json")
        if info.get("project_id") != metadata.get("project_id") or info.get("final_task") or metadata.get("final_task"):
            raise ToolError("INVALID_ARGUMENT", "Select a docking run from this workbench project.")
        record = get_run(info["run_id"])
        if any(args[k] != record["request"].get(k) for k in ("smiles", "protein_sequence")):
            raise ToolError("INVALID_ARGUMENT", "Input pair differs from the source run.")
        result = rescore(record, source["engine"])
        profile = None
        if (parent / "input-profile.json").is_file():
            profile = read_json(parent / "input-profile.json")
            write_json(run_dir(run_id) / "input-profile.json", profile)
            result["input_profile"] = record["result"].get("input_profile")
            append_event(run_id, "profile.reused", "profiler", "원본 도킹 실행의 입력 프로파일을 사용했습니다.")
        result["harmonized"] = harmonize(result, profile)
        result["execution"]["elapsed_seconds"] = round(time.monotonic() - started, 4)
        append_event(run_id, "tool.completed", "tool", "도킹 자세별 친화도 점수를 저장했습니다.", source_run=info["run_id"])
    except (ToolError, OSError, ValueError, TypeError, KeyError) as exc:
        result = error_result(getattr(exc, "code", "INVALID_POSE"), str(exc), time.monotonic() - started)
        result.update(tool="rescore_docking", requested_model="RFScore")
        append_event(run_id, "tool.failed", "tool", "도킹 자세를 점수화하지 못했습니다.", error_code=result["error"]["code"])
    return finish_run(run_id, result)


def _execute_run(run_id, task, blind):
    from .core import execute_tool, error_result
    from .profiler import profile_input
    folder = run_dir(run_id)
    metadata = read_json(folder / "run.json")
    if metadata["status"] != "queued":
        raise ValueError("Run has already been claimed or finished; create a new run to retry.")
    # Exclusive claim prevents duplicate inference if a queued job is retried.
    try:
        with (folder / "claimed").open("x", encoding="utf-8") as handle:
            handle.write(str(os.getpid()))
    except FileExistsError:
        raise ValueError("Run has already been claimed; create a new run to retry.")
    metadata.update(status="running", started_at=now(), pid=os.getpid())
    write_json(folder / "run.json", metadata)
    try:
        if metadata["use_skill"]:
            document = SKILL_PATH.read_bytes()
            append_event(run_id, "skill.loaded", "skill", "predict-dta 스킬 문서를 읽었습니다.",
                         name="predict-dta", path=str(SKILL_PATH),
                         sha256=hashlib.sha256(document).hexdigest(),
                         meaning="Execution wrapper loaded the skill document; this is not an LLM reasoning trace.")
        arguments = read_json(folder / "request.json")
        if isinstance(arguments, dict) and arguments.get("model") == "RFScore" and "pose_source" in arguments:
            return _rescore_saved(run_id, metadata, arguments)
        profile = None
        if isinstance(arguments, dict) and {"smiles", "protein_sequence"} <= arguments.keys():
            options = {"blind": True} if blind else {}
            profile = profile_input(arguments["smiles"], arguments["protein_sequence"], **options)
            write_json(folder / "input-profile.json", profile)
            valid = profile["status"] == "success"
            append_event(run_id, "profile.completed" if valid else "profile.failed", "profiler",
                         "입력 프로파일을 저장했습니다." if valid else "입력 검사에서 오류를 발견했습니다.",
                         name="profile_input", pair_id=profile.get("pair_id"), artifact="input-profile.json",
                         error_code=profile.get("error", {}).get("code"))
        preparation_errors = {}
        if not task and profile and profile["status"] == "success" and (folder / "routing.json").exists():
            from .models import ToolError
            from .pocket_setup import prepare_pocket
            saved = read_json(folder / "routing.json")
            for route in saved.get("routes", [saved]):
                if route.get("purpose") != "docking" or not route.get("prepare_pocket"):
                    continue
                append_event(run_id, "pocket.started", "pocket", "도킹용 실험 구조와 포켓을 준비합니다.")
                matches = profile["catalog"].get("protein", {}).get("matches", [])
                try:
                    pocket = prepare_pocket(profile["protein"]["sequence_used"], online=True,
                                            accession=matches[0]["accession"] if len(matches) == 1 else None)
                except Exception as exc:
                    issue = exc if isinstance(exc, ToolError) else ToolError("POCKET_PREPARATION_FAILED", str(exc))
                    preparation_errors.update(dict.fromkeys(route["selected_models"], issue))
                    append_event(run_id, "pocket.failed", "pocket", str(issue), error_code=issue.code)
                else:
                    append_event(run_id, "pocket.completed", "pocket", "도킹 포켓 준비 완료 · " + pocket["site"],
                                 site=pocket["site"], source=pocket["source"], receptor_sha256=pocket["receptor_sha256"])
                    profile = profile_input(arguments["smiles"], arguments["protein_sequence"])
                    write_json(folder / "input-profile.json", profile)
        plan = None
        if task.get("purpose") and profile and profile["status"] == "success":
            from .router import route_models
            plan = route_models(profile, task["purpose"], task.get("budget_seconds"))
            write_json(folder / "routing.json", plan)
            append_event(run_id, "route.selected", "router", plan["reason"], selected_models=plan["selected_models"])
            arguments = {**arguments, "models": plan["selected_models"]}
        def model_event(phase, name, result):
            details = {"model": name, "status": "running" if result is None else result["status"]}
            if result is not None:
                details.update(error_code=result.get("error", {}).get("code"),
                               error_message=result.get("error", {}).get("message"),
                               elapsed_seconds=result["execution"]["elapsed_seconds"])
            append_event(run_id, f"model.{phase}", "model", f"{name}: {phase}", **details)
        if plan and not plan["selected_models"]:
            result = {"tool": "predict_dta", "status": "success", "results": [], "requested_models": []}
            append_event(run_id, "tool.skipped", "workflow", plan["reason"])
        elif task and (not profile or profile["status"] != "success"):
            result = error_result("INVALID_ARGUMENT", "Invalid final task sample.")
        else:
            append_event(run_id, "tool.started", "tool", "predict_dta 도구를 호출했습니다.", name="predict_dta",
                         selection={key: arguments[key] for key in ("model", "models") if isinstance(arguments, dict) and key in arguments})
            options = {"preparation_errors": preparation_errors} if preparation_errors else {}
            result = execute_tool(arguments, on_model_event=model_event, **options)
            append_event(run_id, {"success": "tool.completed", "partial": "tool.partial", "error": "tool.failed"}[result["status"]], "tool",
                         "일부 모델의 예측을 완료했습니다." if result["status"] == "partial" else
                         "예측을 완료했습니다." if result["status"] == "success" else result["error"]["message"],
                         name="predict_dta", status=result["status"],
                         error_code=result.get("error", {}).get("code"),
                         elapsed_seconds=result.get("execution", {}).get("elapsed_seconds"))
        if profile is not None:
            result["input_profile"] = {"artifact": "input-profile.json", "schema_version": profile["schema_version"],
                                       "pair_id": profile.get("pair_id"), "status": profile["status"]}
        result["harmonized"] = harmonize(result, profile)
        append_event(run_id, "outputs.harmonized", "harmonizer", "실험 기록과 예측의 비교 척도를 정리했습니다.",
                     rows=len(result["harmonized"]["rows"]))
    except Exception as exc:
        result = error_result("WORKFLOW_FAILED", f"{type(exc).__name__}: {exc}")
        append_event(run_id, "workflow.failed", "workflow", result["error"]["message"])
    return finish_run(run_id, result)


def run_prediction(arguments, source="cli", use_skill=False):
    return execute_run(create_run(arguments, source, use_skill)["run_id"])


def list_runs(limit=30, *, project_id=None):
    records = []
    for path in runs_root().glob("*/run.json"):
        try:
            record = read_json(path)
            if project_id is None or record.get("project_id", "legacy") == project_id:
                records.append(record)
        except (OSError, ValueError):
            continue
    return sorted(records, key=lambda row: row["created_at"], reverse=True)[:limit]


def get_run(run_id):
    folder = run_dir(run_id)
    metadata = read_json(folder / "run.json")
    events = []
    # A writer may be midway through a UTF-8 character. Decode only complete
    # newline-terminated records, rather than failing the whole run lookup.
    for line in (folder / "events.jsonl").read_bytes().split(b"\n")[:-1]:
        try:
            events.append(json.loads(line.decode("utf-8")))
        except (ValueError, UnicodeError):
            pass  # A reader can catch the last line before its writer flushes.
    result = read_json(folder / "result.json") if (folder / "result.json").exists() else None
    if result is not None and "harmonized" not in result:
        frozen = folder / "final-harmonized.json"
        snapshot = folder / "input-profile.json"
        result["harmonized"] = (read_json(frozen) if frozen.is_file()
                                else harmonize(result, read_json(snapshot) if snapshot.is_file() else None))
    decision_path = folder / "final-decision.json"
    return {**metadata, "request": read_json(folder / "request.json"), "events": events, "result": result,
            **({"final_decision": read_json(decision_path)} if decision_path.is_file() else {})}
