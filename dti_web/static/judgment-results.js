"use strict";

function decisionUse(id, decision) {
  const labels = [];
  if (decision.interaction?.evidence_ids.includes(id)) labels.push(decision.interaction.assessments ? "종합 결론 인용" : "결합 근거");
  if (decision.supporting_evidence_ids.includes(id)) labels.push("Kd 지지");
  if (decision.contradicting_evidence_ids.includes(id)) labels.push("Kd 상충");
  return labels.join(" · ");
}

function moduleResultSection(run) {
  const view = run.judgment, decision = run.final_decision.decision;
  const section = element("section", undefined, "result-ledger module-ledger");
  section.append(element("h3", "파이프라인 모듈 결과"));
  const steps = view.steps || [], routes = recordedRoutes(run);
  const failed = [];
  const reasons = {not_selected:"선택하지 않음", no_registered_pocket:"포켓 미등록", input_unsupported:"입력 조건 미충족",
    budget_exceeded:"시간 예산 초과", runtime_unavailable:"실행 환경 미준비", invalid_output:"출력 검증 실패",
    pocket_structure_required:"수용체 구조 필요", pocket_site_required:"포켓 위치 필요",
    pocket_lookup_failed:"포켓 조회 실패", pocket_preparation_failed:"포켓 준비 실패", execution_failed:"실행 오류"};
  const list = element("ul", undefined, "module-outputs");
  let observed = 0, cited = 0;
  for (const step of steps) {
    const method = modelMethods[step.tool], name = method?.name || step.tool;
    if (step.status !== "success") {
      failed.push([name, step.status === "failed" ? "실패" : "미실행", reasons[step.reason]].filter(Boolean).join(" · "));
      continue;
    }
    const item = element("li"), header = element("div", undefined, "module-name");
    const purposes = step.purposes?.length ? step.purposes : routes.filter(r => r.selected_models?.includes(step.tool)).map(r => r.purpose);
    const names = purposes.map(p => DtaMethodMap.purposes[p]?.name).filter(Boolean);
    header.append(element("strong", name), element("small", names.join(" · ") || method?.category || ""));
    item.append(header);
    for (const id of step.observations) {
      const obs = view.evidence[id];
      if (!obs) continue;
      const line = element("div", undefined, "module-reading");
      line.append(element("span", moduleReading(obs)));
      const use = decisionUse(id, decision);
      observed++;
      if (use) cited++;
      line.dataset.cited = String(Boolean(use));
      if (use) line.append(element("small", use, "citation-tag"));
      item.append(line);
    }
    if (step.pose_count) {
      const ref = step.pocket_source;
      const origin = element("small", "후보 자세 " + step.pose_count + "개", "module-origin");
      if (step.pose_source_engine) origin.append(" · " + (modelMethods[step.pose_source_engine]?.name || step.pose_source_engine) + " 자세 재채점");
      if (ref) {
        origin.append(" · ", profileLink("PDB " + ref.pdb_id + " / " + ref.chain, "https://www.rcsb.org/structure/" + encodeURIComponent(ref.pdb_id)),
          " · " + ref.reference_ligand + (ref.structure_id ? "의 실험 위치에서 재도킹" : " 위치로 포켓 설정"));
      }
      item.append(origin);
    }
    list.append(item);
  }
  section.append(element("p", "완료한 모듈 " + list.childElementCount + "개", "ledger-count"));
  if (observed) {
    const legend = element("div", undefined, "module-key");
    legend.append(element("span", "판정 인용 " + cited + "개", "key-cited"),
      element("span", (decision.interaction?.assessments ? "지표별 검토 " : "전달만 한 값 ") + (observed - cited) + "개"));
    section.append(legend);
  }
  section.append(list);
  if (failed.length) {
    const statuses = element("ul", undefined, "module-statuses");
    for (const message of failed) statuses.append(element("li", message));
    section.append(statuses);
  }
  return section;
}

