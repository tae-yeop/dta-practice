import json
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from dti_tool import final_agent as final, profiler, runs
from dti_tool.docking import blind_pockets, load_pocket
from dti_tool.input_rules import parse_ligand
from dti_tool.models import ToolError


SAMPLE = {"sample_id": "pilot-1", "ligand_smiles": "CCO", "protein_sequence": "ACDEFGHIK"}


def blind_run(monkeypatch):
    def denied(*args, **kwargs):
        pytest.fail("Blind execution attempted to read external evidence")
    for name in ("catalog_matches", "lookup_evidence", "public_evidence", "audit_training", "protein_structures"):
        monkeypatch.setattr(profiler, name, denied)
    monkeypatch.setattr("dti_tool.__main__.checkpoint_status", lambda name: {"checkpoint": {"status": "ready"}})
    monkeypatch.setattr("dti_tool.core.execute_tool", denied)
    return final.run_sample(SAMPLE, "blind", purpose="ranking", budget_seconds=1)


def abstention():
    return {"mode": "TOOL", "sample_id": "pilot-1", "evidence_policy": "blind", "final_prediction": "ABSTAIN",
            "interaction": {"status": "INSUFFICIENT", "summary": "관측값 없음", "evidence_ids": [],
                            "model_summary": None, "experimental_summary": None, "assessments": {}},
            "tentative_prediction": None, "binding_score": None, "confidence_score": None,
            "supporting_evidence_ids": [], "contradicting_evidence_ids": [],
            "missing_information": ["No scored model"], "abstain_reason": "No model fit the runtime budget."}


def test_blind_source_and_zero_candidate(monkeypatch):
    rid, record = blind_run(monkeypatch)
    packet = record["packet"]
    assert not packet["measurements"] and len(packet["steps"]) == len(final.MODELS)
    assert {s["reason"] for s in packet["steps"]} == {"not_selected", "budget_exceeded"}
    assert not any(s["observations"] for s in packet["steps"])
    assert json.loads(record["messages"][1]["content"]) == packet
    for private in ("routing.json", "pair_id", "input-profile.json", rid):
        assert private not in record["messages"][1]["content"]
    assert "tool.started" not in [e["event"] for e in runs.get_run(rid)["events"]]
    assert final.prepare(rid, "pilot-1", "blind") == record
    ordinary = runs.create_run({})["run_id"]
    with pytest.raises(ValueError, match="policy"):
        final.prepare(ordinary, "pilot-1", "blind")
    with pytest.raises(ValueError, match="policy"):
        final.prepare(rid, "pilot-1", "with_assays")


def test_references_and_immutable_decision(monkeypatch):
    rid, record = blind_run(monkeypatch)
    reply = abstention()
    for changes in ({"confidence_score": float("nan")}, {"supporting_evidence_ids": ["e2"]},
                    {"contradicting_evidence_ids": ["s1"]}, {"sample_id": "other"}, {"binding_score": True},
                    {"abstain_reason": "  "}, {"final_prediction": "BINDING", "abstain_reason": None}):
        with pytest.raises(ValueError):
            final.submit(rid, record["input_sha256"], {**reply, **changes})
    with pytest.raises(ValueError, match="exact"):
        final.submit(rid, "wrong", reply)
    assert not (runs.run_dir(rid) / "final-decision.json").exists()
    result = final.submit(rid, record["input_sha256"], reply)
    assert result == final.submit(rid, record["input_sha256"], reply) == runs.get_run(rid)["final_decision"]
    with pytest.raises(ValueError, match="already"):
        final.submit(rid, record["input_sha256"], {**reply, "confidence_score": 0.2})


def test_decide_sends_only_frozen_messages(monkeypatch):
    rid, record = blind_run(monkeypatch)
    received = []

    class Judge(BaseHTTPRequestHandler):
        def do_POST(self):
            received.append(json.loads(self.rfile.read(int(self.headers["Content-Length"]))))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(json.dumps({"model": "contract-fixture", "choices": [{"finish_reason": "stop",
                "message": {"role": "assistant", "content": json.dumps(abstention())}}]}).encode())

    with HTTPServer(("127.0.0.1", 0), Judge) as server:
        worker = threading.Thread(target=server.handle_request, daemon=True)
        worker.start()
        url = f"http://127.0.0.1:{server.server_port}/v1/chat/completions"
        decision = final.decide(rid, url, "contract-fixture")
        worker.join(5)
    assert received == [{"model": "contract-fixture", "messages": record["messages"],
                         "response_format": {"type": "json_object"}, "stream": False}]
    assert decision["decision"] == abstention()
    assert final.decide(rid, url, "contract-fixture") == decision


