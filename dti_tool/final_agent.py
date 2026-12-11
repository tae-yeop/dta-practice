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
TASK = {"primary": "interaction_synthesis", "endpoint": "Kd", "operator": "<=", "threshold": 1000, "unit": "nM"}
METRIC_AXES = {"pKd": "Kd", "log10_IC50_uM": "IC50", "binding_probability": "interaction_score",
               "cosine_similarity": "interaction_score", "upstream_log_affinity": "ranking",
               "structure_iptm": "pose", "CNNscore": "pose", "CNNaffinity": "pose",
               "minimizedAffinity": "pose", "vina_energy": "pose", "rfscore_pK": "pose"}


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
    if code in ("POCKET_STRUCTURE_REQUIRED", "POCKET_SITE_REQUIRED", "POCKET_LOOKUP_FAILED", "POCKET_PREPARATION_FAILED"):
        return code.lower()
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
        pocket = item.get("quality", {}).get("pocket", {})
        if pocket.get("site_method") == "experimental_ligand_contacts":
            flags.append("experimental_ligand_defined_site")
        if pocket.get("retained_metals"):
            flags.append("pocket_metal_retained")
    if item["prediction"]["scale"] == "upstream_log_affinity":
        flags.append("endpoint_unverified")
    for n, (metric, value, cal, extra, path) in enumerate(observations(item, model, rows), offset + 1):
        eid = f"e{n}"
        scores.append({"id": eid, "metric": metric, "value": value, "calibration": cal, "unit": UNITS.get(metric), **extra})
        references[eid] = {"artifact": "result.json", "pointer": pointer + path, "step": step["id"]}
    validate(step, step_schema)
    return step, references


def complex_structures(profile, result, audit):
    pair_id = profile.get("pair_id")
    if not pair_id or (result.get("input_profile") or {}).get("pair_id", pair_id) != pair_id:
        return []
    records = {}

    def include(row, source, match, pointer):
        key = (row.get("pdb_id"), row.get("chain"), row.get("ccd"))
        if not all(isinstance(v, str) and v.strip() for v in key) or not source:
            return
        if key in records:
            return
        xid = f"x{len(records) + 1}"
        records[key] = {"id": xid, "pdb_id": key[0], "chain": key[1], "ccd": key[2],
                        "source": source, "ligand_match": match, "construct_status": row.get("construct_status", "not_verified")}
        audit[xid] = {"artifact": "input-profile.json", "pointer": pointer}

    compound_key = (profile.get("compound") or {}).get("inchikey")
    for i, pair in enumerate(profile.get("catalog", {}).get("pair", {}).get("matches", [])):
        row = pair.get("complex")
        if row and pair.get("category") == "documented_interaction":
            match = "exact_inchikey" if compound_key and compound_key == row.get("ccd_inchikey") else "catalog_compound"
            include(row, pair.get("evidence_url"), match, f"/catalog/pair/matches/{i}")
    public = profile.get("public_evidence", {}).get("structures", {})
    if public.get("status") == "matched" and public.get("pair_id") == pair_id:
        for i, row in enumerate(public["records"]):
            if (row.get("match") == "ligand_contact_on_mapped_target" and public.get("accession")
                    and row.get("accession") == public["accession"]):
                include(row, row.get("source_url"), "exact_inchikey", f"/public_evidence/structures/records/{i}")
    return list(records.values())


def docking_provenance(step, item, structures, policy):
    source = item.get("pose_source", {})
    if step["tool"] == "RFScore" and source.get("engine") in DOCKING:
        step["pose_source_engine"] = source["engine"]
    if policy != "with_assays":
        return
    pocket = source.get("pocket") or item.get("quality", {}).get("pocket", {})
    if pocket.get("site_method") != "experimental_ligand_contacts":
        return
    keys = ("pdb_id", "chain", "reference_ligand")
    if not all(isinstance(pocket.get(k), str) and pocket[k] for k in keys):
        return
    ref = {k: pocket[k] for k in keys}
    for row in structures:
        if (row["pdb_id"], row["chain"], row["ccd"]) == tuple(ref[k] for k in keys):
            ref["structure_id"] = row["id"]
            break
    step["pocket_source"] = ref


