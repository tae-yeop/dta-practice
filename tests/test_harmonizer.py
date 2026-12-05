from dti_tool.harmonizer import harmonize


def test_assay_qualifiers_and_predictions_survive_scale_grouping():
    source = {"pair_id": "pair", "reference_id": "example", "endpoint": "IC50", "unit": "µM", "relation": "<", "value": .2}
    profile = {"pair_id": "pair", "enrichment": {"experimental_assays_exact_pair":
               {"source": "test reference", "records": [source, {**source, "pair_id": "other"}, {**source, "unit": "mm"}]}}}
    def prediction(scale, endpoint, value):
        return {"status": "success", "prediction": {"scale": scale, "endpoint": endpoint, "raw_value": value}}
    result = {"results": [prediction("log10_IC50_uM", "IC50", -1), prediction("upstream_log_affinity", None, 4),
                          prediction("vina_kcal_mol", "docking_affinity", -5), prediction("gnina_cnn_affinity", "docking_affinity", 6),
                          prediction("cosine_similarity", "interaction_score", .3), {"status": "error", "error": {"code": "FAILED"}}]}
    report = harmonize(result, profile)
    rows = report["rows"]
    assert report["scale_groups"] == {"IC50": {"unit": "nM", "predictions": [0], "measurements": [6]}}
    assert rows[0]["normalized_nM"] == 100
    assert rows[6]["normalized_nM"] == 200 and rows[6]["relation"] == "<" and rows[6]["raw"] == source
    assert rows[6]["measurement_type"] == "bound"
    wrong_pair = harmonize({**result, "input_profile":{"pair_id":"other"}}, profile)
    assert wrong_pair["rows"][6]["reason"] == "pair_mismatch"
    assert rows[7]["reason"] == "pair_mismatch" and rows[8]["reason"] == "unsupported_endpoint_or_unit"
    assert rows[1]["reason"] == "unverified_endpoint" and rows[5]["kind"] == "failure"
    assert harmonize(result)["assay_lookup"] == {"public": "unknown", "local": "unknown"}
    evidence = harmonize(None, profile, "IC50")
    assert all(row["kind"] == "measurement" for row in evidence["rows"])
    assert evidence["scale_groups"]["IC50"]["predictions"] == []
    assert not harmonize(None, profile, "Kd")["rows"]


def test_public_review_and_legacy_run_read_without_inference(tmp_path, monkeypatch):
    from dti_tool import runs
    monkeypatch.setenv("DTI_RUNS_DIR", str(tmp_path))
    run = runs.create_run({}, source="cli")
    result = {"status": "success", "prediction": {"endpoint": "IC50", "scale": "log10_IC50_uM", "raw_value": 999}}
    runs.finish_run(run["run_id"], result)
    folder = runs.run_dir(run["run_id"])
    report = runs.get_run(run["run_id"])["result"]["harmonized"]
    assert not report["profile_snapshot"] and report["rows"][0]["reason"] == "conversion_out_of_range"
    assay = {"kind":"quantitative","target_context":"organism_requires_review","value":20,"unit":"nM",
             "relation":"=","endpoint":"IC50","source_url":"example","construct":"not_verified"}
    runs.write_json(folder / "input-profile.json", {"pair_id": "pair", "public_evidence": {"assays": {"records": [assay]}}})
    report = runs.get_run(run["run_id"])["result"]["harmonized"]
    assert report["rows"][1]["reason"] == "assay_requires_review" and not report["scale_groups"]
    assert "harmonized" not in runs.read_json(folder / "result.json")