def test_model_and_assay_evidence_and_audit():
    def item(name, scale, value, **fields):
        return {"requested_model": name, "status": "success", "prediction": {"scale": scale, "raw_value": value, **fields}}
    models = [item("CNN_CNN_BindingDB", "upstream_log_affinity", 3.2),
              item("MPNN_CNN_BindingDB", "upstream_log_affinity", 4.2),
              item("ConPLex_v1_BindingDB", "cosine_similarity", .6),
              item("Boltz2", "log10_IC50_uM", -1, endpoint="IC50", binding_probability=.7),
              item("GNINA", "gnina_cnn_affinity", 5, poses=[{"CNNaffinity": 5, "CNNscore": .8, "minimizedAffinity": -6}]),
              item("Vina", "vina_kcal_mol", -7, poses=[{"vina_energy": -7}, {"vina_energy": -6}]),
              {"requested_model": "Vina", "status": "error", "error": {"code": "POCKET_NOT_READY"}},
              item("GNINA", "gnina_cnn_affinity", 5, poses=[{"CNNaffinity": 5}])]
    models[3]["quality"] = {"structure_confidence": {"iptm": .73}}
    raw = {"pair_id": "pair", "source": "local", "endpoint": "Kd", "value": 1, "unit": "uM", "relation": ">="}
    profile = {"pair_id": "pair", "enrichment": {"experimental_assays_exact_pair": {"records": [raw, {**raw, "pair_id": "other"}]}}}
    args = {"smiles": "CCO", "protein_sequence": " acd "}
    result = {"results": models, "status": "partial"}
    rid = runs.create_run(args)["run_id"]
    runs.write_json(runs.run_dir(rid) / "input-profile.json", profile)
    runs.finish_run(rid, result)  # legacy result, no persisted harmonized rows
    record = final.prepare(rid, "test", "with_assays")
    packet = record["packet"]
    boltz, gnina, vina, failure, invalid = packet["steps"][3:]
    assert [o["metric"] for o in boltz["observations"]] == ["log10_IC50_uM", "binding_probability", "structure_iptm"]
    assert boltz["observations"][0]["normalized_nM"] == 100
    assert [o["unit"] for o in gnina["observations"]] == ["pK", None, "kcal/mol"]
    assert len(vina["observations"]) == 1 and vina["pose_count"] == 2
    assert failure["reason"] == "no_registered_pocket" and not failure["observations"]
    assert invalid["reason"] == "invalid_output" and not invalid["observations"]
    assert packet["measurements"] == [{"id": "m1", "source": "local", "endpoint": "Kd", "value": 1, "unit": "uM",
                                      "relation": ">=", "normalized_nM": 1000, "construct_status": "unknown"}]
    for identifier, ref in record["audit"]["references"].items():
        source = runs.read_json(runs.run_dir(rid) / ref["artifact"])
        for part in ref["pointer"].strip("/").split("/"):
            source = source[int(part)] if isinstance(source, list) else source[part]
        if identifier.startswith("e"):
            assert isinstance(source, (int, float))
    with pytest.raises(ValueError, match="different sample"):
        final.prepare(rid, "different", "with_assays")


def test_reviewed_pockets(monkeypatch, tmp_path):
    import hashlib
    seq = "ACD"
    key = hashlib.sha256(seq.encode()).hexdigest()
    root = tmp_path / key
    root.mkdir()
    (root / "receptor.pdbqt").write_bytes(b"receptor")
    pocket = {"sequence_sha256": key, "receptor_sha256": hashlib.sha256(b"receptor").hexdigest(),
              "source": "structure", "chain": "A", "site": "site", "center": [0]*3, "size": [6]*3}
    path = root / "pocket.json"
    runs.write_json(path, pocket)
    manifest = hashlib.sha256(path.read_bytes()).hexdigest()
    monkeypatch.setenv("DTI_DOCKING_POCKETS", str(tmp_path))
    for references, allowed in [(["OCC"], False), (["CCN"], True), ([], True)]:
        with blind_pockets(final.approved_pockets({manifest: references}, parse_ligand("CCO"))):
            if allowed:
                assert load_pocket(seq)[1] == pocket
            else:
                with pytest.raises(ToolError):
                    load_pocket(seq)
    runs.write_json(path, {**pocket, "size": [3]*3})
    with blind_pockets([manifest]), pytest.raises(ToolError):
        load_pocket(seq)