function moduleReading(row) {
  const n = Number(row.value.toPrecision(5));
  const converted = Number.isFinite(row.normalized_nM) && row.normalized_nM > 0
    ? (row.metric === "pKd" ? "예측 Kd ≈ " : "예측 IC₅₀ ≈ ") + micromolarLabel(row.normalized_nM)
    : predictedConcentration({scale:row.metric, raw_value:row.value});
  if (row.metric === "pKd") return [n + " pKd", converted].filter(Boolean).join(" · ");
  if (row.metric === "log10_IC50_uM") return [converted, n + " log₁₀(IC₅₀/µM)"].filter(Boolean).join(" · ");
  if (row.metric === "cosine_similarity") return "코사인 유사도 " + n + " (무단위)";
  if (row.metric === "upstream_log_affinity") return "로그 친화도 점수 " + n + " (단위 미확인)";
  if (row.metric === "binding_probability") return "모델의 결합 확률 " + n + " / 1" + (row.calibration !== "calibrated" ? " (보정 미확인)" : "");
  if (row.metric === "structure_iptm") return "복합체 신뢰도(ipTM) " + n + " / 1";
  const rank = row.pose_rank ? "자세 " + row.pose_rank + " · " : "";
  return rank + judgmentCitation(row).split(" · ").slice(1).join(" · ");
}

function judgmentAssayGroups(view, harmonized, decision) {
  if (view.evidence_policy === "blind") return [];
  const groups = new Map(), seen = new Set(), unlinked = new Map();
  function measurementKey(source, row, endpoint) {
    return JSON.stringify([source, endpoint, row.relation, row.value, row.unit?.trim()]);
  }
  function add(raw, source, measurement, reason) {
    const aid = raw.aid || source?.match(/pubchem\.ncbi\.nlm\.nih\.gov\/.*\/aid\/(\d+)/i)?.[1];
    const key = aid ? "aid-" + aid : raw.reference_id ? JSON.stringify([source, raw.reference_id]) : Symbol();
    if (!groups.has(key)) groups.set(key, {aid, title:raw.assay || raw.reference_id, source, pmid:raw.pmid, readings:[]});
    const reading = {raw, measurement, reason};
    groups.get(key).readings.push(reading);
    return reading;
  }
  for (const [index, row] of (harmonized?.rows || []).entries()) {
    if (row.kind !== "measurement") continue;
    const m = view.evidence[view.measurement_rows?.[index]];
    if (m) seen.add(m.id);
    const reading = add(row.raw || {}, row.source, m, row.reason);
    if (!m && !row.reason && row.raw) {
      const key = measurementKey(row.source, row.raw, row.endpoint);
      if (!unlinked.has(key)) unlinked.set(key, []);
      unlinked.get(key).push(reading);
    }
  }
  for (const m of Object.values(view.evidence)) {
    if (!m.endpoint || seen.has(m.id)) continue;
    const matches = unlinked.get(measurementKey(m.source, m, m.endpoint));
    if (matches?.length === 1 && !matches[0].measurement) matches[0].measurement = m;
    else add({}, m.source, m, null);
  }
  const result = [...groups.values()];
  for (const group of result) {
    group.quantitative = group.readings.some(r => r.measurement || r.raw.kind === "quantitative" || Number.isFinite(r.raw.value));
    group.cited = group.readings.some(r => r.measurement && decisionUse(r.measurement.id, decision));
    group.admitted = group.readings.some(r => r.measurement);
  }
  return result.sort((a,b) => Number(b.quantitative) - Number(a.quantitative) ||
    Number(b.cited) - Number(a.cited) || Number(b.admitted) - Number(a.admitted));
}

const assayEndpoints = {
  Kd:["표적에 얼마나 단단히 붙는가?", "Kd는 평형에서의 결합 세기를 나타냅니다. 같은 조건에서는 값이 작을수록 더 단단히 결합합니다."],
  Ki:["표적의 기능을 얼마나 강하게 억제하는가?", "Ki는 억제의 세기를 나타내는 상수입니다. 같은 기전과 조건에서는 작은 값이 더 강한 억제를 뜻합니다."],
  IC50:["활성을 절반으로 줄이는 농도는?", "IC₅₀는 이 실험에서 활성을 절반으로 낮추는 데 필요한 농도입니다."],
  EC50:["최대 반응의 절반을 내는 농도는?", "EC₅₀는 이 실험에서 최대 효과의 절반에 도달하는 농도입니다."]
};

