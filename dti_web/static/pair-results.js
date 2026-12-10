"use strict";

function scoreMeaning({scale, endpoint}) {
  switch (scale) {
    case "pKd":
      return {unit:"pKd", name:"예측 해리상수의 음의 상용로그", endpoint:"Kd · 평형 해리상수",
        text:"몰 농도로 나타낸 Kd에 −log₁₀을 적용한 예측값입니다. pKd가 1 커지면 예측 Kd는 10분의 1이 됩니다."};
    case "rfscore_pK":
      return {unit:"pK (RF-Score)", name:"도킹 자세의 예측 친화도", endpoint:"PDBbind 친화도 점수",
        text:"같은 수용체에서 점수가 높은 자세를 먼저 표시합니다. 학습 자료에 여러 실험 지표가 포함되어 있어 이 점수를 개별 Kd나 IC₅₀로 환산할 수 없습니다."};
    case "vina_kcal_mol":
      return {unit:"kcal/mol", name:"도킹 에너지", endpoint:"Vina 도킹 점수",
        text:"같은 수용체와 설정에서 Vina는 도킹 에너지가 낮은 자세를 우선합니다."};
    case "gnina_cnn_affinity":
      return {unit:"pK (CNNaffinity)", name:"자세별 예측 친화도", endpoint:"GNINA 자세별 예측 친화도",
        text:"GNINA가 선택한 도킹 자세에 대해 예측한 pK 점수입니다. 값이 클수록 높은 친화도를 예측합니다."};
    case "cosine_similarity":
      return {unit:"코사인 유사도 (무단위)", name:"약물·단백질 벡터 간 유사도", endpoint:"약물–단백질 상호작용 점수",
        text:"두 벡터의 방향이 비슷할수록 값이 큽니다. 이 값으로 결합 확률이나 농도를 구할 수 없습니다."};
    case "upstream_log_affinity":
      return {unit:"로그 점수 (단위 미확인)", name:"로그 친화도 점수", endpoint:"학습한 실험 지표 미확인",
        text:"같은 모델에서는 값이 클수록 강한 결합을 예측합니다. 체크포인트가 학습한 실험 지표와 변환식을 확인할 수 없어 농도 환산은 보류합니다."};
    case "log10_IC50_uM":
      return {unit:"log₁₀(IC₅₀/µM)", name:"예측 IC₅₀의 상용로그", endpoint:"IC₅₀ · 50% 억제 농도",
        text:"IC₅₀는 활성을 50% 억제하는 농도입니다. 10을 원시 점수만큼 거듭제곱하면 모델이 예측한 IC₅₀를 µM로 읽을 수 있습니다."};
    case "binding_probability":
      return {unit:"결합 확률 (0–1)", name:"예측 결합 확률", endpoint:"결합 여부",
        text:"모델이 출력한 확률입니다. 이 프로젝트에서 확률 보정은 미평가 상태입니다."};
    default:
      return {unit:"단위 미확인", name:scale || "척도 미확인", endpoint:endpoint || "예측 대상 미확인",
        text:"원본 결과에서 점수 척도와 예측 대상을 확인하세요."};
  }
}

function predictedConcentration({scale, raw_value}) {
  if (!Number.isFinite(raw_value) || !["log10_IC50_uM","pKd"].includes(scale)) return "";
  const kd = scale === "pKd";
  const micromolar = 10 ** (kd ? 6 - raw_value : raw_value);
  if (!Number.isFinite(micromolar) || micromolar <= 0) return "";
  return (kd ? "예측 Kd ≈ " : "예측 IC₅₀ ≈ ") + Number(micromolar.toPrecision(3)) + " µM";
}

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
