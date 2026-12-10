import json

import numpy as np
import pytest

from dti_tool.caster import reference
from dti_tool.harmonizer import harmonize
from dti_tool.models import PROJECT, ToolError
from dti_tool.rfscore import features, source_item
from dti_tool.router import route_models
from dti_tool.runs import create_run, execute_run, finish_run


def test_caster_requires_matched_structure_and_separates_kd_from_pose_scores():
    request = json.loads((PROJECT / "examples/requests/ibuprofen-cox1.json").read_text())
    _, record = reference(request["protein_sequence"])
    assert (record["pdb_id"], record["chain"]) == ("6Y3C", "A")
    for seq, blind in [("ACDE", False), (request["protein_sequence"], True)]:
        with pytest.raises(ToolError) as error:
            reference(seq, blind=blind)
        assert error.value.code == "STRUCTURE_NOT_READY"
    predictions = [{"status": "success", "prediction": {"raw_value": 6, "scale": s, "endpoint": e}}
                   for s, e in [("pKd", "Kd"), ("rfscore_pK", "mixed_binding_affinity")]]
    kd, pose = harmonize({"results": predictions})["rows"]
    assert kd["normalized_nM"] == 1000 and pose["normalized_nM"] is None
    profile = {"status": "success", "pair_id": "example", "models": {"CASTER_DTA": {"eligible": True}}}
    plan = route_models(profile, "structure_dta", readiness={"CASTER_DTA": "ready"})
    assert plan["action"] == "execute" and plan["selected_models"] == ["CASTER_DTA"]


def test_rfscore_fixed_pose_features_and_distance_checks():
    receptor = (np.array([6, 8]), np.array([[0, 0, 0], [15, 0, 0]]))
    ligand = (np.array([7]), np.array([[3, 0, 0]]))
    contacts, nearest = features(receptor, ligand)
    assert nearest == 3 and contacts.sum() == 2
    assert contacts[4] == contacts[6] == 1  # N:C and N:O in upstream order, 12 Å inclusive.
    for x in (0.1, 30, np.nan):
        with pytest.raises(ToolError, match="atom coordinates|heavy atoms"):
            features(receptor, (ligand[0], np.array([[x, 0, 0]])))
    with pytest.raises(ToolError):
        source_item({"result": {"status": "error", "requested_model": "Vina"}}, "Vina")


def test_rescore_requires_source_project_and_same_pair():
    request = {"smiles": "CCO", "protein_sequence": "ACDE"}
    source = create_run(request, project_id="a")["run_id"]
    finish_run(source, {"status": "error", "error": {"code": "POCKET_NOT_READY"}})
    for proj, smiles, code in [("b", "CCO", "INVALID_ARGUMENT"), ("a", "CC", "INVALID_ARGUMENT"),
                                ("a", "CCO", "POSE_NOT_READY")]:
        run = create_run({**request, "smiles": smiles, "model": "RFScore",
                          "pose_source": {"run_id": source, "engine": "Vina"}}, project_id=proj)
        result = execute_run(run["run_id"])
        assert result["status"] == "error" and result["error"]["code"] == code
