const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const {test} = require("node:test");
const vm = require("node:vm");

const source = readFileSync(path.join(__dirname, "../dti_web/static/judgment-view.js"), "utf8");
const kdPoints = vm.runInNewContext(source + "\nkdPlotData");
const chartScope = vm.runInNewContext(source + "\nkdChartScope");
const docking = vm.runInNewContext(source + "\ndockingEvidence");
const resultsSource = readFileSync(path.join(__dirname, "../dti_web/static/judgment-results.js"), "utf8");
const {judgmentAssayGroups, assayExplanation, moduleReading} = vm.runInNewContext(source + "\n" + resultsSource +
  "\n;({judgmentAssayGroups, assayExplanation, moduleReading})", {predictedConcentration:() => ""});
const {verdictFacts, verdictScope} = vm.runInNewContext(source + "\n" + resultsSource +
  "\n;({verdictFacts, verdictScope})", {modelMethods:{}, predictedConcentration:() => ""});

test("the signal follows the interaction verdict even when the Kd cutoff points the other way", () => {
  const signal = vm.runInNewContext(source + "\ndecisionSignal");
  const expected = {OBSERVED:"green", SUPPORTED:"amber", CONFLICTING:"amber", INSUFFICIENT:"amber", EVIDENCE_AGAINST:"red"};
  const labels = new Set();
  for (const [status, light] of Object.entries(expected)) {
    const result = signal({interaction:{status}, final_prediction:"NON_BINDING"});
    assert.equal(result.light, light);
    labels.add(result.label);
  }
  assert.equal(labels.size, Object.keys(expected).length);
  for (const [final_prediction, light] of Object.entries({BINDING:"green", NON_BINDING:"red", ABSTAIN:"amber"})) {
    const result = signal({final_prediction}, {task:{operator:"<=", threshold:1000}});
    assert.equal(result.light, light);
    assert.match(result.label, /^Kd ≤ 1 µM/);
  }
});

test("the verdict highlights cited values with their bounds and counts distinct reviewed models", () => {
  const assay = {id:"m1", endpoint:"Ki", value:8, unit:"nM", relation:"<=", construct_status:"not_verified",
    source:"https://pubchem.ncbi.nlm.nih.gov/rest/pug/assay/aid/123/CSV?cid=1"};
  const structure = {id:"x1", pdb_id:"1XYZ", chain:"B", ccd:"LIG", ligand_match:"catalog_compound", construct_status:"modified"};
  const prediction = {tool:"Boltz2", metric:"structure_iptm", value:0.9};
  const evidence = {m1:assay, x1:structure, e1:prediction, e2:{...prediction, metric:"binding_probability"}};
  const review = {assessments:{pose:{evidence_ids:["x1","e1"]}, interaction_score:{evidence_ids:["e2"]}}};
  const facts = verdictFacts(review, evidence, [assay, structure]);
  assert.equal(facts[0].value, "Ki ≤ 8 nM");
  assert.equal(facts[0].source, "https://pubchem.ncbi.nlm.nih.gov/bioassay/123");
  assert.equal(facts[1].value, "PDB 1XYZ");
  assert.equal(facts[2].value, "1종");
  assert.equal(facts[2].detail, "Boltz2");
  assert.match(verdictScope([assay, structure]), /변형 단백질.*입력 서열.*입체형/);
  const modelOnly = verdictFacts({}, evidence, [prediction]);
  assert.equal(modelOnly.length, 1);
  assert.equal(modelOnly[0].kind, "prediction");
  assert.equal(verdictScope([prediction]), "");
  assert.equal(verdictFacts({}, evidence, []).length, 0);
});

test("structural evidence follows the selected pose of successful docking engines", () => {
  const vina = {requested_model:"Vina", status:"success", quality:{pocket:{pdb_id:"5C8I"}},
    prediction:{selected_pose:2, poses:[{vina_energy:-7}, {vina_energy:-6.2}]}};
  const gnina = {requested_model:"GNINA", status:"success", prediction:{poses:[{CNNscore:0, CNNaffinity:5.1, minimizedAffinity:-6}]}};
  const rows = docking({results:[vina, gnina, {...vina, status:"error"}, {...vina, requested_model:"RFScore"},
    {...vina, prediction:{poses:[]}}]});
  assert.equal(rows.length, 2);
  assert.equal(rows[0].count, 2);
  assert.equal(rows[0].pocket.pdb_id, "5C8I");
  assert.equal(rows[0].metrics[0][1], -6.2);
  assert.equal(rows[1].metrics.length, 3);
  assert.equal(rows[1].metrics[0][1], 0);
  assert.equal(docking(vina)[0].rank, 2);
  assert.equal(docking(null).length, 0);
});

test("the cutoff plot admits Kd measurements and pKd predictions only, preserving bounds and provenance", () => {
  const points = kdPoints({
    e1:{tool:"CASTER_DTA", metric:"pKd", value:6},
    e2:{tool:"Boltz2", metric:"log10_IC50_uM", normalized_nM:20},
    e3:{tool:"Vina", metric:"vina_energy", value:-7},
    e4:{tool:"GNINA", metric:"CNNaffinity", value:6},
    m1:{endpoint:"Ki", relation:"=", normalized_nM:14},
    m2:{endpoint:"Kd", relation:">=", normalized_nM:1000, construct_status:"verified"},
    m3:{endpoint:"Kd", relation:">=", normalized_nM:1000, construct_status:"verified"},
    m4:{endpoint:"Kd", relation:"=", normalized_nM:1000, construct_status:"unknown"},
    m5:{endpoint:"Kd", relation:">=", normalized_nM:1000, construct_status:"unknown"},
  });
  assert.equal(points.length, 4);
  assert.equal(points[0].rows.length, 2);
  assert.equal(points[0].relation, ">=");
  assert.equal(points[1].relation, "=");
  assert.equal(points[2].rows[0].construct_status, "unknown");
  assert.equal(points[3].tool, "CASTER_DTA");
  assert.equal(points[3].nm, 1000);
});

