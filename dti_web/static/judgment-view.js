"use strict";

const relationSigns = {"<=":"≤", ">=":"≥", "~":"≈", "=":"="};
const endpointLabels = {Ki:"Ki", Kd:"Kd", IC50:"IC₅₀", EC50:"EC₅₀"};
const verdictLabels = {BINDING:"기준 충족 예측", NON_BINDING:"기준 미달 예측", ABSTAIN:"판정 보류"};
const interactionSignals = {
  OBSERVED:{light:"green", label:"결합 확인 · 실험"},
  SUPPORTED:{light:"amber", label:"결합 가능성 · 간접 근거"},
  INSUFFICIENT:{light:"amber", label:"판정 보류 · 근거 부족"},
  CONFLICTING:{light:"amber", label:"판정 보류 · 근거 상충"},
  EVIDENCE_AGAINST:{light:"red", label:"결합 가능성 낮음"}
};
const cutoffLabels = {BINDING:"기준 충족", NON_BINDING:"기준 미달", ABSTAIN:"판정 보류"};

function kdCriterion(task) {
  return "Kd " + (relationSigns[task.operator] || task.operator) + " " + micromolarLabel(task.threshold);
}

function decisionSignal(decision, view) {
  if (decision.interaction) return interactionSignals[decision.interaction.status];
  const lights = {BINDING:"green", NON_BINDING:"red", ABSTAIN:"amber"};
  return {light:lights[decision.final_prediction], label:kdCriterion(view.task) + " · " + cutoffLabels[decision.final_prediction]};
}
const assessmentAxes = {experimental_complex:"실험 복합체", Kd:"결합 세기 · Kd", Ki:"억제 상수 · Ki",
  IC50:"반수 억제 농도 · IC₅₀", EC50:"반수 유효 농도 · EC₅₀", pose:"결합 자세·구조 신뢰도",
  interaction_score:"모델 상호작용 점수", ranking:"후보 비교 점수"};

