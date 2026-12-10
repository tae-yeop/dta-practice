"""Assemble one TOOL sample and validate a tool-free final decision."""

import hashlib
import json
import os
import re
import tempfile
from urllib.parse import urlsplit

from jsonschema import Draft202012Validator

from .harmonizer import finite
from .input_rules import normalize_sequence, parse_ligand
from .models import MODELS, PROJECT
from .runs import SKILL_PATH, append_event, create_run, execute_run, get_run, read_json, run_dir


POLICIES = ("blind", "with_assays")
DOCKING = {"GNINA": ("CNNaffinity", "CNNscore", "minimizedAffinity"), "Vina": ("vina_energy",)}
UNITS = {"CNNaffinity": "pK", "minimizedAffinity": "kcal/mol", "vina_energy": "kcal/mol",
         "pKd": "pKd", "rfscore_pK": "pK"}
TASK = {"endpoint": "Kd", "operator": "<=", "threshold": 1000, "unit": "nM"}


def schema(kind):
    return read_json(PROJECT / "docs" / f"final-agent-{kind}.schema.json")


def digest(data):
    raw = json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(raw.encode()).hexdigest()


def validate(data, specification):
    digest(data)  # Enforce finite JSON, including numbers accepted by Python's permissive decoder.
    error = next(Draft202012Validator(specification).iter_errors(data), None)
    if error:
        raise ValueError(f"{error.json_path}: {error.message}")