function assayExplanation(group) {
  const title = group.title || "";
  const endpoints = [...new Set(group.readings.map(r => r.measurement?.endpoint || r.raw.endpoint).filter(Boolean))];
  const meanings = endpoints.map(e => assayEndpoints[e]).filter(Array.isArray);
  let heading = endpoints.length === 1 && meanings.length ? meanings[0][0] : "실험에서 관찰한 반응";
  let method = "", diagram = null;
  if (/displacement/i.test(title) && /fluorescen/i.test(title)) {
    heading = "시험 물질이 기준 물질을 밀어내는가?";
    const probe = /dansylamide/i.test(title) ? "형광 물질인 단실아마이드" : "기준 물질";
    method = "표적에 붙은 " + probe + " 대신 시험 물질이 결합할 때 나타나는 형광 변화를 읽었습니다.";
    diagram = {kind:"displacement", from:"기준 물질 결합", action:"자리 경쟁", to:"시험 물질 결합"};
  } else if (/(CO2|carbon dioxide) hydration/i.test(title)) {
    const inhibition = /inhibit/i.test(title);
    heading = inhibition ? "효소의 CO₂ 반응을 얼마나 늦추는가?" : "효소가 CO₂ 반응을 얼마나 빠르게 하는가?";
    method = "효소가 CO₂와 물의 반응을 촉진하는 속도를 " +
      (inhibition ? "측정해 시험 물질이 효소 활성을 얼마나 낮추는지 살폈습니다." : "측정했습니다.");
    diagram = {kind:"hydration", from:"CO₂ + H₂O", action:"효소 반응", to:"HCO₃⁻ + H⁺"};
  }
  return {heading, diagram, description:[method, ...meanings.map(m => m[1])].filter(Boolean).join(" ")};
}

function assayProvenance(group, assessed) {
  const trail = element("ol", undefined, "assay-trail");
  trail.setAttribute("aria-label", "실험값 출처와 판정 사용 경로");
  function node(label, records, state) {
    const li = element("li");
    li.append(element("small", label), ...records);
    if (state) li.dataset.state = state;
    trail.append(li);
  }
  const pmids = [...new Set([group.pmid, ...group.readings.map(r => r.raw.pmid)].filter(v => /^\d+$/.test(v)).map(String))];
  if (pmids.length) node("연구 논문", pmids.map(id => profileLink("PMID " + id, "https://pubmed.ncbi.nlm.nih.gov/" + id + "/")));
  if (group.aid) node("PubChem 실험", [profileLink("AID " + group.aid, "https://pubchem.ncbi.nlm.nih.gov/bioassay/" + encodeURIComponent(group.aid))]);
  if (/^https?:\/\//i.test(group.source)) {
    const isTable = /\/CSV(?:\?|$)/i.test(group.source);
    node("연결 자료", [profileLink(isTable ? "데이터 표 ↗" : "원자료 ↗", group.source)]);
  } else if (group.source) node("자료 출처", [element("span", group.source)]);
  if (!trail.childElementCount) node("자료 출처", [element("span", "식별자 미기록")]);
  const state = group.cited ? "cited" : group.admitted ? "sent" : "excluded";
  node("최종 판정", [element("strong", {cited:"근거로 인용", sent:assessed ? "지표별 검토" : "측정값 전달", excluded:"전달 제외"}[state])], state);
  return trail;
}

