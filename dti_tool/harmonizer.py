"""Deterministic, source-preserving interpretation of one run's outputs."""

import math


CONCENTRATIONS = {"M": 1e9, "mM": 1e6, "uM": 1e3, "nM": 1.0, "pM": 1e-3}
ENDPOINTS = {name.lower(): name for name in ("IC50", "Ki", "Kd", "EC50")}


def finite(value):
    return type(value) in (int, float) and math.isfinite(value)


def normalize_measurement(record, source, problem):
    endpoint = ENDPOINTS.get(str(record.get("endpoint")).lower())
    value, relation = record.get("value"), record.get("relation")
    unit = str(record.get("unit")).strip().replace("μ", "u").replace("µ", "u")
    row = {"kind": "measurement", "source": source, "raw": record, "endpoint": endpoint,
           "relation": relation, "normalized_nM": None}
    if not problem and (not endpoint or unit not in CONCENTRATIONS):
        problem = "unsupported_endpoint_or_unit"
    if not problem and (not finite(value) or value <= 0 or relation not in ("=", "<", ">", "<=", ">=", "~")):
        problem = "invalid_value_or_qualifier"
    if not problem:
        converted = value * CONCENTRATIONS[unit]
        if math.isfinite(converted):
            row["normalized_nM"] = converted
            row["measurement_type"] = {"=": "point", "~": "approximate"}.get(relation, "bound")
        else:
            problem = "conversion_out_of_range"
    row["reason"] = problem
    return row


def harmonize(result, profile=None, measurement_endpoint=None):
    """Use the profile saved with this result. A missing snapshot leaves evidence unknown."""
    profile = profile or {}
    rows, groups = [], {}
    outputs = result.get("results", [result]) if result is not None else []
    for item in outputs:
        source = item.get("requested_model") or (item.get("model") or {}).get("model")
        pred = item.get("prediction") or {}
        if item.get("status") != "success":
            rows.append({"kind": "failure", "source": source, "raw": item.get("error"),
                         "reason": "prediction_failed"})
            continue
        row = {"kind": "prediction", "source": source, "raw": pred, "endpoint": pred.get("endpoint"),
               "calibration": (item.get("uncertainty") or {}).get("status", "unknown"),
               "normalized_nM": None, "reason": "distinct_model_scale"}
        if pred.get("scale") == "upstream_log_affinity":
            row["reason"] = "unverified_endpoint"
        log_ic50 = pred.get("endpoint") == "IC50" and pred.get("scale") == "log10_IC50_uM"
        pkd = pred.get("endpoint") == "Kd" and pred.get("scale") == "pKd"
        if log_ic50 or pkd:
            value = pred.get("raw_value")
            try:
                nm = 10.0 ** (value + 3 if log_ic50 else 9 - value) if finite(value) else None
            except OverflowError:
                nm = None
            if finite(nm) and nm > 0:
                row.update(normalized_nM=nm, reason=None)
            else:
                row["reason"] = "conversion_out_of_range"
        rows.append(row)
        if finite(pred.get("binding_probability")):
            rows.append({"kind": "prediction", "source": source, "endpoint": "binder",
                         "raw": {"raw_value": pred["binding_probability"], "scale": "binding_probability"},
                         "calibration": pred.get("binding_probability_calibration", "unknown"),
                         "reason": "distinct_model_scale"})

    public = profile.get("public_evidence", {}).get("assays", {})
    local = profile.get("enrichment", {}).get("experimental_assays_exact_pair", {})
    saved_id = (result or {}).get("input_profile", {}).get("pair_id")
    pair_id = saved_id or profile.get("pair_id")
    matched = bool(pair_id and profile.get("pair_id") == pair_id)
    for record in public.get("records", []):
        if measurement_endpoint and str(record.get("endpoint")).lower() != measurement_endpoint.lower():
            continue
        problem = None
        if record.get("kind") != "quantitative":
            problem = "no_quantitative_measurement"
        elif not matched or public.get("pair_id", pair_id) != pair_id:
            problem = "pair_mismatch"
        elif record.get("target_context") != "species_supported" or record.get("validity_comment"):
            problem = "assay_requires_review"
        rows.append(normalize_measurement(record, record.get("source_url") or public.get("source_url"), problem))
    for record in local.get("records", []):
        if measurement_endpoint and str(record.get("endpoint")).lower() != measurement_endpoint.lower():
            continue
        problem = None if matched and record.get("pair_id") == pair_id else "pair_mismatch"
        rows.append(normalize_measurement(record, record.get("source") or local.get("source"), problem))
    for index, row in enumerate(rows):
        if row.get("normalized_nM") is not None:
            group = groups.setdefault(row["endpoint"], {"unit": "nM", "predictions": [], "measurements": []})
            group[row["kind"] + "s"].append(index)
    return {"schema_version": "1.0", "pair_id": pair_id, "rows": rows, "scale_groups": groups,
            "assay_lookup": {"public": public.get("status", "unknown"), "local": local.get("status", "unknown")},
            "profile_snapshot": bool(profile), "comparison_scope": "same_endpoint_and_unit_only"}