function assessmentSection(reviews, evidence) {
  const section = element("section", undefined, "decision-card assessment-panel");
  section.append(element("h3", "지표별 판단"));
  const weights = {supports:"지지", against:"반대", mixed:"상충", context:"참고"};
  for (const [axis, label] of Object.entries(assessmentAxes)) {
    const review = reviews[axis];
    if (!review) continue;
    const row = element("div", undefined, "assessment-row");
    row.dataset.weight = review.weight;
    const header = element("div", undefined, "assessment-heading");
    const refs = review.evidence_ids.map(id => evidence[id]);
    const action = modalAction(label + " · 검토한 근거", () => {
      const list = element("ul");
      for (const ref of refs) {
        const item = element("li", judgmentCitation(ref));
        if (/^https?:\/\//i.test(ref.source)) item.append(" ", profileLink("출처 ↗", ref.source));
        list.append(item);
      }
      return [element("p", review.summary), list];
    }, "근거 " + refs.length + "건 ↗");
    header.append(element("span", weights[review.weight], "assessment-weight"), element("strong", label), action);
    row.append(header, element("p", review.summary));
    section.append(row);
  }
  if (!Object.keys(reviews).length) section.append(element("p", "검토할 측정값이나 모델 출력이 없습니다."));
  return section;
}

function kdPlotData(evidence) {
  const points = new Map();
  for (const row of Object.values(evidence)) {
    const prediction = Boolean(row.tool);
    if (prediction ? row.metric !== "pKd" : row.endpoint !== "Kd") continue;
    const nm = row.normalized_nM ?? (prediction && Number.isFinite(row.value) ? 10 ** (9 - row.value) : null);
    if (!Number.isFinite(nm) || nm <= 0) continue;
    const relation = prediction ? "~" : row.relation;
    const key = JSON.stringify([row.tool || "", relation, nm, row.construct_status]);
    if (!points.has(key)) points.set(key, {tool:row.tool, relation, nm, rows:[]});
    points.get(key).rows.push(row);
  }
  return [...points.values()].sort((a, b) => Number(Boolean(a.tool)) - Number(Boolean(b.tool)) || a.nm - b.nm);
}

function micromolarLabel(nm) {
  const um = nm / 1000;
  return um > 0 ? Number(um.toPrecision(3)) + " µM" : nm + " nM";
}

function kdChartScope(evidence, points) {
  const rows = Object.values(evidence).filter(r => r.tool || r.endpoint);
  const plotted = new Set(points.flatMap(p => p.rows));
  const measured = rows.filter(r => !r.tool);
  const predicted = rows.filter(r => r.tool);
  return {
    caption:"판정에 전달된 실험값 " + measured.length + "개 중 " + measured.filter(r => plotted.has(r)).length +
      "개 · 모델 출력 " + predicted.length + "개 중 " + predicted.filter(r => plotted.has(r)).length + "개 표시",
    other:rows.filter(r => !plotted.has(r))
  };
}

function kdPointDetails(point, assays, decision) {
  const nodes = [element("p", point.tool
    ? "모델이 출력한 pKd에서 Kd를 구했습니다. Kd(µM) = 10^(6 − pKd)입니다."
    : "이 실험은 결합 해리상수(Kd)를 측정했습니다. 그래프에서는 농도 단위를 µM로 맞췄습니다.")];
  if (point.rows.length > 1) nodes.push(element("p", "같은 위치의 기록 " + point.rows.length +
    "건을 묶었습니다. " + (point.tool ? "같은 모델이 같은 Kd를 예측했습니다."
      : "Kd의 값과 부등호, 실험 구성체 확인 상태가 같습니다.")));
  for (const row of point.rows) {
    const groupIndex = point.tool ? -1 : assays.findIndex(g => g.readings.some(r => r.measurement?.id === row.id));
    const group = assays[groupIndex];
    const record = element("section", undefined, "kd-record");
    record.append(element("h3", point.tool ? modelMethods[row.tool]?.name || row.tool
      : group ? "실험 " + (groupIndex + 1) + " · " + assayExplanation(group).heading : "실험 측정값"));
    record.append(element("strong", point.tool ? moduleReading(row)
      : [row.endpoint, relationSigns[row.relation] || row.relation, row.value, row.unit].join(" ")));
    if (group?.title) record.append(element("p", group.title));
    const use = decisionUse(row.id, decision) || "판정에 전달";
    const quality = point.tool ? (row.calibration === "not_calibrated" ? "예측값 미보정" : "")
      : row.construct_status === "verified" ? "실험 구성체 확인" : "실험 구성체 미확인";
    record.append(element("p", [use, quality].filter(Boolean).join(" · ")));
    if (group?.aid) record.append(profileLink("PubChem AID " + group.aid, "https://pubchem.ncbi.nlm.nih.gov/bioassay/" + encodeURIComponent(group.aid)), " ");
    if (group?.pmid && /^\d+$/.test(group.pmid)) record.append(profileLink("연구 논문", "https://pubmed.ncbi.nlm.nih.gov/" + group.pmid + "/"), " ");
    if (/^https?:\/\//i.test(row.source)) record.append(profileLink("측정 원자료 ↗", row.source));
    else if (row.source) record.append(element("small", row.source));
    nodes.push(record);
  }
  return nodes;
}

function otherKdReadings(rows) {
  const nodes = [element("p", "Kd 기준과 직접 비교할 수 있는 값만 그래프에 표시합니다. 다른 측정 지표와 모델 점수는 아래에 원래 척도로 표시합니다.")];
  for (const [title, items] of [["실험 측정값", rows.filter(r => !r.tool)], ["모델 출력", rows.filter(r => r.tool)]]) {
    if (!items.length) continue;
    nodes.push(element("h3", title + " " + items.length + "개"));
    const list = element("ul");
    for (const row of items) {
      const kd = row.metric === "pKd" || row.endpoint === "Kd";
      const text = kd ? (row.tool || row.endpoint) + " · 로그 눈금에 표시할 유효한 농도값 없음"
        : row.tool ? (modelMethods[row.tool]?.name || row.tool) + " · " + moduleReading(row) : judgmentCitation(row);
      list.append(element("li", text));
    }
    nodes.push(list);
  }
  return nodes;
}

function kdFigure(view, assays, decision) {
  const points = kdPlotData(view.evidence), scope = kdChartScope(view.evidence, points);
  const figure = element("figure", undefined, "kd-figure");
  const threshold = view.task.threshold;  // The frozen task specifies Kd in nM.
  const target = Math.log10(threshold);
  const logs = points.map(p => Math.log10(p.nm));
  const low = Math.floor(Math.min(target - 1, ...logs)), high = Math.ceil(Math.max(target + 1, ...logs));
  const left = 66, right = 245;
  const x = log => left + (right - left) * (log - low) / (high - low);
  const lanes = [...points];
  if (!points.some(p => !p.tool)) lanes.unshift({empty:"실험"});
  if (!points.some(p => p.tool)) lanes.push({empty:"예측"});
  const bottom = 28 + lanes.length * 31;
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 355 ${bottom + 24}`);
  svg.setAttribute("role", "group");
  svg.setAttribute("aria-label", "실험 Kd와 예측 Kd의 로그 농도 그래프. 기준 " + micromolarLabel(threshold));
  function draw(tag, attrs, content, parent = svg) {
    const node = document.createElementNS(svg.namespaceURI, tag);
    for (const [k,v] of Object.entries(attrs)) node.setAttribute(k, v);
    if (content !== undefined) node.textContent = content;
    parent.append(node);
    return node;
  }
  draw("rect", {x:left, y:24, width:x(target)-left, height:bottom-24, fill:"#e1ece5"});
  draw("line", {x1:x(target), x2:x(target), y1:19, y2:bottom, stroke:"#32604c", "stroke-dasharray":"3 3"});
  draw("text", {x:x(target), y:13, "text-anchor":"middle", class:"kd-threshold"}, "기준 " + micromolarLabel(threshold));
  lanes.forEach((p, i) => {
    const y = 41 + i * 31;
    const kind = (p.empty || (p.tool ? "예측" : "실험")) + " Kd";
    const lane = p.empty ? svg : draw("g", {class:"kd-point", role:"button", tabindex:"0", "aria-haspopup":"dialog"});
    if (!p.empty) draw("rect", {x:0,y:y-14,width:355,height:28,rx:3,class:"kd-hit"}, undefined, lane);
    draw("line", {x1:left, x2:right, y1:y, y2:y, stroke:"#c4d2ca"}, undefined, lane);
    draw("text", {x:3, y:y+4}, kind, lane);
    if (p.empty) {
      draw("text", {x:right+12, y:y+4, class:"kd-empty"}, p.empty === "실험" ? "측정값 없음" : "예측값 없음");
      return;
    }
    const cx = x(Math.log10(p.nm));
    const bound = p.relation.startsWith("<") ? -1 : p.relation.startsWith(">") ? 1 : 0;
    if (bound) {
      draw("path", {d:`M${cx},${y-5}l${6*bound},5l${-6*bound},5`, fill:"none", stroke:"#176b51", "stroke-width":2.5}, undefined, lane);
    } else if (p.tool) {
      draw("path", {d:`M${cx},${y-6}l6,6 -6,6 -6,-6Z`, fill:"#3f658c"}, undefined, lane);
    } else {
      draw("circle", {cx, cy:y, r:5, fill:"#176b51"}, undefined, lane);
    }
    const sign = p.relation === "=" ? "" : (relationSigns[p.relation] || p.relation) + " ";
    const value = sign + micromolarLabel(p.nm);
    if (p.rows.length > 1) draw("text", {x:3, y:y+13, class:"kd-multiplicity"}, "기록 " + p.rows.length + "건", lane);
    draw("text", {x:right+12, y:y+4, class:"kd-value"}, value, lane);
    const name = kind + " " + value + " · 기록 " + p.rows.length + "건";
    lane.setAttribute("aria-label", name + " 출처와 표시 이유 보기");
    draw("title", {}, name, lane);
    function openPoint() {
      lane.focus();
      openModal(kind + " " + value, kdPointDetails(p, assays, decision));
    }
    lane.addEventListener("click", openPoint);
    lane.addEventListener("keydown", event => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        if (!event.repeat) openPoint();
      }
    });
  });
  draw("line", {x1:left, x2:right, y1:bottom, y2:bottom, stroke:"#8ca195"});
  for (let log = low; log <= high; log += Math.ceil((high-low)/5)) {
    draw("text", {x:x(log), y:bottom+15, class:"kd-tick", "text-anchor":"middle"},
      Number((10 ** (log-3)).toPrecision(2)).toString());
  }
  const caption = element("figcaption", "실험 Kd와 pKd에서 환산한 예측 Kd · µM, 로그 눈금");
  caption.append(element("span", scope.caption));
  figure.append(caption, svg);
  const controls = element("div", undefined, "kd-controls");
  if (points.length) controls.append(element("small", "점을 선택하면 출처와 표시 이유를 볼 수 있습니다."));
  if (scope.other.length) controls.append(modalAction("Kd 그래프에 표시하지 않은 결과", () => otherKdReadings(scope.other),
    "그래프 밖의 결과 " + scope.other.length + "개 ↗"));
  figure.append(controls);
  return figure;
}

function citedRows(decision, evidence) {
  return [
    {title:"지지 근거", rows:decision.supporting_evidence_ids.map(id => evidence[id]).filter(Boolean)},
    {title:"상충 근거", rows:decision.contradicting_evidence_ids.map(id => evidence[id]).filter(Boolean)}
  ];
}

function dockingEvidence(result) {
  const entries = [];
  for (const item of result?.results || (result ? [result] : [])) {
    const engine = item.requested_model || item.model?.model;
    const poses = item.prediction?.poses;
    if (!["Vina", "GNINA"].includes(engine) || item.status !== "success" || !Array.isArray(poses) || !poses.length) continue;
    const rank = item.prediction.selected_pose ?? 1;
    const pose = Number.isInteger(rank) && rank > 0 ? poses[rank - 1] : null;
    if (!pose) continue;
    const metrics = engine === "Vina" ? [["도킹 점수", pose.vina_energy, "kcal/mol"]]
      : [["자세 점수", pose.CNNscore, ""], ["예측 친화도", pose.CNNaffinity, "pK"], ["도킹 점수", pose.minimizedAffinity, "kcal/mol"]];
    entries.push({engine, rank, count:poses.length, metrics:metrics.filter(([,value]) => Number.isFinite(value)),
      pocket:item.quality?.pocket || {}});
  }
  return entries;
}

function dockingSection(entries, pocketSources = {}, evidence = {}) {
  const section = element("section", undefined, "docking-evidence");
  section.append(element("h4", "구조적 근거 · 도킹에서 예측한 자세"));
  for (const {engine, rank, count, metrics, pocket} of entries) {
    const row = element("div");
    row.append(element("strong", (modelMethods[engine]?.name || engine) + " · 후보 자세 " + count + "개"));
    if (metrics.length) row.append(element("p", rank + "순위 자세 · " +
      metrics.map(([label, value, unit]) => [label, value, unit].filter(v => v !== "").join(" ")).join(" · ")));
    if (pocket.pdb_id) {
      const ref = element("p", pocket.site_method === "experimental_ligand_contacts" ? "포켓을 정한 실험 구조 · " : "수용체 구조 · ");
      ref.append(profileLink("PDB " + pocket.pdb_id, "https://www.rcsb.org/structure/" + encodeURIComponent(pocket.pdb_id)));
      if (pocket.chain) ref.append(" · 사슬 " + pocket.chain);
      if (pocket.reference_ligand) ref.append(" · 참조 리간드 " + pocket.reference_ligand);
      row.append(ref);
    }
    const complex = evidence[pocketSources[engine]?.structure_id];
    if (complex) row.append(element("p", "이 실험 구조의 리간드 " + complex.ccd + " 위치에서 다시 도킹했습니다."));
    section.append(row);
  }
  return section;
}

function verdictScope(cited) {
  const notes = [];
  const experiments = cited.filter(r => r.endpoint || r.pdb_id);
  if (experiments.some(r => r.construct_status === "modified")) notes.push("변형 단백질을 사용한 실험이 있습니다.");
  if (experiments.some(r => !["verified", "modified"].includes(r.construct_status)))
    notes.push("실험 단백질과 입력 서열이 정확히 일치하는지는 미확인입니다.");
  if (experiments.some(r => r.ligand_match === "catalog_compound"))
    notes.push("구조 속 화합물은 입체형을 확인해야 합니다.");
  return notes.join(" ");
}

function verdictFacts(interaction, evidence, cited) {
  const facts = [];
  const measurements = cited.filter(r => r.endpoint);
  if (measurements.length) {
    const r = measurements[0];
    const relation = r.relation === "=" ? "" : relationSigns[r.relation] || r.relation;
    const aid = r.source?.match(/^https?:\/\/pubchem\.ncbi\.nlm\.nih\.gov\/.*?aid\/(\d+)/i)?.[1];
    facts.push({kind:"measurement", label:"판정에 인용한 실험값",
      value:[endpointLabels[r.endpoint] || r.endpoint, relation, r.value, r.unit].filter(v => v !== "").join(" "),
      detail:aid ? "PubChem AID " + aid : "실험 기록",
      source:aid ? "https://pubchem.ncbi.nlm.nih.gov/bioassay/" + aid : r.source, more:measurements.length - 1});
  }
  const structures = cited.filter(r => r.pdb_id);
  if (structures.length) {
    const r = structures[0];
    facts.push({kind:"structure", label:"두 분자가 함께 있는 실험 구조", value:"PDB " + r.pdb_id,
      detail:"사슬 " + r.chain + " · 리간드 " + r.ccd, source:r.source, more:structures.length - 1});
  }
  const predictions = cited.filter(r => r.tool);
  if (predictions.length) {
    const r = predictions[0];
    facts.push({kind:"prediction", label:"판정에 인용한 모델 예측", value:moduleReading(r),
      detail:modelMethods[r.tool]?.name || r.tool, more:predictions.length - 1});
  } else {
    const models = new Set(Object.values(interaction.assessments || {}).flatMap(review => review.evidence_ids)
      .map(id => evidence[id]?.tool).filter(Boolean));
    if (models.size) facts.push({kind:"prediction", label:"함께 검토한 모델", value:models.size + "종",
      detail:[...models].map(id => modelMethods[id]?.name || id).join(" · ")});
  }
  return facts;
}

function verdictDetails(interaction, cited) {
  const nodes = [];
  for (const [title, summary] of [["종합 판정 이유", interaction.summary],
    ["실험에서 확인한 내용", interaction.experimental_summary], ["모델이 예측한 내용", interaction.model_summary]]) {
    if (summary) nodes.push(element("h3", title), element("p", summary));
  }
  if (cited.length) {
    nodes.push(element("h3", "결론에 인용한 근거"));
    const list = element("ul");
    for (const row of cited) {
      const item = element("li", row.id + " · " + judgmentCitation(row));
      if (/^https?:\/\//i.test(row.source)) item.append(" ", profileLink("원문 ↗", row.source));
      list.append(item);
    }
    nodes.push(list);
  }
  return nodes;
}

function evidenceSection(decision, view) {
  const evidence = view.evidence;
  const section = element("section", undefined, "decision-card");
  const interaction = decision.interaction;
  section.append(interaction ? element("h2", "결론의 근거") : element("h3", "화합물과 표적이 결합하는가?"));
  if (interaction) {
    const cited = interaction.evidence_ids.map(id => evidence[id]).filter(Boolean);
    if (interaction.assessments) section.classList.add("synthesis-verdict");
    section.dataset.status = interaction.status;
    const facts = verdictFacts(interaction, evidence, cited);
    if (facts.length) {
      const list = element("dl", undefined, "verdict-facts");
      for (const fact of facts) {
        const group = element("div");
        group.dataset.kind = fact.kind;
        const value = element("dd");
        value.append(element("strong", fact.value));
        const detail = element("small");
        if (/^https?:\/\//i.test(fact.source)) detail.append(profileLink(fact.detail + " ↗", fact.source));
        else detail.append(fact.detail);
        if (fact.more) detail.append(" 외 " + fact.more + "건");
        value.append(detail);
        group.append(element("dt", fact.label), value);
        list.append(group);
      }
      section.append(list);
    }
    const footer = element("div", undefined, "verdict-footer");
    const scope = verdictScope(cited);
    if (scope) footer.append(element("p", scope));
    footer.append(modalAction("종합 판정 근거", () => verdictDetails(interaction, cited), "전체 판정 근거 보기"));
    section.append(footer);
    return section;
  }
  const rows = Object.values(evidence), assays = rows.filter(r => r.endpoint);
  const endpoints = [...new Set(assays.map(r => endpointLabels[r.endpoint] || r.endpoint))].join("·");
  const finding = assays.length ? endpoints + " 실험 기록 " + assays.length + "건"
    : rows.length ? "모델 예측만 확보" : "판정에 쓸 관측값 없음";
  section.append(element("strong", "별도 판정 기록 없음", "evidence-headline"),
    element("p", "이전 형식으로 저장된 판정 · " + finding, "decision-subtitle"));
  if (assays.length && assays.every(row => row.construct_status !== "verified"))
    section.append(element("p", "실험에 사용된 단백질 구성체와 입력 서열의 일치 여부는 미확인입니다.", "decision-subtitle"));
  return section;
}

function appendCitations(section, groups) {
  if (!groups.some(g => g.rows.length)) section.append(element("p", "이 판정에서 인용한 측정값이나 예측값이 없습니다."));
  else section.append(modalAction("인용 근거 상세", () => {
    const nodes = [];
    for (const {title, rows} of groups) {
      if (!rows.length) continue;
      nodes.push(element("h3", title));
      for (const row of rows) {
        const entry = element("p", judgmentCitation(row));
        if (row.tool) {
          if (row.calibration === "not_calibrated") entry.append(" · 미보정");
        } else {
          entry.append(row.construct_status === "verified" ? " · 구성체 확인" : " · 구성체 미확인");
          if (/^https?:\/\//i.test(row.source)) entry.append(" ", profileLink("실험 원문 ↗", row.source));
        }
        nodes.push(entry);
      }
    }
    return nodes;
  }, groups.map(g => g.title + " " + g.rows.length + "건").join(" · ")));
}

function kdGuide() {
  const list = element("dl", undefined, "kd-guide");
  const items = [
    ["실험 Kd", "농도 단위를 맞추고 측정 부등호와 단백질 구성체를 함께 확인합니다."],
    ["CASTER-DTA · pKd", "예측 Kd(µM) = 10^(6 − pKd). 로그 변환을 되돌려도 모델의 예측 오차는 그대로입니다."],
    ["실험 Ki·IC₅₀ / Boltz-2의 예측 IC₅₀", "단순 가역 경쟁 억제에서는 기질 농도와 Km 등 실험 조건을 알면 IC₅₀로 Ki를 추정할 수 있습니다. 그 Ki를 같은 결합 상태의 Kd로 해석하려면 억제 기전과 평형 조건이 맞아야 합니다. Boltz-2의 출력에는 해당 실험 조건이 없습니다."],
    ["Vina·GNINA·RF-Score / ConPLex·CNN·MPNN", "도킹 에너지, 혼합 친화도 점수, 유사도와 학습 지표가 불명확한 점수에는 공통 환산식이 없습니다. 실험 Kd와 짝지은 점수로 보정 모델을 학습하고 별도 화합물·표적에서 오차를 검증해야 예측 Kd를 제시할 수 있습니다."],
    ["표준 결합 자유에너지 ΔG°", "온도 T와 표준 농도 C°가 주어진 절대 결합 자유에너지는 Kd = C° × exp(ΔG°/RT)로 환산합니다. 이 식에는 표준 상태의 결합 자유에너지가 필요합니다. Vina의 kcal/mol은 경험적 도킹 점수입니다."]
  ];
  for (const [term, desc] of items) list.append(element("dt", term), element("dd", desc));
  return [list, profileLink("Assay Guidance Manual ↗", "https://www.ncbi.nlm.nih.gov/sites/books/NBK91993/?report=reader"),
    element("span", " · "), profileLink("결합 자유에너지와 Kd ↗", "https://pmc.ncbi.nlm.nih.gov/articles/PMC2830437/")];
}

function judgmentSections(decision, view, assays) {
  const layout = element("div", undefined, "decision-panels");
  const section = element("section", undefined, "decision-card cutoff-card");
  section.dataset.verdict = decision.final_prediction;
  section.append(element("h3", kdCriterion(view.task) + " 기준을 충족하는가?"),
    element("strong", cutoffLabels[decision.final_prediction], "decision-verdict"));
  if (decision.final_prediction === "ABSTAIN" && decision.tentative_prediction)
    section.append(element("span", "잠정 · " + verdictLabels[decision.tentative_prediction], "tentative-call"));
  if (decision.abstain_reason || decision.summary) section.append(element("p", decision.abstain_reason || decision.summary));
  section.append(kdFigure(view, assays, decision));
  appendCitations(section, citedRows(decision, view.evidence));
  const actions = element("div", undefined, "decision-actions");
  if (decision.summary || decision.missing_information.length) actions.append(modalAction("판정 설명", () => {
    const nodes = [];
    if (decision.summary) nodes.push(element("p", decision.summary));
    if (decision.missing_information.length) {
      const list = element("ul");
      for (const item of decision.missing_information) list.append(element("li", item));
      nodes.push(element("h3", "추가로 필요한 정보"), list);
    }
    return nodes;
  }, "판정 설명"));
  actions.append(modalAction("파이프라인 출력의 Kd 환산", kdGuide, "Kd 환산 안내"));
  section.append(actions);
  layout.append(evidenceSection(decision, view));
  if (decision.interaction?.assessments) {
    layout.classList.add("synthesis-layout");
    layout.append(assessmentSection(decision.interaction.assessments, view.evidence));
  }
  layout.append(section);
  return layout;
}
