"""Integration checks through real HTTP handlers and prediction subprocesses."""

import json
import time

import pytest
from starlette.testclient import TestClient

from dti_tool.runs import create_run, execute_run, get_run, run_prediction, run_dir, SKILL_PATH
from dti_tool.models import sha256
from dti_web.app import create_app

PAIR = {"smiles": "CCO", "protein_sequence": "ACDEFGHIK"}


def wait_result(client, run_id):
    deadline = time.monotonic() + 25
    while time.monotonic() < deadline:
        run = client.get(f"/api/runs/{run_id}").json()
        if run["status"] in {"success", "partial", "error"}:
            return run
        time.sleep(.05)
    pytest.fail("Worker did not finish in 25 seconds")


def test_web_runs_real_tool_and_downloads_failure_trace(tmp_path, monkeypatch):
    monkeypatch.setenv("DTI_MODEL_CACHE", str(tmp_path / "empty-model-cache"))
    with TestClient(create_app()) as client:
        assert client.get("/api/status").json()["checkpoint"]["status"] == "not_ready"
        queued = client.post("/api/runs", json=PAIR)
        assert queued.status_code == 202
        run_id = queued.json()["run_id"]
        run = wait_result(client, run_id)
        assert run["result"]["error"]["code"] == "MODEL_NOT_READY"
        assert run["result"]["prediction"] is None
        assert run["request"] == PAIR
        assert [event["event"] for event in run["events"]] == [
            "request.received", "skill.loaded", "profile.completed", "tool.started", "tool.failed", "outputs.harmonized", "run.failed"]
        assert run["events"][1]["details"]["sha256"] == sha256(SKILL_PATH)
        result = client.get(f"/api/runs/{run_id}/download/result")
        assert result.json() == run["result"]
        events = client.get(f"/api/runs/{run_id}/download/events").text.splitlines()
        assert [json.loads(line) for line in events] == run["events"]
        saved = client.get(f"/api/runs/{run_id}/download/profile").json()
        assert run["result"]["input_profile"]["pair_id"] == saved["pair_id"]
        assert client.post("/api/profile", json=PAIR).json() == saved
        assert client.get("/api/runs").json()["runs"][0]["run_id"] == run_id
        assert client.get("/api/runs/invalid").status_code == 404
        assert client.get(f"/api/runs/{run_id}/download/request").status_code == 404
        assert client.get(f"/api/runs/{run_id}/download/..%2F..%2FREADME.md").status_code == 404


def test_root_and_old_workbench_bookmark_open_projects():
    with TestClient(create_app()) as client:
        root = client.get("/")
        assert root.status_code == 200
        assert 'id="create-project"' in root.text
        assert 'id="prediction-form"' not in root.text
        assert root.content == client.get("/static/workbench.html").content
        assert client.get("/api/projects").json() == {"projects": []}
        assert client.get("/projects/missing", follow_redirects=False).status_code == 303


def test_project_runs_and_artifacts_stay_with_their_project():
    with TestClient(create_app()) as client:
        for name in (" ", None, "a" * 81):
            assert client.post("/api/projects", json={"name": name}).status_code == 400
        created = client.post("/api/projects", json={"name": "  연구 A ", "description": "결합 분석"})
        assert created.status_code == 201
        a = created.json()["id"]
        b = client.post("/api/projects", json={"name": "연구 B"}).json()["id"]
        assert client.get(f"/api/projects/{a}").json()["name"] == "연구 A"
        assert 'id="prediction-form"' in client.get(f"/projects/{a}").text
        assert client.post("/api/projects/missing/runs", json={}).status_code == 404
        assert client.get("/api/projects/missing/runs").status_code == 404
        # A terminal validation error exercises the actual worker without requiring a checkpoint.
        submitted = client.post(f"/api/projects/{a}/runs", json={"unexpected": True})
        assert submitted.status_code == 202
        run_id = submitted.json()["run_id"]
        assert wait_result(client, run_id)["project_id"] == a
        legacy = create_run(PAIR, source="cli")["run_id"]

    with TestClient(create_app()) as client:
        projects = {p["id"]: p for p in client.get("/api/projects").json()["projects"]}
        assert projects[a]["description"] == "결합 분석"
        assert {key: p["run_count"] for key, p in projects.items()} == {a: 1, b: 0, "legacy": 1}
        recent = client.get("/api/projects?view=overview").json()["recent_runs"]
        assert {(r["id"], r["project_id"]) for r in recent} == {(run_id, a), (legacy, "legacy")}
        assert next(r for r in recent if r["id"] == run_id)["status"] == "error"
        assert [r["run_id"] for r in client.get(f"/api/projects/{a}/runs").json()["runs"]] == [run_id]
        assert client.get(f"/api/projects/{b}/runs").json()["runs"] == []
        assert [r["run_id"] for r in client.get("/api/projects/legacy/runs").json()["runs"]] == [legacy]
        assert client.post("/api/projects/legacy/runs", json=PAIR).status_code == 409
        assert client.get(f"/api/projects/{a}/runs/{run_id}/download/result").json()["status"] == "error"
        for suffix in ("", "/download/result", "/download/events", "/complex.cif"):
            assert client.get(f"/api/projects/{b}/runs/{run_id}{suffix}").status_code == 404
        assert client.get(f"/api/projects/{a}/runs/{legacy}").status_code == 404


