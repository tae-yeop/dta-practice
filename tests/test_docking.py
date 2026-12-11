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


def test_ca2_setup_reuses_experimental_site_and_retains_zinc(tmp_path, monkeypatch):
    from dti_tool.docking import blind_pockets
    from dti_tool.pocket_setup import prepare_pocket
    monkeypatch.setenv("DTI_DOCKING_POCKETS", str(tmp_path))
    seq = json.loads((PROJECT / "examples/requests/methazolamide-ca2.json").read_text())["protein_sequence"]
    profile = profile_input("CCO", seq)
    readiness = {"Vina": "ready"}
    route = route_models(profile, "docking", readiness=readiness, allow_pocket_setup=True)
    assert route["prepare_pocket"] and route["selected_models"] == ["Vina"]
    assert route_models(profile, "docking", 1, readiness=readiness, allow_pocket_setup=True)["action"] == "no_candidate"
    assert route_models({**profile, "evidence_policy":"blind"}, "docking", readiness=readiness,
                        allow_pocket_setup=True)["action"] == "no_candidate"
    with blind_pockets([]), pytest.raises(ToolError):
        prepare_pocket(seq)
    pocket = prepare_pocket(seq)
    receptor, _ = load_pocket(seq)
    atoms = receptor.read_text().splitlines()
    assert pocket["reference_ligand"] == "MZM" and pocket["retained_metals"] == ["A:ZN301"]
    assert any(a.endswith(" Zn") for a in atoms) and all(" MZM " not in a for a in atoms)
    stamp = receptor.stat().st_mtime_ns
    assert prepare_pocket(seq) == pocket and receptor.stat().st_mtime_ns == stamp
    assert not route_models(profile_input("CCN", seq), "docking", readiness=readiness,
                            allow_pocket_setup=True).get("prepare_pocket")
    with pytest.raises(ToolError) as error:
        prepare_pocket("ACDE", cif_path=PROJECT / "examples/structures/5C8I.cif.gz", chain="A", ligand="MZM")
    assert error.value.code == "POCKET_SITE_REQUIRED"


def test_missing_experimental_structure_reported_in_run(tmp_path, monkeypatch):
    from dti_tool.runs import create_run, execute_run, get_run
    monkeypatch.setenv("DTI_DOCKING_POCKETS", str(tmp_path / "pockets"))
    monkeypatch.setattr("dti_tool.pocket_setup._search", lambda *args: [])
    args = {"smiles": "CCO", "protein_sequence": "ACDEFGHIKLMNPQRSTVWY", "model": "Vina"}
    profile = profile_input(args["smiles"], args["protein_sequence"])
    route = route_models(profile, "docking", readiness={"Vina":"ready"}, allow_pocket_setup=True)
    run_id = create_run(args, plan=route)["run_id"]
    result = execute_run(run_id)
    assert result["status"] == "error" and result["error"]["code"] == "POCKET_STRUCTURE_REQUIRED"
    assert any(event["event"] == "pocket.failed" for event in get_run(run_id)["events"])


def test_failed_pocket_setup_preserves_other_model_execution(monkeypatch):
    from dti_tool.core import execute_tool
    calls = []
    def record_call(**kwargs):
        calls.append(kwargs["model"])
        return {"status": "success"}
    monkeypatch.setattr("dti_tool.core._predict_dta", record_call)
    result = execute_tool({"smiles":"CCO", "protein_sequence":"ACDE", "models":["Vina","CNN_CNN_BindingDB"]},
                          preparation_errors={"Vina": ToolError("POCKET_SITE_REQUIRED", "Select a binding site.")})
    assert calls == ["CNN_CNN_BindingDB"] and result["status"] == "partial"
    assert result["results"][0]["error"]["code"] == "POCKET_SITE_REQUIRED"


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
