import json
import subprocess
import threading
import time

from starlette.testclient import TestClient

from dti_tool import codex_judge, runs
from dti_web.app import create_app, judgment_view


def test_codex_exec_receives_model_and_reasoning_overrides(monkeypatch):
    commands = []
    messages = [{"role": "user", "content": "test input"}]

    class Process:
        returncode = 0

        def __init__(self, args, **kwargs):
            commands.append(args)

        def communicate(self, prompt, timeout):
            assert json.loads(prompt) == messages
            return (b'{"type":"item.completed","item":{"type":"agent_message","text":"{}"}}\n'
                    b'{"type":"turn.completed"}\n', None)

    monkeypatch.setattr(codex_judge, "codex_executable", lambda: "codex")
    monkeypatch.setattr(subprocess, "run", lambda *args, **kw: subprocess.CompletedProcess([], 0, b"ChatGPT", b""))
    monkeypatch.setattr(subprocess, "Popen", Process)
    record = {"messages": messages, "input_sha256": codex_judge.digest(messages)}
    for model, effort in [(None, None), ("judge-a", "medium")]:
        _, judge = codex_judge.codex_reply(record, {"model": model, "reasoning_effort": effort})
        assert (judge["requested_model"], judge["reasoning_effort"]) == (model, effort)
    auto, selected = commands
    assert "--model" not in auto and not any("model_reasoning_effort" in arg for arg in auto)
    assert selected[selected.index("--model") + 1] == "judge-a"
    assert ("-c", 'model_reasoning_effort="medium"') in zip(selected, selected[1:])


def test_codex_follows_prediction_and_retry_reuses_the_same_evidence(monkeypatch):
    calls = []
    entered, release = threading.Event(), threading.Event()

    async def predict(run_id, semaphore):
        runs.finish_run(run_id, {"status": "success", "results": [
            {"requested_model": "CASTER_DTA", "status": "success", "prediction": {"scale": "pKd", "raw_value": 6.5}},
            {"requested_model": "ConPLex_v1_BindingDB", "status": "success",
             "prediction": {"scale": "cosine_similarity", "raw_value": 0.4}}
        ]})

    def reply(record, settings):
        calls.append((record["input_sha256"], settings))
        entered.set()
        assert release.wait(5)
        answer = {"mode": "TOOL", "sample_id": record["packet"]["sample"]["sample_id"], "evidence_policy": "with_assays",
                  "interaction": {"status": "SUPPORTED", "summary": "구조 기반 예측", "evidence_ids": ["e1"],
                                  "model_summary": "모델 간 비교", "experimental_summary": None,
                                  "assessments": {axis: {"weight": "context", "evidence_ids": ids, "summary": axis}
                                                  for axis, ids in record["packet"]["review_groups"].items()}},
                  "tentative_prediction": "BINDING", "final_prediction": "ABSTAIN", "summary": "Test summary",
                  "binding_score": None, "confidence_score": None, "abstain_reason": "No measured Kd",
                  "supporting_evidence_ids": ["e999" if len(calls) == 1 else "e1"],
                  "contradicting_evidence_ids": [], "missing_information": []}
        return answer, {"source": "codex_cli", "requested_model": settings["model"], "reasoning_effort": settings["reasoning_effort"]}

    def wait_for(client, path, status):
        deadline = time.monotonic() + 5
        while time.monotonic() < deadline:
            run = client.get(path).json()
            if run["judgment"]["status"] == status:
                return run
            time.sleep(.02)
        raise AssertionError("Missing judgment state " + status)

    monkeypatch.setattr("dti_web.app.run_worker", predict)
    monkeypatch.setattr(codex_judge, "codex_reply", reply)
    catalog = {"models": [{"id": "judge-a", "efforts": ["low", "high"]}], "default_model": None}
    monkeypatch.setattr(codex_judge, "judge_catalog", lambda: catalog)
    with TestClient(create_app()) as client:
        project = client.post("/api/projects", json={"name": "A"}).json()["id"]
        other = client.post("/api/projects", json={"name": "B"}).json()["id"]
        path = f"/api/projects/{project}/runs"
        settings = {"model": "judge-a", "reasoning_effort": "low"}
        retry_settings = {**settings, "reasoning_effort": "high"}
        pair = {"smiles": "CCO", "protein_sequence": "ACDEFGHIK"}
        invalid = {**settings, "reasoning_effort": "unknown"}
        assert client.post(path, json={**pair, "judge_settings": invalid}).status_code == 400
        rid = client.post(path, json={**pair, "judge_settings": settings}).json()["run_id"]
        path += "/" + rid
        try:
            assert entered.wait(5)
            running = client.get(path).json()
            assert running["judgment"]["status"] == "running"
            assert running["judge_settings"] == settings and running["request"] == pair
            assert client.post(path + "/judgment", json={}).status_code == 202
            assert client.post(path.replace(project, other) + "/judgment", json={}).status_code == 404
        finally:
            release.set()
        failed = wait_for(client, path, "failed")
        assert failed["status"] == "success" and "final_decision" not in failed
        assert client.post(path + "/judgment", json={"judge_settings": retry_settings}).status_code == 202
        saved = wait_for(client, path, "complete")
        assert saved["judgment"]["evidence"]["e1"]["value"] == 6.5
        assert saved["judgment"]["evidence"]["e2"]["value"] == 0.4
        assert [step["observations"] for step in saved["judgment"]["steps"]] == [["e1"], ["e2"]]
        assert saved["final_decision"]["decision"]["supporting_evidence_ids"] == ["e1"]
        assert saved["final_decision"]["decision"]["final_prediction"] == "ABSTAIN"
        assert client.post(path + "/judgment", json={}).status_code == 200
        sha = saved["final_decision"]["input_sha256"]
        assert calls == [(sha, settings), (sha, retry_settings)]
        assert saved["judge_settings"] == retry_settings
        assert saved["final_decision"]["judge"]["reasoning_effort"] == "high"
        assert sum(e["event"] == "final.decided" for e in saved["events"]) == 1


def test_assay_ledger_resolves_frozen_row_references_and_respects_blind_policy():
    run_id = "1" * 32
    run = {"run_id": run_id, "final_decision": {"decision": {}}}
    folder = runs.run_dir(run_id)
    folder.mkdir(parents=True)
    assays = {"status": "matched", "matched_assays": 3, "reviewed_assays": 2}
    runs.write_json(folder / "input-profile.json", {"public_evidence": {"assays": assays}})
    packet = {"task": {}, "steps": [], "evidence_policy": "with_assays",
              "measurements": [{"id": "m1"}, {"id": "m2"}, {"id": "m3"}]}
    refs = {"m1": {"artifact": "result.json", "pointer": "/harmonized/rows/1"},
            "m2": {"artifact": "final-harmonized.json", "pointer": "/rows/2"},
            "m3": {"artifact": "result.json", "pointer": "/other/3"}}
    record = {"packet": packet, "audit": {"references": refs}}
    runs.write_json(folder / "final-input.json", record)
    view = judgment_view(run, False)
    assert view["assay_lookup"] == assays
    assert view["measurement_rows"] == {"1": "m1", "2": "m2"}
    packet.update(evidence_policy="blind", measurements=[])
    runs.write_json(folder / "final-input.json", record)
    blind = judgment_view(run, False)
    assert blind["assay_lookup"] == blind["measurement_rows"] == blind["evidence"] == {}