def test_agent_skill_run_appears_in_web_and_cannot_execute_twice(tmp_path, monkeypatch):
    monkeypatch.setenv("DTI_MODEL_CACHE", str(tmp_path / "empty-model-cache"))
    result = run_prediction(PAIR, source="agent", use_skill=True)
    run_id = result["trace"]["run_id"]
    with TestClient(create_app()) as client:
        record = client.get(f"/api/runs/{run_id}").json()
        assert record["source"] == "agent"
        assert record["result"] == result
    with pytest.raises(ValueError, match="already been claimed"):
        execute_run(run_id)
    assert get_run(run_id)["result"] == result


def test_direct_tool_does_not_claim_skill_use():
    result = run_prediction({"unexpected": True})
    events = get_run(result["trace"]["run_id"])["events"]
    assert "skill.loaded" not in [event["event"] for event in events]
    assert "tool.failed" in [event["event"] for event in events]


def test_local_api_rejects_cross_origin_bad_hosts_and_oversized_bodies():
    with TestClient(create_app()) as client:
        assert client.post("/api/runs", json=PAIR, headers={"Origin": "https://example.com"}).status_code == 403
        assert client.get("/", headers={"Host": "attacker.example"}).status_code == 400
        assert client.post("/api/runs", content="x").status_code == 415
        assert client.post("/api/runs", content="{", headers={"Content-Type": "application/json"}).status_code == 400
        assert client.post("/api/runs", json=[]).status_code == 400
        assert client.post("/api/runs", json={"smiles": "x" * 66000}).status_code == 413
        assert client.get("/api/runs").json() == {"runs": []}


def test_standalone_web_profile_reports_errors_without_creating_runs():
    with TestClient(create_app()) as client:
        assert client.post("/api/profile", json=PAIR).json()["models"]["Boltz2"]["eligible"]
        invalid = client.post("/api/profile", json={**PAIR, "protein_sequence": ">header"}).json()
        assert invalid["errors"][0]["field"] == "protein_sequence"
        assert client.post("/api/profile", json=[]).status_code == 400
        assert client.post("/api/profile", json={**PAIR, "smiles": "C" * 66000}).status_code == 413
        assert client.get("/api/runs").json() == {"runs": []}


def test_worker_spawn_failure_persists_terminal_error(monkeypatch):
    def fail(*args, **kwargs):
        raise OSError("test-only spawn failure")
    monkeypatch.setattr("dti_web.app.subprocess.Popen", fail)
    with TestClient(create_app()) as client:
        queued = client.post("/api/runs", json=PAIR).json()
        run = wait_result(client, queued["run_id"])
        assert run["result"]["error"]["code"] == "WORKER_FAILED"
        assert not any(event["event"] == "tool.completed" for event in run["events"])


def test_reading_trace_during_partial_utf8_append():
    run_id = create_run(PAIR)["run_id"]
    path = run_dir(run_id) / "events.jsonl"
    with path.open("ab") as handle:
        handle.write(b'{"message":"' + "예".encode("utf-8")[:2])
    record = get_run(run_id)
    assert record["status"] == "queued"
    assert len(record["events"]) == 1