function assayExperiment(group, number, decision, open) {
  const item = element("li", undefined, "assay-experiment");
  const explanation = assayExplanation(group);
  const main = element("div"), heading = element("div", undefined, "experiment-heading");
  heading.append(element("span", "실험 " + number, "experiment-number"),
    element("strong", explanation.heading));
  main.append(heading);
  if (explanation.diagram) {
    const {kind, from, action, to} = explanation.diagram;
    const figure = element("div", undefined, "assay-principle");
    figure.dataset.kind = kind;
    figure.append(element("span", from), element("small", action), element("span", to));
    main.append(figure);
  }
  if (explanation.description) main.append(element("p", explanation.description, "experiment-method"));
  for (const {raw, measurement, reason} of group.readings) {
    const line = element("div", undefined, "experiment-reading");
    const measured = measurement || raw, endpoint = endpointLabels[measured.endpoint] || measured.endpoint || "";
    const value = measured.value != null ? [relationSigns[measured.relation] || measured.relation, measured.value, measured.unit].filter(v => v != null).join(" ")
      : raw.summary_value_um != null ? raw.summary_value_um + " µM (요약값)" : raw.outcome || "측정값 미기재";
    line.append(element("strong", [endpoint, value].filter(Boolean).join(" ")));
    const excluded = {assay_requires_review:"대상·조건 확인 필요", pair_mismatch:"입력 쌍 불일치",
      unsupported_endpoint_or_unit:"지표·단위 확인 필요", invalid_value_or_qualifier:"값·부등호 확인 필요"};
    const use = measurement ? decisionUse(measurement.id, decision) : "";
    const review = {accession_only:"실험 생물종 미확인", variant_mentioned:"변이 단백질 확인 필요",
      organism_requires_review:"실험 생물종 확인 필요"};
    const why = (reason === "assay_requires_review" && (raw.validity_comment || review[raw.target_context])) || excluded[reason];
    const note = measurement ? use || (decision.interaction?.assessments ? "지표별 검토" : "판정에 전달") : ["판정 제외", why].filter(Boolean).join(" · ");
    line.append(element("small", note, use ? "citation-tag" : undefined));
    main.append(line);
  }
  const sources = element("div", undefined, "experiment-source-detail");
  sources.id = "assay-source-" + number;
  const toggle = profileButton("출처 경로", () => setOpen(sources.hidden));
  toggle.className = "assay-source-toggle";
  toggle.setAttribute("aria-controls", sources.id);
  toggle.setAttribute("aria-label", "실험 " + number + " 출처 경로");
  function setOpen(on) {
    sources.hidden = !on;
    toggle.setAttribute("aria-expanded", String(on));
  }
  sources.append(assayProvenance(group, Boolean(decision.interaction?.assessments)));
  if (group.title) {
    const original = element("p", undefined, "experiment-title");
    original.append(element("small", "기록 원문"), " ", group.title);
    sources.append(original);
  }
  setOpen(open);
  heading.append(toggle);
  main.append(sources);
  item.append(main);
  return item;
}

function assayResultSection(run, groups) {
  const view = run.judgment, decision = run.final_decision.decision;
  const section = element("section", undefined, "result-ledger assay-ledger");
  section.append(element("h3", "조회한 실험 기록"));
  if (view.evidence_policy === "blind") {
    section.append(element("p", "블라인드 판정에서는 실험값을 조회하지 않습니다."));
    return section;
  }
  const lookup = view.assay_lookup || {};
  const counts = element("dl", undefined, "assay-counts");
  const measurements = Object.values(view.evidence).filter(r => r.endpoint);
  for (const [label, n, unit] of [["PubChem 일치", lookup.matched_assays, "건"], ["상세 조회", lookup.reviewed_assays, "건"],
    ["전달한 측정값", measurements.length, "개"], ["인용한 측정값", measurements.filter(m => decisionUse(m.id, decision)).length, "개"]]) {
    if (!Number.isInteger(n)) continue;
    const cell = element("div"), value = element("dd", n);
    value.append(element("small", unit));
    cell.append(element("dt", label), value);
    counts.append(cell);
  }
  section.append(counts);
  if (!groups.length) {
    section.append(element("p", lookupNote(lookup, "입력 쌍과 일치하는 실험 기록이 없습니다.") || "저장된 측정값이 없습니다."));
    return section;
  }
  const detailed = groups.filter(g => g.quantitative), summaries = groups.filter(g => !g.quantitative);
  let selected = detailed.length ? detailed : summaries, start = 0;
  const size = 4, list = element("ol", undefined, "experiment-list");
  const filters = element("div", undefined, "assay-scopes");
  const pager = element("div", undefined, "experiment-pager");
  const count = element("span");
  count.setAttribute("aria-live", "polite");
  const previous = profileButton("이전", () => { start -= size; draw(); });
  const next = profileButton("다음", () => { start += size; draw(); });
  const choices = [];
  for (const [label, rows] of [["정량 실험", detailed], ["요약·활성 기록", summaries]]) {
    if (!rows.length) continue;
    const button = profileButton(label + " " + rows.length, () => { selected = rows; start = 0; draw(); });
    choices.push([button, rows]); filters.append(button);
  }
  function draw() {
    for (const [button, rows] of choices) button.setAttribute("aria-pressed", String(rows === selected));
    list.start = (selected === summaries ? detailed.length : 0) + start + 1;
    list.replaceChildren(...selected.slice(start, start + size).map((g,i) => assayExperiment(g, list.start + i, decision, i === 0)));
    count.textContent = (start + 1) + "–" + Math.min(start + size, selected.length) + " / " + selected.length;
    pager.hidden = selected.length <= size;
    previous.disabled = !start; next.disabled = start + size >= selected.length;
  }
  pager.append(count, previous, next); section.append(filters, list, pager); draw();
  return section;
}
