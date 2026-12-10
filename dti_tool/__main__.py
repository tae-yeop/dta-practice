"""JSON CLI: python -m dti_tool {schema,status,prepare-model,predict}."""

import argparse
from importlib.metadata import PackageNotFoundError, version
import json
from pathlib import Path
import sys

from .core import error_result, tool_schema
from .models import MODEL, MODELS, ToolError, check_model, model_dir, prepare_model
from .profiler import execute_profile, profile_error
from .router import execute_route, route_error
from .runs import execute_run, get_run, run_prediction, SOURCES


def invoke(arguments):
    return run_prediction(arguments)


def checkpoint_status(model):
    try:
        _, manifest = check_model(model)
        checkpoint = {"status": "ready", "manifest": manifest}
    except ToolError as exc:
        checkpoint = {"status": "not_ready", "code": exc.code, "message": str(exc)}
    except ImportError as exc:
        checkpoint = {"status": "not_ready", "code": "DEPENDENCY_MISSING", "message": str(exc)}
    except OSError as exc:
        checkpoint = {"status": "not_ready", "code": "MODEL_IO_ERROR", "message": str(exc)}
    return {"model": model, **MODELS[model], "checkpoint": checkpoint, "cache_path": str(model_dir(model))}


def status(model=MODEL):
    packages = {}
    for name in ("DeepPurpose", "torch", "rdkit", "mcp"):
        try:
            packages[name] = version(name)
        except PackageNotFoundError:
            packages[name] = None
    models = [checkpoint_status(name) for name in MODELS]
    selected = next(row for row in models if row["model"] == model)
    return {"tool": "predict_dta", "model": model, "packages": packages, "models": models,
            "checkpoint": selected["checkpoint"], "cache_path": selected["cache_path"],
            "runtime_import_check": "not_run", "live_inference_check": "not_run"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    final = commands.add_parser("final", help="Prepare a TOOL sample, request a local decision or validate a reply.")
    actions = final.add_subparsers(dest="action", required=True)
    experiment = actions.add_parser("run", help="Start from one sample under the selected evidence policy.")
    experiment.add_argument("--input", required=True)
    experiment.add_argument("--sample-id", help="Select one sample when the input file contains an array.")
    experiment.add_argument("--policy", choices=("blind", "with_assays"), required=True)
    selection = experiment.add_mutually_exclusive_group()
    selection.add_argument("--models", nargs="+", choices=list(MODELS))
    selection.add_argument("--purpose", choices=("ranking", "interaction", "pose", "ic50_prediction", "docking", "structure_dta"))
    experiment.add_argument("--budget-seconds", type=int)
    experiment.add_argument("--pockets", type=Path, help="Reviewed blind pocket manifest digests and reference ligands (JSON).")
    packet = actions.add_parser("prepare", help="Prepare the messages for a saved run.")
    packet.add_argument("--id", required=True)
    packet.add_argument("--sample-id", required=True)
    packet.add_argument("--policy", choices=("blind", "with_assays"), required=True)
    judge = actions.add_parser("decide", help="Request and save a decision for an already prepared run.")
    judge.add_argument("--id", required=True)
    for cmd in (experiment, judge):
        cmd.add_argument("--judge-url", required=cmd is judge, help="Local /v1/chat/completions endpoint.")
        cmd.add_argument("--judge-model", required=cmd is judge)
    submit = actions.add_parser("submit", help="Validate a decision from an independent judge session.")
    submit.add_argument("--id", required=True)
    submit.add_argument("--input-sha256", required=True)
    submit.add_argument("--input", required=True)
    commands.add_parser("schema", help="Print the tool name, description and inputSchema.")
    profile = commands.add_parser("profile", help="Inspect a pair offline without running a model.")
    profile.add_argument("--input", required=True, help="Pair or prediction request JSON path, or '-' for stdin.")
    profile.add_argument("--output", type=Path, help="Also save the profile as UTF-8 JSON.")
    profile.add_argument("--refresh-evidence", action="store_true", help="Query public sources and update the offline evidence cache.")
    route = commands.add_parser("route", help="Plan model selection from cached evidence without inference.")
    route.add_argument("--input", required=True, help="JSON pair, purpose, optional endpoint and budget_seconds.")
    route.add_argument("--output", type=Path)
    status_parser = commands.add_parser("status", help="Check package versions and all checkpoint hashes.")
    status_parser.add_argument("--model", choices=list(MODELS), default=MODEL)
    prepare = commands.add_parser("prepare-model", help="Explicitly download the upstream checkpoint.")
    prepare.add_argument("--archive", type=Path, help="Import a local model bundle (DeepPurpose ZIP; other adapters may accept a prepared cache directory).")
    prepare.add_argument("--model", choices=[*MODELS, "RFScore"], default=MODEL)
    rescore = commands.add_parser("rescore", help="Score the saved poses of a completed docking run in its project.")
    rescore.add_argument("--id", required=True)
    rescore.add_argument("--engine", choices=("Vina", "GNINA"), required=True)
    rescore.add_argument("--output", type=Path)
    for name in ("predict", "run"):
        predict = commands.add_parser(name, help="Offline tool execution; 'run' also records the skill document.")
        predict.add_argument("--input", required=True, help="UTF-8 JSON path, or '-' for stdin.")
        predict.add_argument("--output", type=Path, help="Also save the result as UTF-8 JSON.")
        predict.add_argument("--source", choices=sorted(SOURCES), default="cli")
    worker = commands.add_parser("execute-run", help="Internal worker: execute an already queued run once.")
    worker.add_argument("--id", required=True)
    summarize = commands.add_parser("harmonize", help="Read an existing run and its assay snapshot without inference.")
    summarize.add_argument("--id", required=True)
    summarize.add_argument("--output", type=Path)
    args = parser.parse_args()
    make_error = profile_error if args.command == "profile" else error_result
    if args.command == "route":
        make_error = lambda code, message: route_error(message, code)
    try:
        if args.command == "final":
            result = final_command(args)
        elif args.command == "schema":
            result = tool_schema()
        elif args.command == "status":
            result = status(args.model)
        elif args.command == "prepare-model":
            if args.model == "RFScore":
                from .rfscore import prepare as prepare_rfscore
                manifest = prepare_rfscore(args.archive)
            else:
                manifest = prepare_model(args.archive, model=args.model)
            result = {"status": "success", "model": manifest}
        elif args.command == "rescore":
            from .runs import create_run
            from .rfscore import source_item
            parent = get_run(args.id)
            source_item(parent, args.engine)
            request = {k: parent["request"][k] for k in ("smiles", "protein_sequence")}
            request.update(model="RFScore", pose_source={"run_id": args.id, "engine": args.engine})
            result = execute_run(create_run(request, project_id=parent.get("project_id"))["run_id"])
        elif args.command == "execute-run":
            result = execute_run(args.id)
        elif args.command == "harmonize":
            saved = get_run(args.id)["result"]
            if saved is None:
                raise ToolError("RUN_INCOMPLETE", "The run has no saved result yet.")
            result = saved["harmonized"]
        else:
            data = sys.stdin.read() if args.input == "-" else Path(args.input).read_text(encoding="utf-8-sig")
            arguments = json.loads(data)
            if args.command == "profile":
                if isinstance(arguments, dict):
                    arguments = {k: v for k, v in arguments.items() if k not in ("model", "models", "device")}
                    if args.refresh_evidence:
                        arguments["refresh_evidence"] = True
                result = execute_profile(arguments)
            elif args.command == "route":
                result = execute_route(arguments)
            else:
                result = run_prediction(arguments, source=args.source, use_skill=args.command == "run")
    except ToolError as exc:
        result = make_error(exc.code, str(exc))
    except (OSError, ValueError) as exc:
        result = make_error("INVALID_INPUT_OR_IO", str(exc))
    encoded = json.dumps(result, ensure_ascii=True, indent=2, allow_nan=False) + "\n"
    if getattr(args, "output", None):
        try:
            args.output.parent.mkdir(parents=True, exist_ok=True)
            args.output.write_text(encoded, encoding="utf-8")
        except OSError as exc:
            result = make_error("OUTPUT_WRITE_FAILED", str(exc))
            encoded = json.dumps(result, ensure_ascii=True, indent=2) + "\n"
    sys.stdout.write(encoded)
    return {"error": 2, "partial": 3}.get(result.get("status"), 0)


def final_command(args):
    from .final_agent import decide, prepare, run_sample, submit

    if args.action in ("submit", "run"):
        raw = sys.stdin.read() if args.input == "-" else Path(args.input).read_text(encoding="utf-8-sig")
        data = json.loads(raw)
    if args.action == "submit":
        return submit(args.id, args.input_sha256, data)
    if args.action == "decide":
        return decide(args.id, args.judge_url, args.judge_model)
    if args.action == "run":
        if isinstance(data, list):
            matches = [row for row in data if isinstance(row, dict) and row.get("sample_id") == args.sample_id]
            if not args.sample_id or len(matches) != 1:
                raise ValueError("Use --sample-id to select exactly one entry from the sample array.")
            data = matches[0]
        elif args.sample_id and (not isinstance(data, dict) or data.get("sample_id") != args.sample_id):
            raise ValueError("Sample ID differs from the input.")
        if bool(args.judge_url) != bool(args.judge_model):
            raise ValueError("Supply both --judge-url and --judge-model.")
        pockets = json.loads(args.pockets.read_text(encoding="utf-8-sig")) if args.pockets else None
        run_id, record = run_sample(data, args.policy, models=args.models, purpose=args.purpose,
                                    budget_seconds=args.budget_seconds, pockets=pockets)
        if args.judge_url:
            try:
                return {"run_id": run_id, **decide(run_id, args.judge_url, args.judge_model)}
            except (OSError, ValueError) as exc:
                raise ValueError(f"Run {run_id} is ready. Retry final decide: {exc}") from exc
    else:
        run_id = args.id
        record = prepare(run_id, args.sample_id, args.policy)
    return {"run_id": run_id, "input_sha256": record["input_sha256"], "messages": record["messages"]}


if __name__ == "__main__":
    raise SystemExit(main())
