const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../dti_web/static/pair-results.js"), "utf8");
const {summarizeModelRun, latestResultsForPair} = vm.runInNewContext(source + "\n({summarizeModelRun, latestResultsForPair})");
const request = {smiles:"CCO", protein_sequence:"ACDEF"};
const score = (model, raw_value) => ({requested_model:model, status:"success", prediction:{raw_value}});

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