def assemble(saved, profile, plan, sample_id, policy):
    args, result = saved["request"], saved["result"]
    sample = {"sample_id": sample_id, "ligand_smiles": args["smiles"].strip(),
              "protein_sequence": normalize_sequence(args["protein_sequence"])}
    compound = profile.get("compound") or {}
    features = {k: compound[k] for k in ("heavy_atoms", "formal_charge") if k in compound}
    features["protein_length"] = len(sample["protein_sequence"])
    audit, count = {}, 0
    structures = complex_structures(profile, result, audit) if policy == "with_assays" else []
    packet = {"schema_version": "1.2", "mode": "TOOL", "task": TASK, "evidence_policy": policy,
              "sample": sample, "profile": features, "steps": [], "measurements": [], "structures": structures}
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
                if model in DOCKING or model == "RFScore":
                    docking_provenance(step, item, structures, policy)
                audit.update(references)
                count += len(references)
        packet["steps"].append(step)
    for index, route in enumerate(plan.get("routes", [plan])):
        for model, assessment in route.get("assessments", {}).items():
            if model in attempted or ("routes" in plan and not assessment.get("purpose_fit")):
                continue
            attempted.add(model)
            sid = f"s{len(packet['steps'])+1}"
            packet["steps"].append({"id": sid, "tool": model, "status": "skipped",
                                    "reason": skipped_reason(assessment), "observations": []})
            prefix = f"/routes/{index}" if "routes" in plan else ""
            audit[sid] = {"artifact": "routing.json", "pointer": prefix + "/assessments/" + model}
    if policy == "with_assays":
        for i, row in enumerate(rows):
            if row["kind"] != "measurement" or row.get("reason") or not finite(row.get("normalized_nM")) or not row.get("source"):
                continue
            raw = row["raw"]
            mid = f"m{len(packet['measurements'])+1}"
            construct = raw.get("construct", raw.get("construct_status"))
            packet["measurements"].append({"id": mid, "source": row["source"], "endpoint": row["endpoint"],
                "relation": row["relation"], "value": raw["value"], "unit": raw["unit"].strip(),
                **({"assay_name": raw["assay"]} if isinstance(raw.get("assay"), str) and raw["assay"].strip() else {}),
                **({"pmid": str(raw["pmid"])} if str(raw.get("pmid", "")).isdigit() else {}),
                "normalized_nM": row["normalized_nM"],
                "construct_status": construct if construct in ("verified", "not_verified") else "unknown"})
            audit[mid] = {"artifact": "result.json", "pointer": f"/harmonized/rows/{i}"}
    groups = {}
    for measurement in packet["measurements"]:
        groups.setdefault(measurement["endpoint"], []).append(measurement["id"])
    if structures:
        groups["experimental_complex"] = [row["id"] for row in structures]
    for step in packet["steps"]:
        for obs in step["observations"]:
            groups.setdefault(METRIC_AXES[obs["metric"]], []).append(obs["id"])
    packet["review_groups"] = groups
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
    if "interaction" in decision:
        interaction = decision["interaction"]
        cited = set(interaction["evidence_ids"])
        observed = {s["id"] for s in packet.get("structures", [])}
        observed.update(m["id"] for m in packet["measurements"]
                        if m["endpoint"] == "Kd" and m["relation"] in ("=", "<", "<=", "~"))
        if not cited <= ids | observed or (interaction["status"] != "INSUFFICIENT" and not cited):
            raise ValueError("Interaction judgment requires attributable evidence.")
        if interaction["status"] == "OBSERVED" and not cited & observed:
            raise ValueError("Observed binding requires a cited experimental complex or binding Kd.")
        if "review_groups" in packet:
            reviews = interaction["assessments"]
            if set(reviews) != set(packet["review_groups"]):
                raise ValueError("Assess each available evidence group exactly once.")
            for axis, expected in packet["review_groups"].items():
                if set(reviews[axis]["evidence_ids"]) != set(expected):
                    raise ValueError(f"Review all and only the supplied {axis} evidence IDs.")
            weights = {review["weight"] for review in reviews.values()}
            if interaction["status"] == "CONFLICTING" and "mixed" not in weights and not {"supports", "against"} <= weights:
                raise ValueError("A conflicting conclusion needs opposing evidence.")
            if interaction["status"] == "EVIDENCE_AGAINST" and "against" not in weights:
                raise ValueError("A negative conclusion needs evidence against interaction.")
            has_models = any(step["observations"] for step in packet["steps"])
            has_experiments = bool(packet["measurements"] or packet["structures"])
            if (interaction["model_summary"] is not None) != has_models or (
                    interaction["experimental_summary"] is not None) != has_experiments:
                raise ValueError("Model and experimental summaries must match the available sources.")


