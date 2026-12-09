import hashlib
import json

import pytest
from rdkit import Chem

from dti_tool.docking import load_pocket, parse_poses
from dti_tool.models import MODELS, PROJECT, ToolError, sha256
from dti_tool.profiler import profile_input
from dti_tool.router import route_models
from scripts.prepare_docking_pocket import prepare


def test_cox1_example_uses_the_registered_human_channel(tmp_path, monkeypatch):
    monkeypatch.setenv("DTI_DOCKING_POCKETS", str(tmp_path))
    pair = json.loads((PROJECT / "examples/requests/ibuprofen-cox1.json").read_text())
    sequence = pair["protein_sequence"]
    assert not profile_input(pair["smiles"], sequence)["models"]["Vina"]["eligible"]
    folder = prepare("cox1")
    receptor, pocket = load_pocket(sequence)
    assert receptor.parent == folder
    assert pocket["chain"] == "A" and "6Y3C" in pocket["site"]
    assert pocket["center"] == pytest.approx([-32.880, -44.342, 4.029], abs=0.001)
    assert profile_input(pair["smiles"], sequence)["models"]["Vina"]["eligible"]
    assert prepare("cox1") == folder


def test_docking_requires_sequence_matched_intact_receptor(tmp_path, monkeypatch):
    seq = "ACDE"
    key = hashlib.sha256(seq.encode()).hexdigest()
    monkeypatch.setenv("DTI_DOCKING_POCKETS", str(tmp_path))
    ready = dict.fromkeys(MODELS, "ready")
    assert route_models(profile_input("CCO", seq), "docking", readiness=ready)["action"] == "no_candidate"
    folder = tmp_path / key
    folder.mkdir()
    rec = folder / "receptor.pdbqt"
    rec.write_text("test receptor")
    pocket = {"sequence_sha256":key,"receptor_sha256":sha256(rec),"chain":"A","site":"test","source":"example",
              "center":[1,2,3],"size":[20,20,20]}
    (folder / "pocket.json").write_text(json.dumps(pocket))
    assert load_pocket(seq)[0] == rec
    profile = profile_input("CCO", seq)
    assert route_models(profile, "docking", readiness=ready)["selected_models"] == ["Vina"]
    assert route_models(profile, "docking", readiness={"GNINA":"ready"})["selected_models"] == ["GNINA"]
    assert route_models(profile, "ic50_prediction", readiness={"GNINA":"ready"})["action"] == "no_candidate"
    rec.write_text("changed")
    with pytest.raises(ToolError, match="digest"):
        load_pocket(seq)


def test_gnina_requires_all_three_finite_pose_scores(tmp_path):
    path = tmp_path / "poses.sdf"
    mol = Chem.MolFromSmiles("CCO")
    scores = {"CNNaffinity": 5.3, "CNNscore": .6, "minimizedAffinity": -4.5}
    for key,value in scores.items():
        mol.SetDoubleProp(key, value)
    with Chem.SDWriter(str(path)) as writer:
        writer.write(mol)
    assert parse_poses(path, "GNINA") == [scores]
    mol.ClearProp("CNNaffinity")
    with Chem.SDWriter(str(path)) as writer:
        writer.write(mol)
    with pytest.raises(KeyError):
        parse_poses(path, "GNINA")


def test_run_pose_download_is_scoped_to_saved_engine_and_job(tmp_path, monkeypatch):
    from starlette.testclient import TestClient
    from dti_tool.runs import create_run, finish_run
    from dti_web.app import create_app
    monkeypatch.setenv("DTI_RUNS_DIR", str(tmp_path / "runs"))
    root = tmp_path / "jobs"
    monkeypatch.setenv("DTI_DOCKING_RUNS_DIR", str(root))
    path = root / ("a" * 32) / "poses.pdbqt"
    path.parent.mkdir(parents=True)
    path.write_text("test pose")
    run_id = create_run({})["run_id"]
    result = {"status":"success", "requested_model":"Vina", "artifacts":{"docked_poses":str(path)}}
    finish_run(run_id, result)
    with TestClient(create_app()) as client:
        url = f"/api/runs/{run_id}/download/"
        assert client.get(url+"vina-poses").text == "test pose"
        assert client.get(url+"gnina-poses").status_code == 404
        assert client.get(url+"harmonized").json()["rows"][0]["source"] == "Vina"
        result["artifacts"]["docked_poses"] = str(tmp_path / "poses.pdbqt")
        finish_run(run_id, result)
        assert client.get(url+"vina-poses").status_code == 404