def publish_once(path, data):
    """Atomically expose a complete file; a concurrent or repeated request cannot replace it."""
    with tempfile.NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False, mode="w", encoding="utf8") as f:
        name = f.name
        try:
            json.dump(data, f, ensure_ascii=False, indent=2, allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
        except BaseException:
            f.close()
            os.unlink(name)
            raise
    try:
        os.link(name, path)
        return True
    except FileExistsError:
        return False
    finally:
        os.unlink(name)


def approved_pockets(manifests, ligand):
    """Operator-reviewed manifest SHA-256 -> SMILES of every box-defining ligand."""
    if not isinstance(manifests, dict):
        raise ValueError("Pocket approvals must map manifest digests to reference ligand lists.")
    allowed = []
    for key, references in manifests.items():
        if not re.fullmatch("[0-9a-f]{64}", key) or not isinstance(references, list):
            raise ValueError("Expected a SHA-256 digest and a reference ligand list.")
        if all(parse_ligand(ref).identity_smiles() != ligand.identity_smiles() for ref in references):
            allowed.append(key)
    return allowed


def run_sample(sample, policy, *, models=None, purpose=None, budget_seconds=None, pockets=None):
    if not isinstance(sample, dict) or set(sample) != {"sample_id", "ligand_smiles", "protein_sequence"}:
        raise ValueError("Supply exactly sample_id, ligand_smiles and protein_sequence for one sample.")
    if policy not in POLICIES or not isinstance(sample["sample_id"], str) or not sample["sample_id"].strip():
        raise ValueError("Expected an evidence policy and a nonempty sample ID.")
    if models is not None and (not models or len(models) != len(set(models)) or any(m not in MODELS for m in models)):
        raise ValueError("Supply a nonempty, unique selection of registered models.")
    if models and (purpose or budget_seconds is not None):
        raise ValueError("Budget and purpose apply to routed runs.")
    if purpose and purpose not in ("ranking", "interaction", "pose", "ic50_prediction", "docking", "structure_dta"):
        raise ValueError("Unknown model routing purpose.")
    if budget_seconds is not None and (type(budget_seconds) is not int or budget_seconds < 1):
        raise ValueError("Expected a positive budget in seconds.")
    ligand = parse_ligand(sample["ligand_smiles"])
    normalize_sequence(sample["protein_sequence"])
    task = {"sample_id": sample["sample_id"], "evidence_policy": policy, "budget_seconds": budget_seconds,
            "purpose": None if models else (purpose or "ranking")}
    if policy == "blind":
        task["approved_pockets"] = approved_pockets({} if pockets is None else pockets, ligand)
    elif pockets is not None:
        raise ValueError("Pocket approvals apply only to blind runs.")
    args = {"smiles": sample["ligand_smiles"], "protein_sequence": sample["protein_sequence"], "device": "auto"}
    if models:
        args["models"] = models
    run_id = create_run(args, use_skill=True, final_task=task)["run_id"]
    execute_run(run_id)
    return run_id, prepare(run_id, sample["sample_id"], policy)


def failure_reason(code):
    if code in ("POCKET_NOT_READY", "INVALID_POCKET"):
        return "no_registered_pocket"
    if code in ("INVALID_MODEL_OUTPUT", "MODEL_OUTPUT_INVALID"):
        return "invalid_output"
    if code in ("INPUT_TOO_LONG", "INVALID_ARGUMENT", "INVALID_SMILES", "UNSUPPORTED_SEQUENCE",
                "UNSUPPORTED_MOLECULE", "UNSUPPORTED_SMILES_TOKEN"):
        return "input_unsupported"
    if code in ("MODEL_NOT_READY", "DEPENDENCY_MISSING", "UNSUPPORTED_PLATFORM", "UNSUPPORTED_DEVICE",
                "DEVICE_UNAVAILABLE", "RUNTIME_NOT_READY"):
        return "runtime_unavailable"
    return "execution_failed"


def skipped_reason(assessment):
    if not assessment.get("purpose_fit"):
        return "not_selected"
    if not assessment.get("input_eligible"):
        failures = assessment.get("input_failures", [])
        return failure_reason(failures[0].get("code")) if failures else "input_unsupported"
    if not assessment.get("within_budget"):
        return "budget_exceeded"
    return "not_selected" if assessment.get("checkpoint") == "ready" else "runtime_unavailable"


def observations(item, model, rows):
    pred = item["prediction"]
    cal = (item.get("uncertainty") or {}).get("status", "unknown")
    if model == "RFScore":
        for index, row in enumerate(pred["poses"]):
            if row["status"] == "success":
                yield "rfscore_pK", row["score"], cal, {"pose_rank": row["source_pose"]}, f"/prediction/poses/{index}/score"
        return
    if model in DOCKING:
        first = pred["poses"][0]
        for metric in DOCKING[model]:
            yield metric, first[metric], cal, {"pose_rank": 1}, f"/prediction/poses/0/{metric}"
        return
    primary = next((row for row in rows if row["kind"] == "prediction" and row.get("source") == model
                    and row["raw"] == pred), {})
    nm = primary.get("normalized_nM")
    yield pred["scale"], pred["raw_value"], primary.get("calibration", cal), {"normalized_nM": nm} if nm else {}, "/prediction/raw_value"
    if pred.get("binding_probability") is not None:
        yield ("binding_probability", pred["binding_probability"], pred.get("binding_probability_calibration", "unknown"),
               {}, "/prediction/binding_probability")
    iptm = item.get("quality", {}).get("structure_confidence", {}).get("iptm")
    if model == "Boltz2" and iptm is not None:
        yield "structure_iptm", iptm, "not_assessed", {}, "/quality/structure_confidence/iptm"


def scored_step(step, item, profile, pointer, offset, step_schema, rows):
    model = step["tool"]
    flags, scores, references = [], [], {}
    step = {**step, "status": "success", "reason": None, "flags": flags, "observations": scores}
    if profile.get("warnings"):
        flags.append("input_warning")
    if item.get("quality", {}).get("ood_status") == "not_assessed":
        flags.append("domain_unassessed")
    if profile.get("training", {}).get("supervised", {}).get("pair_context", "unknown") == "unknown":
        flags.append("training_overlap_unknown")
    if model in DOCKING or model == "RFScore":
        step["pose_count"] = len(item["prediction"]["poses"])
        flags.extend(["rigid_receptor", "construct_unverified"])
    if item["prediction"]["scale"] == "upstream_log_affinity":
        flags.append("endpoint_unverified")
    for n, (metric, value, cal, extra, path) in enumerate(observations(item, model, rows), offset + 1):
        eid = f"e{n}"
        scores.append({"id": eid, "metric": metric, "value": value, "calibration": cal, "unit": UNITS.get(metric), **extra})
        references[eid] = {"artifact": "result.json", "pointer": pointer + path, "step": step["id"]}
    validate(step, step_schema)
    return step, references


def assemble(saved, profile, plan, sample_id, policy):
    args, result = saved["request"], saved["result"]
    sample = {"sample_id": sample_id, "ligand_smiles": args["smiles"].strip(),
              "protein_sequence": normalize_sequence(args["protein_sequence"])}
    compound = profile.get("compound") or {}
    features = {k: compound[k] for k in ("heavy_atoms", "formal_charge") if k in compound}
    features["protein_length"] = len(sample["protein_sequence"])
    packet = {"schema_version": "1.0", "mode": "TOOL", "task": TASK, "evidence_policy": policy,
              "sample": sample, "profile": features, "steps": [], "measurements": []}
    audit, count = {}, 0
    rows = result["harmonized"]["rows"]
    specification = schema("input")
    step_schema = {"$defs": specification["$defs"], "$ref": "#/$defs/step"}
    attempted = set()
    for i, item in enumerate(result.get("results", [result])):
        model = item.get("requested_model") or (item.get("model") or {}).get("model")
        if model not in MODELS and model != "RFScore":
            raise ValueError("Run has no attributable model result.")
        attempted.add(model)
        pointer = f"/results/{i}" if "results" in result else ""
        step_id = f"s{i+1}"
        step = {"id": step_id, "tool": model, "status": "failed", "reason": failure_reason(
            (item.get("error") or {}).get("code")), "observations": []}
        audit[step_id] = {"artifact": "result.json", "pointer": pointer}
        if item["status"] == "success":
            model_profile = profile.get("models", {}).get(model, {})
            try:
                step, references = scored_step(step, item, model_profile, pointer, count, step_schema, rows)
            except (IndexError, KeyError, TypeError, ValueError):
                step["reason"] = "invalid_output"
            else:
                audit.update(references)
                count += len(references)
        packet["steps"].append(step)
    for model, assessment in plan.get("assessments", {}).items():
        if model not in attempted:
            sid = f"s{len(packet['steps'])+1}"
            packet["steps"].append({"id": sid, "tool": model, "status": "skipped",
                                    "reason": skipped_reason(assessment), "observations": []})
            audit[sid] = {"artifact": "routing.json", "pointer": "/assessments/" + model}
    if policy == "with_assays":
        for i, row in enumerate(rows):
            if row["kind"] != "measurement" or row.get("reason") or not finite(row.get("normalized_nM")) or not row.get("source"):
                continue
            raw = row["raw"]
            mid = f"m{len(packet['measurements'])+1}"
            construct = raw.get("construct", raw.get("construct_status"))
            packet["measurements"].append({"id": mid, "source": row["source"], "endpoint": row["endpoint"],
                "relation": row["relation"], "value": raw["value"], "unit": raw["unit"].strip(),
                "normalized_nM": row["normalized_nM"],
                "construct_status": construct if construct in ("verified", "not_verified") else "unknown"})
            audit[mid] = {"artifact": "result.json", "pointer": f"/harmonized/rows/{i}"}
    validate(packet, specification)
    return packet, audit


def prepare(run_id, sample_id, policy):
    folder = run_dir(run_id)
    saved = get_run(run_id)
    task = saved.get("final_task", {})
    if not isinstance(sample_id, str) or not sample_id.strip() or policy not in POLICIES:
        raise ValueError("Expected a sample ID and evidence policy.")
    if policy != task.get("evidence_policy", "with_assays") or sample_id != task.get("sample_id", sample_id):
        raise ValueError("Sample identity and evidence policy must match the original run.")
    if saved["status"] not in ("success", "partial", "error") or saved["result"] is None:
        raise ValueError("Wait for the prediction run to finish.")
    path = folder / "final-input.json"
    if not path.exists():
        profile_path, plan_path = folder / "input-profile.json", folder / "routing.json"
        profile = read_json(profile_path) if profile_path.is_file() else {}
        if policy == "blind" and profile.get("evidence_policy") != "blind":
            raise ValueError("Missing blind profile provenance.")
        packet, audit = assemble(saved, profile, read_json(plan_path) if plan_path.is_file() else {}, sample_id, policy)
        if packet["measurements"] and "harmonized" not in read_json(folder / "result.json"):
            publish_once(folder / "final-harmonized.json", saved["result"]["harmonized"])
            for measurement in packet["measurements"]:
                ref = audit[measurement["id"]]
                ref.update(artifact="final-harmonized.json", pointer=ref["pointer"].removeprefix("/harmonized"))
        output_schema = schema("output")
        instructions = SKILL_PATH.with_name("final-decision.md").read_text(encoding="utf8")
        messages = [{"role": "system", "content": instructions + "\nOutput JSON Schema:\n" + json.dumps(output_schema)},
                    {"role": "user", "content": json.dumps(packet, ensure_ascii=False, allow_nan=False)}]
        record = {"packet": packet, "messages": messages, "input_sha256": digest(messages), "output_schema": output_schema,
                  "audit": {"run_id": run_id, "pair_id": profile.get("pair_id"), "references": audit}}
        if publish_once(path, record):
            append_event(run_id, "final.input_prepared", "final_agent", "최종 판정 입력을 저장했습니다.",
                         evidence_policy=policy, input_sha256=record["input_sha256"])
    record = read_json(path)
    if record["packet"]["sample"]["sample_id"] != sample_id or record["packet"]["evidence_policy"] != policy:
        raise ValueError("A different sample already owns this run's decision input.")
    return record


def validate_decision(decision, record):
    validate(decision, record["output_schema"])
    packet = record["packet"]
    if (decision["sample_id"] != packet["sample"]["sample_id"] or decision["mode"] != packet["mode"]
            or decision["evidence_policy"] != packet["evidence_policy"]):
        raise ValueError("Decision does not match the sample, mode or evidence policy.")
    if decision["final_prediction"] not in ("ABSTAIN", decision["tentative_prediction"]):
        raise ValueError("Final direction conflicts with the tentative direction.")
    ids = {obs["id"] for step in packet["steps"] for obs in step["observations"]}
    ids.update(m["id"] for m in packet["measurements"])
    support, contradict = (set(decision[key]) for key in ("supporting_evidence_ids", "contradicting_evidence_ids"))
    if support & contradict or not (support | contradict) <= ids:
        raise ValueError("Unknown or conflicting evidence reference.")


def submit(run_id, input_sha256, decision, *, judge=None):
    folder = run_dir(run_id)
    record = read_json(folder / "final-input.json")
    if input_sha256 != record["input_sha256"] or digest(record["messages"]) != input_sha256:
        raise ValueError("Decision must identify the exact prepared messages.")
    validate_decision(decision, record)
    result = {"input_sha256": input_sha256, "judge": judge or {"source": "submitted"}, "decision": decision}
    path = folder / "final-decision.json"
    if publish_once(path, result):
        append_event(run_id, "final.decided", "final_agent", "최종 판정을 저장했습니다.",
                     final_prediction=decision["final_prediction"], input_sha256=input_sha256)
    stored = read_json(path)
    if stored["decision"] != decision or stored["input_sha256"] != input_sha256:
        raise ValueError("A different final decision has already been recorded for this run.")
    return stored


def decide(run_id, url, model):
    """Send only the frozen messages to an explicitly chosen local chat-completions server."""
    import requests

    parts = urlsplit(url)
    if (parts.scheme not in ("http", "https") or parts.hostname not in ("127.0.0.1", "::1", "localhost")
            or parts.username or parts.password or parts.query or parts.fragment or not model.strip()):
        raise ValueError("Supply a local chat completions URL and judge model name.")
    folder = run_dir(run_id)
    record = read_json(folder / "final-input.json")
    if (folder / "final-decision.json").is_file():
        stored = read_json(folder / "final-decision.json")
        judge = stored["judge"]
        if judge.get("requested_model") != model or judge.get("url") != url:
            raise ValueError("A different judge already finalized this run.")
        return stored
    with requests.Session() as session:
        session.trust_env = False
        response = session.post(url, json={"model": model, "messages": record["messages"],
                                "response_format": {"type": "json_object"}, "stream": False},
                                allow_redirects=False, timeout=(10, 300))
    if response.status_code != 200:
        raise ValueError(f"Judge returned HTTP {response.status_code}.")
    body = response.json()
    try:
        choice = body["choices"][0]
        message = choice["message"]
        if choice.get("finish_reason") != "stop" or message.get("tool_calls") or message.get("function_call"):
            raise ValueError("Expected a completed tool-free decision.")
        decision = json.loads(message["content"])
    except (KeyError, IndexError, TypeError) as exc:
        raise ValueError("Invalid chat completions response.") from exc
    return submit(run_id, record["input_sha256"], decision,
                  judge={"source": "local_chat", "requested_model": model, "model": body.get("model"), "url": url})
