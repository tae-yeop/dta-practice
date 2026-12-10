"use strict";

function summarizeModelRun(run) {
  const result = run.result || {}, request = run.request || {};
  const smiles = typeof request.smiles === "string" && request.smiles.trim();
  const sequence = typeof request.protein_sequence === "string" && request.protein_sequence.replace(/\s+/g, "").toUpperCase();
  const inputKey = smiles && sequence ? JSON.stringify([smiles, sequence]) : null;
  const rows = [];
  const singleModel = request.model || (request.models?.length === 1 && request.models[0]);
  for (const item of result.results || [result]) {
    const model = item.requested_model || item.model?.model || (!result.results && singleModel);
    if (typeof model !== "string" || !model) continue;
    rows.push({model, status:item.status, raw_value:item.prediction?.raw_value, scale:item.prediction?.scale,
      endpoint:item.prediction?.endpoint, error_code:item.error?.code, run_id:run.run_id, created_at:run.created_at});
  }
  return {inputKey, pairId:result.input_profile?.pair_id, rows};
}

function latestResultsForPair(anchor, newestFirst) {
  const models = new Map();
  let runCount = 0;
  for (const summary of newestFirst) {
    const samePair = anchor.pairId && summary.pairId ? anchor.pairId === summary.pairId
      : anchor.inputKey && anchor.inputKey === summary.inputKey;
    if (!samePair || !summary.rows.length) continue;
    runCount++;
    for (const row of summary.rows) {
      if (!models.has(row.model)) models.set(row.model, row);
    }
  }
  return {runCount, models:[...models.values()]};
}