def test_experimental_complex_and_pose_reuse_are_pair_scoped():
    public = {"status": "matched", "pair_id": "pair", "accession": "P00001",
              "records": [{"pdb_id": "1ABC", "chain": "A", "ccd": "LIG", "accession": "P00001",
                           "source_url": "https://www.rcsb.org/structure/1ABC", "match": "ligand_contact_on_mapped_target"}]}
    profile = {"public_evidence": {"structures": public}, "pair_id": "pair"}
    pocket = {"pdb_id": "1ABC", "chain": "A", "reference_ligand": "LIG", "site_method": "experimental_ligand_contacts"}
    vina = {"requested_model": "Vina", "status": "success", "quality": {"pocket": pocket},
            "prediction": {"scale": "vina_kcal_mol", "poses": [{"vina_energy": -6.0}]}}
    args = {"smiles": "CCO", "protein_sequence": "ACD"}
    saved = {"request": args, "result": {"input_profile": {"pair_id": "pair"}, "harmonized": {"rows": []}, "results": [vina]}}
    def assemble(policy="with_assays"):
        return final.assemble(saved, profile, {}, "pilot-1", policy)[0]

    packet = assemble()
    assert packet["structures"][0]["ligand_match"] == "exact_inchikey"
    assert packet["steps"][0]["pocket_source"]["structure_id"] == packet["structures"][0]["id"]
    pocket["reference_ligand"] = "OTHER"
    assert "structure_id" not in assemble()["steps"][0]["pocket_source"]
    blind = assemble("blind")
    assert not blind["structures"] and "pocket_source" not in blind["steps"][0]
    public["pair_id"] = "different"
    assert not assemble()["structures"]

    decision = {**abstention(), "evidence_policy": "with_assays",
                "interaction": {"status": "OBSERVED", "summary": "복합체 실험", "evidence_ids": ["x1"],
                                "model_summary": "재도킹", "experimental_summary": "실험 복합체",
                                "assessments": {"experimental_complex": {"weight": "supports", "summary": "복합체", "evidence_ids": ["x1"]},
                                                "pose": {"weight": "context", "summary": "참조 포켓", "evidence_ids": ["e1"]}}}}
    record = {"packet": packet, "output_schema": final.schema("output")}
    final.validate_decision(decision, record)
    for ids in ([], ["e1"], ["x2"]):
        with pytest.raises(ValueError):
            final.validate_decision({**decision, "interaction": {**decision["interaction"], "evidence_ids": ids}}, record)
    with pytest.raises(ValueError):
        final.validate_decision({**decision, "supporting_evidence_ids": ["x1"]}, record)


def test_upgrade_archived_review_preserves_original_and_reuses_child(monkeypatch):
    args = {"smiles": "CCO", "protein_sequence": "ACD"}
    parent = runs.create_run(args, project_id="project")["run_id"]
    folder = runs.run_dir(parent)
    runs.write_json(folder / "input-profile.json", {"pair_id": "pair", "compound": {}, "protein": {"sequence_used": "ACD"}})
    runs.finish_run(parent, {"status": "success", "input_profile": {"pair_id": "pair"}, "results": []})
    original = {"decision": {"sample_id": "pilot-1", "evidence_policy": "with_assays", "final_prediction": "ABSTAIN"}}
    runs.write_json(folder / "final-decision.json", original)
    monkeypatch.setattr(profiler, "catalog_matches", lambda *args: {"status": "queried"})
    child = final.upgrade_judgment(parent)
    assert final.upgrade_judgment(parent) == child != parent
    assert runs.read_json(folder / "final-decision.json") == original
    assert runs.get_run(child)["project_id"] == "project"
    assert runs.read_json(runs.run_dir(child) / "final-input.json")["packet"]["schema_version"] == "1.2"


def test_functional_evidence_can_support_interaction_with_unresolved_kd():
    groups = {"Ki": ["m1"], "IC50": ["m2", "e1"]}
    packet = {"sample": SAMPLE, "mode": "TOOL", "evidence_policy": "with_assays", "review_groups": groups,
              "steps": [{"observations": [{"id": "e1"}]}], "structures": [],
              "measurements": [{"id": "m1", "endpoint": "Ki"}, {"id": "m2", "endpoint": "IC50"}]}
    reviews = {axis: {"weight": "supports", "summary": axis, "evidence_ids": ids} for axis, ids in groups.items()}
    interaction = {"status": "SUPPORTED", "summary": "기능적 상호작용 지지", "model_summary": "예측 억제 농도",
                   "experimental_summary": "억제 활성 관찰", "evidence_ids": ["m1", "m2"], "assessments": reviews}
    decision = {**abstention(), "interaction": interaction, "evidence_policy": "with_assays"}
    record = {"packet": packet, "output_schema": final.schema("output")}
    final.validate_decision(decision, record)
    for patch in ({"assessments": {"Ki": reviews["Ki"]}},
                  {"assessments": {**reviews, "IC50": {**reviews["IC50"], "evidence_ids": ["m2"]}}},
                  {"status": "OBSERVED"}, {"status": "CONFLICTING"}, {"model_summary": None}):
        with pytest.raises(ValueError):
            final.validate_decision({**decision, "interaction": {**interaction, **patch}}, record)


def test_blind_review_upgrades_without_opening_public_sources(monkeypatch):
    rid, record = blind_run(monkeypatch)
    folder = runs.run_dir(rid)
    # Completed v1.1 reviews retain the frozen schema used to accept the response.
    old = record["output_schema"]["properties"]["interaction"]
    for key in ("assessments", "model_summary", "experimental_summary"):
        old["required"].remove(key)
        del old["properties"][key]
    record["packet"].pop("review_groups")
    record["packet"]["schema_version"] = "1.1"
    reply = abstention()
    reply["interaction"] = {"status": "INSUFFICIENT", "summary": "근거 부족", "evidence_ids": []}
    final.validate_decision(reply, record)
    runs.write_json(folder / "final-decision.json", {"decision": reply})
    child = final.upgrade_judgment(rid)
    packet = runs.read_json(runs.run_dir(child) / "final-input.json")["packet"]
    assert packet["evidence_policy"] == "blind" and packet["sample"] == record["packet"]["sample"]
    assert not packet["review_groups"] and not packet["measurements"] and not packet["structures"]
