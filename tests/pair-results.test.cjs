const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../dti_web/static/pair-results.js"), "utf8");
const {summarizeModelRun, latestResultsForPair, scoreMeaning, predictedConcentration} = vm.runInNewContext(
  source + "\n({summarizeModelRun, latestResultsForPair, scoreMeaning, predictedConcentration})");
const request = {smiles:"CCO", protein_sequence:"ACDEF"};
const score = (model, raw_value) => ({requested_model:model, status:"success", prediction:{raw_value}});

test("only endpoint-specific logarithmic affinity scores are converted to micromolar", () => {
  const units = {vina_kcal_mol:"kcal/mol", gnina_cnn_affinity:"pK (CNNaffinity)", cosine_similarity:"코사인 유사도 (무단위)",
    upstream_log_affinity:"로그 점수 (단위 미확인)", log10_IC50_uM:"log₁₀(IC₅₀/µM)", binding_probability:"결합 확률 (0–1)"};
  for (const [scale, unit] of Object.entries(units)) {
    const prediction = {scale, raw_value:1.885084867477417};
    assert.equal(scoreMeaning(prediction).unit, unit);
    assert.equal(predictedConcentration(prediction), scale === "log10_IC50_uM" ? "예측 IC₅₀ ≈ 76.8 µM" : "");
  }
  const unknown = {endpoint:"IC50", raw_value:1.8851};
  assert.equal(scoreMeaning(unknown).unit, "단위 미확인");
  assert.equal(predictedConcentration(unknown), "");
  assert.equal(predictedConcentration({scale:"log10_IC50_uM", raw_value:0}), "예측 IC₅₀ ≈ 1 µM");
  assert.equal(predictedConcentration({scale:"pKd", raw_value:4.9155}), "예측 Kd ≈ 12.1 µM");
  assert.equal(predictedConcentration({scale:"rfscore_pK", raw_value:6.14}), "");
  for (const raw_value of [null, NaN, 999, -999]) {
    assert.equal(predictedConcentration({scale:"log10_IC50_uM", raw_value}), "");
  }
});

test("a retry updates only its model and keeps each score's source run", () => {
  const original = summarizeModelRun({run_id:"original", request:{...request, smiles:"OCC"},
    result:{input_profile:{pair_id:"pair"}, results:[score("Vina", -6), score("Boltz2", 1)]}});
  const retry = summarizeModelRun({run_id:"retry", request:{...request, model:"Vina"},
    result:{status:"error", error:{code:"POCKET_NOT_READY"}, input_profile:{pair_id:"pair"}}});
  const legacy = summarizeModelRun({run_id:"legacy", request:{...request, protein_sequence:"ac def"},
    result:score("ConPLex", 0)});
  const other = summarizeModelRun({request, result:{...score("GNINA", 1), input_profile:{pair_id:"other"}}});
  const otherTarget = summarizeModelRun({request:{...request, protein_sequence:"KKKK"}, result:score("CNN", 1)});
  const noModels = summarizeModelRun({request, result:{results:[]}});
  const result = latestResultsForPair(retry, [retry, other, otherTarget, noModels, original, legacy]);
  assert.equal(result.runCount, 3);
  assert.deepEqual(Array.from(result.models, r => [r.model, r.run_id, r.raw_value]), [
    ["Vina", "retry", undefined], ["Boltz2", "original", 1], ["ConPLex", "legacy", 0]]);
  assert.equal(result.models[0].status, "error");
  assert.equal(result.models[0].error_code, "POCKET_NOT_READY");
  assert.equal(original.rows[0].raw_value, -6);
});