test("unusable Kd values and empty packets do not produce chart markers", () => {
  assert.equal(kdPoints({}).length, 0);
  assert.equal(kdPoints({a:{endpoint:"Kd", normalized_nM:-1}, b:{tool:"CASTER_DTA", metric:"pKd", value:-1000},
    c:{tool:"CASTER_DTA", metric:"pKd", value:null}}).length, 0);
});

test("chart scope counts individual readings at a shared point and excludes structures from output totals", () => {
  const kd = {endpoint:"Kd", value:0.5, normalized_nM:500, unit:"µM", relation:"<"};
  const evidence = {m1:{...kd, id:"m1"}, m2:{...kd, id:"m2"}, m3:{id:"m3", endpoint:"Ki"},
    e1:{id:"e1", tool:"CASTER_DTA", metric:"pKd", value:6.3}, e2:{id:"e2", tool:"Vina", metric:"vina_energy"},
    x1:{id:"x1", pdb_id:"5C8I"}};
  const points = kdPoints(evidence), scope = chartScope(evidence, points);
  assert.equal(points.length, 2);
  assert.deepEqual(Array.from(points[0].rows, row => row.id), ["m1", "m2"]);
  assert.match(scope.caption, /실험값 3개 중 2개 · 모델 출력 2개 중 1개/);
  assert.deepEqual(Array.from(scope.other, row => row.id), ["m3", "e2"]);
});

test("assay numbering follows cited studies and preserves distinct studies with equal readings", () => {
  const ki = {endpoint:"Ki", value:14, relation:"=", unit:"nM"};
  const kd = {endpoint:"Kd", value:50, relation:"<", unit:"nM"};
  const rawRow = (aid, reading, reason = null) => ({kind:"measurement", source:"study/" + aid, reason,
    endpoint:reading.endpoint, raw:{aid, ...reading}});
  const rows = [rawRow("1", ki), rawRow("2", ki), rawRow("3", {...kd,assay:"Displacement by fluorescence"}),
    rawRow("3", ki), rawRow("4", ki, "assay_requires_review"),
    rawRow("5", {kind:"summary_measurement", summary_value_um:"0.25"}, "no_quantitative_measurement")];
  const view = {evidence_policy:"with_assays", measurement_rows:{0:"m1", 2:"m3", 3:"m4"},
    evidence:{m1:{id:"m1", ...ki}, m2:{id:"m2", source:"study/2", ...ki}, m3:{id:"m3", ...kd}, m4:{id:"m4", ...ki}}};
  const decision = {supporting_evidence_ids:["m3"], contradicting_evidence_ids:[]};
  const groups = judgmentAssayGroups(view, {rows}, decision);
  assert.deepEqual(Array.from(groups, group => group.aid), ["3","1","2","4","5"]);
  assert.equal(groups[0].readings.length, 2);
  assert.equal(groups[0].readings[0].measurement.relation, "<");
  const competition = assayExplanation(groups[0]);
  assert.match(competition.heading, /밀어내는가/);
  assert.match(competition.description, /형광 변화/);
  assert.match(competition.description, /Kd/);
  assert.match(competition.description, /Ki/);
  assert.doesNotMatch(competition.description, /단실아마이드/);
  assert.equal(groups[2].readings[0].measurement.id, "m2");
  assert.equal(groups[3].readings[0].reason, "assay_requires_review");
  assert.equal(groups[4].quantitative, false);
  assert.equal(judgmentAssayGroups({...view, evidence_policy:"blind"}, {rows}, decision).length, 0);
});

test("assay explanations only describe mechanisms identified in the study", () => {
  const records = {readings:[{raw:{endpoint:"IC50"}}]};
  const hydration = assayExplanation({...records, title:"Inhibition by CO2 hydration assay"});
  assert.match(hydration.heading, /CO₂ 반응/);
  assert.match(hydration.description, /절반/);
  assert.equal(hydration.diagram.to, "HCO₃⁻ + H⁺");
  const unspecified = assayExplanation({...records, title:"Inhibition of enzyme activity"});
  assert.equal(unspecified.diagram, null);
  assert.doesNotMatch(unspecified.description, /CO₂|Kd|형광/);
  assert.equal(assayExplanation({readings:[{raw:{}}]}).description, "");
});

test("module output uses the frozen endpoint and keeps unverified log scores as scores", () => {
  assert.match(moduleReading({metric:"log10_IC50_uM", value:-1.64, normalized_nM:23}), /예측 IC₅₀ ≈ 0.023 µM/);
  assert.match(moduleReading({metric:"pKd", value:6.683, normalized_nM:207.508}), /예측 Kd ≈ 0.208 µM/);
  assert.equal(moduleReading({metric:"upstream_log_affinity", value:5.4}), "로그 친화도 점수 5.4 (단위 미확인)");
});