def upgrade_judgment(run_id):
    """Create one derived review of a legacy judgment, preserving its evidence and decision."""
    from filelock import FileLock
    from .harmonizer import harmonize
    from .profiler import catalog_matches
    from .public_evidence import public_evidence
    from .runs import fail_run, finish_run, write_json

    folder = run_dir(run_id)
    with FileLock(folder / ".judgment-upgrade.lock", timeout=15):
        marker = folder / "judgment-synthesis-upgrade.json"
        if marker.exists():
            return read_json(marker)["run_id"]
        saved = get_run(run_id)
        final = saved.get("final_decision", {}).get("decision", {})
        policy = final.get("evidence_policy")
        if not final or "assessments" in final.get("interaction", {}) or policy not in POLICIES:
            raise ValueError("이전 형식으로 저장된 판정에서 종합 판정을 요청할 수 있습니다.")
        snapshot = folder / "input-profile.json"
        profile = read_json(snapshot) if snapshot.is_file() else {}
        result = saved["result"]
        if profile.get("pair_id") != (result.get("input_profile") or {}).get("pair_id"):
            raise ValueError("원본 실행의 입력 쌍을 확인할 수 없습니다.")
        if policy == "blind" and profile.get("evidence_policy") != "blind":
            raise ValueError("Missing blind profile provenance.")
        # The original pre-interaction upgrade added public evidence to old public runs.
        if policy == "with_assays" and "interaction" not in final and profile.get("pair_id"):
            catalog = catalog_matches(profile["compound"], profile["protein"]["sequence_used"])
            if catalog["status"] == "queried":
                profile["catalog"] = catalog
            for name, report in public_evidence(profile).items():
                previous = profile.setdefault("public_evidence", {}).get(name, {})
                if report.get("retrieved_at", "") > previous.get("retrieved_at", ""):
                    profile["public_evidence"][name] = report
            result["harmonized"] = harmonize(result, profile)
        plan = read_json(folder / "routing.json") if (folder / "routing.json").is_file() else None
        task = saved.get("final_task") if policy == "blind" else None
        new_id = create_run(saved["request"], source="web", plan=None if task else plan, final_task=task, project_id=saved.get("project_id"),
                            judge_settings=saved.get("judge_settings"))["run_id"]
        new_folder = run_dir(new_id)
        try:
            write_json(new_folder / "input-profile.json", profile)
            if task and plan:
                write_json(new_folder / "routing.json", plan)
            append_event(new_id, "judgment.reused_predictions", "final_agent", "저장된 파이프라인 결과로 종합 판정을 요청합니다.",
                         source_run=run_id)
            finish_run(new_id, result)
            prepare(new_id, final["sample_id"], policy)
            write_json(marker, {"run_id": new_id})
        except (OSError, ValueError, KeyError) as exc:
            fail_run(new_id, "REVIEW_PREPARATION_FAILED", str(exc))
            raise
        return new_id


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
