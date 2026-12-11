"use strict";

const flow = {stage: "input", pairKey: "", profile: null, request: null, view: "protein", run: null, edited: false, revision: 0};
const stageCopy = {
  input: ["입력 프로파일", "SMILES와 단백질 서열을 입력한 뒤 입력 분석을 누르세요."],
  models: ["파이프라인 선택", "입력에서 결과물까지의 경로를 선택하세요."],
  execution: ["실행 추적", "모델별 진행 상황과 실제 호출 기록을 확인하세요."],
  results: ["결과 해석", "각 모델의 예측값과 측정 대상, 해석 범위를 확인하세요."],
};
const recentSummaries = new Map();
let latestRuns = [], summaryBusy = false;

function runListButton(run) {
  const summary = recentSummaries.get(run.run_id);
  const button = element("button", undefined, "history-item");
  button.type = "button"; button.setAttribute("aria-pressed", String(run.run_id === state.selected));
  button.append(element("strong", summary?.name || (sourceNames[run.source] || run.source) + " 실행"),
    element("small", summary?.models || sourceNames[run.source] || run.source),
    element("time", date(run.created_at)), element("span", statusNames[run.status] || run.status, "pill " + run.status));
  button.addEventListener("click", () => selectRun(run.run_id, {loadInput:true}));
  return button;
}

function paintHistory() {
  const root = $("history"), active = [...root.children].indexOf(document.activeElement);
  root.replaceChildren(...latestRuns.map(runListButton));
  if (!latestRuns.length) root.append(element("p", "저장된 실행이 없습니다.", "muted"));
  if (active >= 0) root.children[active]?.focus({preventScroll: true});
}

async function loadRunSummaries() {
  if (summaryBusy || !exampleLibrary.size || !$("history-sidebar").open) return;
  summaryBusy = true;
  try {
    for (const run of latestRuns) {
      if (!$("history-sidebar").open) break;
      if (recentSummaries.has(run.run_id)) continue;
      try {
        const record = await api(projectRuns + "/" + run.run_id);
        const models = record.result?.results?.map(item => item.requested_model || item.model?.model)
          ?? requestedModelNames(record);
        const labels = models.filter(Boolean).map(model => modelMethods[model]?.name || model);
        recentSummaries.set(run.run_id, {name: runLabel(record), models: labels.join(" · ") || "근거 조회"});
      } catch { continue; }
    }
    paintHistory();
  } finally { summaryBusy = false; }
}

function updateStageNav() {
  const completed = {input: flow.profile?.status === "success", models: Boolean(flow.run),
    execution: Boolean(flow.run?.result), results: false};
  for (const [idx, button] of [...document.querySelectorAll("#stage-nav button")].entries()) {
    const stage = button.dataset.stage, current = stage === flow.stage;
    if (current) button.setAttribute("aria-current", "step");
    else button.removeAttribute("aria-current");
    button.classList.toggle("step-done", completed[stage]);
    const marker = button.querySelector(".step-number");
    marker.textContent = completed[stage] && !current ? "✓" : String(idx + 1);
    marker.setAttribute("aria-hidden", "true");
    button.setAttribute("aria-label", (idx + 1) + "단계 " + stageCopy[stage][0] + (completed[stage] ? " · 단계 완료" : ""));
  }
}

function goToStage(stage, focus = true) {
  const wasInput = flow.stage === "input";
  flow.stage = stage;
  for (const pane of document.querySelectorAll("[data-pane]")) pane.hidden = pane.dataset.pane !== stage;
  if (wasInput !== (stage === "input")) renderDraftProfile();
  updateStageNav();
  renderStageHeading();
  if (stage === "models") {
    renderPlan();
    if (hasRoutedPipelines() && flow.profile?.status === "success" && !flow.routeRequest && !flow.request) updateRouting();
  }
  if (flow.run && (stage === "input" || stage === "models") && !flow.profile) loadDraftProfile();
  if (focus) {
    if ((stage === "input" || stage === "models") && flow.edited) saveProjectDraft();
    $("stage-title").focus({preventScroll: true});
    window.scrollTo(0, 0);
  }
}

function targetLabel(name) {
  const [gene, alias] = (name || "").split(" / ");
  return alias && alias.length <= 12 ? alias : gene;
}

function renderStageHeading() {
  const stage = flow.stage;
  const pair = exampleLibrary.get($("example-select").value);
  const run = flow.run;
  const decision = stage === "results" && run?.judgment && run.judgment.status !== "unavailable"
    ? run.final_decision?.decision : null;
  const signal = decision && decisionSignal(decision, run.judgment);
  const indicator = $("verdict-signal");
  indicator.hidden = !signal;
  indicator.dataset.active = signal?.light || "";
  $("verdict-label").hidden = !signal;
  $("stage-title-text").textContent = signal?.label || stageCopy[stage][0];
  $("input-help").hidden = stage !== "input";
  $("new-run").hidden = isArchive || (stage === "input" && !$("smiles").value && !$("protein").value);
  $("stage-description").textContent = flow.run && ["execution", "results"].includes(stage)
    ? runLabel(flow.run) + " · " + date(flow.run.created_at)
    : stage === "input" && flow.profile?.status === "success"
      ? (pair ? pair.compound.name + " × " + targetLabel(pair.target.name) : "직접 입력") + " · 로컬 입력 검사 완료"
      : stageCopy[stage][1];
}

function draftPair() {
  return {smiles: $("smiles").value, protein_sequence: $("protein").value};
}

function renderSpecimen() {
  const body = $("preview-body"), profile = flow.profile;
  body.replaceChildren();
  renderStageHeading();
  const panel = body.closest(".specimen");
  panel.hidden = profile?.status !== "success";
  if (panel.hidden) return;
  panel.classList.toggle("compound-view", flow.view === "compound");
  $("view-protein").setAttribute("aria-pressed", String(flow.view === "protein"));
  $("view-drug").setAttribute("aria-pressed", String(flow.view === "compound"));
  const ref = profile?.protein?.reference_structures?.records?.[0];
  const showProtein = flow.view === "protein";
  const entity = showProtein ? profile.protein : profile.compound;
  const match = profile.catalog?.[showProtein ? "protein" : "compound"]?.matches?.[0];
  const label = showProtein ? match?.name || "입력 단백질" : match?.name || "입력 화합물";
  const picture = element("div", undefined, "specimen-image");
  const img = element("img");
  if (showProtein && ref) {
    img.src = "/static/structures/" + encodeURIComponent(ref.pdb_id) + ".png";
    img.alt = label + " 실험 구조 · " + ref.pdb_id + " 사슬 " + ref.chain;
  } else if (!showProtein && entity?.structures?.depiction_png) {
    img.src = "data:image/png;base64," + entity.structures.depiction_png;
    img.alt = label + " 2D 구조식";
  }
  if (img.hasAttribute("src")) {
    img.addEventListener("error", () => picture.replaceChildren(element("p", "구조 이미지를 열 수 없습니다.")), {once: true});
    picture.append(img);
  } else picture.append(element("p", entity ? "연결된 구조 미리보기가 없습니다." : "입력 형식을 확인하세요."));
  const meta = element("div", undefined, "specimen-meta");
  meta.append(element("strong", showProtein ? targetLabel(label) : label));
  const identity = showProtein ? [match?.organism, match?.accession].filter(Boolean).join(" · ")
    : match?.cid ? "PubChem CID " + match.cid : "";
  if (identity) meta.append(element("span", identity));
  const facts = element("dl", undefined, "specimen-readings");
  const entries = showProtein ? [
    ["서열 길이", entity?.length, "aa"], ["구조 해상도", ref?.resolution_angstrom, "Å"],
    ["서열 커버리지", ref?.coverage != null ? Math.round(ref.coverage * 100) : null, "%"]
  ] : [
    ["분자식", entity?.formula, ""], ["분자량", entity?.molecular_weight_da?.toFixed(2), "Da"],
    ["중원자", entity?.heavy_atoms, "개"]
  ];
  for (const [key, value, unit] of entries) {
    const cell = element("div"), reading = element("dd", value == null ? "—" : String(value));
    if (unit && value != null) reading.append(element("small", unit));
    cell.append(element("dt", key), reading); facts.append(cell);
  }
  if (showProtein && ref) {
    const source = element("a", "PDB " + ref.pdb_id + " ↗", "specimen-source");
    source.href = ref.source_url; source.target = "_blank"; source.rel = "noopener noreferrer"; picture.append(source);
  }
  body.append(meta, picture, facts);
}

function updateProfileStatus(message, isError = false) {
  $("input-feedback").textContent = message;
  $("input-feedback").classList.toggle("error", isError);
}

function loadDraftProfile(refresh = false) {
  const pair = draftPair(), key = JSON.stringify(pair);
  if (!pair.smiles.trim() || !pair.protein_sequence.trim()) return Promise.resolve(null);
  if (flow.request?.key === key) return flow.request.promise;
  if (!refresh && key === flow.pairKey && flow.profile) return Promise.resolve(flow.profile);
  flow.request?.controller.abort();
  const controller = new AbortController();
  const request = {key, controller};
  flow.request = request;
  if (refresh) {
    if (hasRoutedPipelines()) chosenModels.clear();
    resetRouting(true);
    renderModelChoices();
    $("evidence-notice").textContent = "PubChem·PDBe·RCSB에서 이 입력의 기록을 조회하고 있습니다…";
  }
  if (!refresh) updateProfileStatus("입력을 분석하는 중…");
  renderSpecimen(); renderDraftProfile();
  request.promise = api("/api/profile", {method: "POST", headers: {"Content-Type": "application/json"},
    body: refresh ? JSON.stringify({...pair, refresh_evidence:true}) : key, signal: controller.signal},
    response => { request.token = response.headers.get("X-Profile-Token"); }).then(profile => {
    if (flow.request !== request) return null;
    flow.pairKey = key; flow.profile = profile; flow.profileToken = request.token;
    if (refresh) {
      $("evidence-notice").textContent = "공개 DB 조회 상태를 갱신했습니다.";
      const view = $("draft-detail").dataset.view;
      if (view && flow.stage === "input" && profile.status === "success") setDraftDetail(view, false);
    }
    const invalid = profile.status !== "success";
    const error = profile.errors?.[0] || profile.error;
    updateProfileStatus(invalid ? fixes[error?.code]?.[0] || error?.message || "입력 형식을 확인하세요." : "", invalid);
    return profile;
  }).catch(error => {
    if (!controller.signal.aborted) {
      updateProfileStatus("프로파일 조회 실패 · " + error.message, true);
      if (refresh) $("evidence-notice").textContent = error.message;
    }
    return null;
  }).finally(() => {
    if (flow.request !== request) return;
    flow.request = null; renderSpecimen(); renderDraftProfile(); renderModelChoices(); updateStageNav();
    if (flow.stage === "models" && hasRoutedPipelines()) updateRouting();
  });
  return request.promise;
}

function clearRunView() {
  flow.revision++;
  if (state.selected && new URLSearchParams(location.search).has("run")) {
    const url = new URL(location.href);
    url.searchParams.delete("run");
    history.replaceState(null, "", url);
  }
  flow.run = null; state.selected = null; state.signature = "";
  $("judgment").hidden = true;
  state.includeRelated = false; resetPairResults();
  note("");
  $("result-status").textContent = "입력 대기"; $("result-status").className = "pill";
  $("result-content").replaceChildren(element("p", "모델 실행을 마치면 예측값과 해석을 확인할 수 있습니다.", "stage-empty"));
  $("run-meta").textContent = ""; $("event-count").textContent = "0개 이벤트";
  $("events").replaceChildren(element("p", "실행을 시작하면 이곳에 로그가 표시됩니다.", "empty-log"));
  document.querySelector(".trace-route").replaceChildren();
  for (const id of ["download-result", "download-events"]) { $(id).hidden = true; $(id).removeAttribute("href"); }
  renderExecution(); updateStageNav();
}

function changedPair({fromRun = false} = {}) {
  flow.edited = true;
  const hadProfile = Boolean(flow.profile);
  flow.request?.controller.abort(); flow.request = null;
  flow.profile = null; flow.pairKey = "";
  const restoreManual = !fromRun && hasRoutedPipelines();
  if (restoreManual) {
    chosenModels = new Set(flow.manualModels || defaultModels);
  }
  flow.profileToken = null; resetRouting(); $("evidence-notice").textContent = "";
  if (!fromRun) clearRunView();
  updateProfileStatus(""); renderSpecimen(); renderDraftProfile();
  if (hadProfile || restoreManual) renderModelChoices(); else renderPlan();
  if (!fromRun) saveProjectDraft();
}

function pipelineChoices() {
  return Array.from($("pipeline-options").querySelectorAll("input:checked"), input => input.value);
}

function selectPipelines(values) {
  for (const input of $("pipeline-options").querySelectorAll("input"))
    input.checked = values.includes(input.value);
  flow.focusPurpose = values[0];
}

function hasRoutedPipelines() {
  return pipelineChoices().some(id => id !== "manual");
}

function buildPipelinePicker() {
  const root = $("pipeline-options");
  const illustrations = {
    measurements:"측정 실험에 사용하는 멀티웰 플레이트",
    interaction:"코사인 유사도를 결정하는 두 벡터의 각도",
    ranking:"후보별 점수를 정렬한 예시",
    structure_dta:"표적의 3D 사슬 예시 · PDB 6S9Z",
    ic50_prediction:"농도–반응 곡선과 절반 반응 지점의 예시",
    pose:"실험 복합체 예시 · PDB 4EIY의 리간드 ZMA와 주변 잔기",
    docking:"리간드 자세를 탐색하는 공간 예시 · PDB 4EIY의 리간드 ZMA"
  };
  for (const [id, path] of [...Object.entries(DtaMethodMap.purposes), ["manual", null]]) {
    const row = element("label", undefined, path ? "pipeline-lane" : "manual-lane");
    const checkbox = element("input");
    checkbox.type = "checkbox"; checkbox.name = "pipeline"; checkbox.value = id;
    row.append(checkbox);
    if (path) {
      const illustration = element("img", undefined, "lane-figure figure-" + id);
      illustration.src = id === "structure_dta" ? "/static/structures/6S9Z.png" : "/static/pipeline-figures/" + id + ".png";
      illustration.alt = illustrations[id]; illustration.title = "방법 도해 · " + illustrations[id];
      illustration.decoding = "async";
      const result = element("span", undefined, "lane-result");
      result.append(element("strong", path.output), element("small", path.scale));
      row.append(illustration, element("span", path.input, "lane-input"), element("span", path.method, "lane-method"), result);
    } else row.append(element("span", "직접 비교 모드 · 모델 개별 선택"));
    root.append(row);
  }
}

function planInputFigures(profile, choice) {
  const strip = element("div", undefined, "plan-figures");
  if (profile?.status !== "success") return strip;
  function addFigure(kind, label, content) {
    const figure = element("figure", undefined, "plan-figure " + kind);
    figure.append(content, element("figcaption", label));
    strip.append(figure);
  }
  function image(src, alt) {
    const img = element("img");
    img.alt = alt; img.src = src;
    img.addEventListener("error", () => img.replaceWith(element("span", "이미지를 불러올 수 없습니다.", "image-unavailable")), {once:true});
    return img;
  }
  const depiction = profile.compound?.structures?.depiction_png;
  if (depiction) addFigure("ligand", "입력 화합물 · 2D 구조식", image("data:image/png;base64," + depiction, "입력 SMILES의 원자와 결합"));

  if (choice === "measurements") {
    const counts = new Map();
    for (const row of profile.public_evidence?.assays?.records || []) {
      if (row.endpoint && ["quantitative","summary_measurement"].includes(row.kind))
        counts.set(row.endpoint, (counts.get(row.endpoint) || 0) + 1);
    }
    if (counts.size) {
      const chart = element("dl", undefined, "endpoint-bars");
      const max = Math.max(...counts.values());
      for (const [endpoint, count] of [...counts].sort((a,b) => b[1]-a[1])) {
        const row = element("div"), value = element("dd", count + "건");
        value.style.setProperty("--bar-width", (count / max * 100) + "%");
        row.append(element("dt", endpoint), value); chart.append(row);
      }
      addFigure("assays", "PubChem · 입력 프로파일의 지표별 기록 수", chart);
      return strip;
    }
  }
  const ref = profile.protein?.reference_structures?.records?.[0];
  if (ref && !["interaction","ranking","ic50_prediction"].includes(choice)) {
    addFigure("receptor", "참조 구조 · " + ref.pdb_id + " · 사슬 " + ref.chain,
      image("/static/structures/" + encodeURIComponent(ref.pdb_id) + ".png", "입력 표적의 실험 참조 구조"));
  } else {
    const sequence = (profile.original?.protein_sequence || "").replace(/\s/g,"").toUpperCase();
    if (sequence) {
      const fragment = sequence.slice(0,16), residues = element("div", undefined, "plan-sequence");
      residues.setAttribute("role","img"); residues.setAttribute("aria-label", fragment);
      for (const aa of fragment) {
        const cell = element("span", aa); cell.setAttribute("aria-hidden","true"); residues.append(cell);
      }
      addFigure("sequence", "표적 서열 · 1–" + fragment.length + " / " + sequence.length + " aa", residues);
    }
  }
  return strip;
}

function renderPlanModels(choice, path, order, blocked, route) {
  const panel = $("plan-summary");
  panel.replaceChildren();
  if (!choice) return;
  const manual = choice === "manual";
  const candidates = !manual && choice !== "measurements" && (!route || route.action === "no_candidate");
  panel.append(element("h3", candidates ? (route ? "후보 모델 · 실행 보류" : "후보 모델") : "사용 모델"));
  if (candidates) {
    if (!route) {
      const modules = path.family ? [path.family] : ["A", "B"];
      const names = modules.map(key => DtaMethodMap.modules[key].executor);
      panel.append(element("strong", names.join(" 또는 ")), element("small", "실행 모델 미확정"));
      return;
    }
    for (const [id, check] of Object.entries(route.assessments)) {
      if (!check.purpose_fit) continue;
      const row = element("div", undefined, "plan-model-entry");
      const failures = check.input_failures || flow.profile?.models?.[id]?.checks?.filter(f => f.status === "fail") || [];
      const reasons = [...check.reasons, ...failures.map(f => f.description || profileRules[f.rule] || f.rule)];
      row.append(element("strong", modelMethods[id]?.name || id), element("small", reasons.join(" · ")));
      panel.append(row);
    }
    return;
  }
  if (!manual && route?.action !== "execute") {
    panel.append(element("strong", "예측 모델 사용 없음"),
      element("small", choice === "measurements" ? "기존 실험 기록 대조" : "동일 리간드의 실험 구조 조회"));
    return;
  }
  const selected = manual ? order : route.selected_models;
  if (!selected.length) panel.append(element("small", "비교할 모델을 선택하세요."));
  for (const [index, id] of selected.entries()) {
    const item = modelCatalog.get(id), method = modelMethods[id];
    const name = (item?.provider === "deeppurpose" ? "DeepPurpose " : "") + (method?.name || id);
    const row = element("div", undefined, "plan-model-entry");
    const title = element("strong", (selected.length > 1 ? (index + 1) + ". " : "") + name);
    title.title = id;
    const device = $("device-selection").value === "auto" ? item?.default_device : $("device-selection").value;
    const output = choice === "pose" ? "예측 복합체 좌표 (CIF)" :
      choice === "ic50_prediction" ? "예측 IC50 · log₁₀(IC50/µM)" : method?.output;
    row.append(title, element("small", [output, device === "cuda" ? "GPU (CUDA)" : device?.toUpperCase()].filter(Boolean).join(" · ")));
    if (blocked.includes(id)) row.append(element("small", "실행 불가 · " + modelBlockReasons(item).join(" · "), "model-unavailable"));
    else if (flow.profile?.models?.[id]?.status === "warn") row.append(element("small", "입력 주의", "check-state warn"));
    panel.append(row);
  }
}

const routeOutcomes = {lookup_evidence:"공개 DB 조회 필요", no_candidate:"실행 조건 미충족", review_structure:"실험 구조 검토",
  insufficient_evidence:"일치하는 기록 없음", review_assays:"실험 원자료 검토", report_evidence:"실험 측정 기록 확인"};

function runUnavailableReason(choices, plan, order, blocked) {
  if (state.busy) return "실행 추적에서 진행 상황을 확인할 수 있습니다.";
  if (flow.profile?.status !== "success") return "입력 프로파일에서 입력 쌍을 먼저 분석하세요.";
  if (!choices.length) return "실행할 파이프라인을 선택하세요.";
  if (blocked.length) return modelBlockReasons(modelCatalog.get(blocked[0]))[0];
  if (choices.includes("manual")) return order.length ? "" : "실행 계획에서 비교할 모델을 선택하세요.";
  if (flow.routeError) return flow.routeError;
  if (!plan) return "선택한 경로의 실행 조건을 확인하고 있습니다…";
  if (plan.action !== "execute") {
    const routes = plan.routes || [plan];
    if (routes.some(r => r.action === "no_candidate")) return "실행 가능한 모델이 없습니다. 실행 계획에서 필요한 조건을 확인하세요.";
    if (routes.some(r => r.action === "lookup_evidence")) return "실행 계획에서 ‘공개 DB 조회’를 눌러 기록을 가져오세요.";
    return "조회 결과는 실행 계획에서 확인할 수 있습니다.";
  }
  if (!flow.routeToken || !order.length || order.length !== plan.selected_models.length)
    return "실행 계획을 다시 확인하려면 경로를 다시 선택하세요.";
  return "";
}

function renderPlan() {
  const choices = pipelineChoices();
  const choice = choices.includes(flow.focusPurpose) ? flow.focusPurpose : choices[0];
  const path = DtaMethodMap.purposes[choice], manual = choice === "manual";
  const plan = flow.plan, execute = plan?.action === "execute";
  const routes = plan?.routes || (plan ? [plan] : []);
  const route = routes.find(r => r.purpose === choice);
  $("selection-count").textContent = choices.length && !manual ? choices.length + "개 선택" : "복수 선택";
  const paths = $("plan-paths"), focused = paths.contains(document.activeElement);
  paths.replaceChildren(); paths.hidden = choices.length < 2;
  if (!paths.hidden) {
    for (const id of choices) {
      const item = routes.find(r => r.purpose === id);
      const button = element("button");
      button.type = "button"; button.dataset.purpose = id;
      button.setAttribute("aria-pressed", String(id === choice));
      const engines = item?.selected_models.map(model => modelMethods[model]?.name || model);
      button.append(element("strong", DtaMethodMap.purposes[id].output),
        element("small", engines?.length ? engines.join(", ") : routeOutcomes[item?.action] || "계획 확인 전"));
      paths.append(button);
    }
    if (focused) paths.querySelector('[aria-pressed="true"]').focus({preventScroll:true});
  }
  document.querySelector(".plan-jump").hidden = !choice;
  $("manual-models").hidden = !manual;
  $("endpoint-field").hidden = !choices.includes("measurements");
  $("budget-field").hidden = !choices.some(id => id !== "manual" && id !== "measurements");
  $("plan-device").hidden = !manual && !execute;
  const example = exampleLibrary.get($("example-select").value);
  const residues = $("protein").value.replace(/\s/g, "").length;
  const preview = $("pipeline-preview");
  preview.replaceChildren(element("p", example?.label || (residues ? "직접 입력 · " + residues + " aa" : "입력 대기"), "plan-context"));
  if (flow.stage === "models") preview.append(planInputFigures(flow.profile, choice));
  if (path) {
    preview.append(element("h3", path.method), element("p", path.caption));
    const trail = element("ol", undefined, "plan-trail");
    trail.setAttribute("aria-label", "선택한 파이프라인의 처리 순서");
    const engineNames = route?.selected_models.map(id => modelMethods[id]?.name || id).join(", ");
    const steps = [["입력",path.input], ["처리", engineNames || path.method],
      ["결과", routeOutcomes[route?.action] || path.output]];
    for (const [label, value] of steps) {
      const step = element("li");
      step.append(element("small",label), element("strong",value)); trail.append(step);
    }
    if (route?.action === "no_candidate") trail.classList.add("unavailable");
    preview.append(trail);
  } else if (!manual) {
    preview.append(element("p", "결과물을 고르면 이 입력에 적용할 경로와 실행 조건이 표시됩니다."));
  }
  const order = manual || execute ? [...chosenModels].filter(id => modelCatalog.has(id)) : [];
  const blocked = order.filter(id => modelBlockReasons(modelCatalog.get(id)).length);
  const reason = runUnavailableReason(choices, plan, order, blocked);
  $("submit").disabled = Boolean(reason);
  const preparePocket = routes.some(r => r.prepare_pocket);
  $("run-label").textContent = state.busy ? "분석 실행 중" : preparePocket ? "포켓 준비 후 분석 실행" : "분석 실행";
  const readyPaths = manual ? "직접 선택" : "예측 경로 " + routes.filter(r => r.action === "execute").length + "/" + choices.length + "개";
  const availability = reason || (preparePocket
    ? "포켓을 먼저 준비합니다. 로컬 구조가 없으면 표적 식별자 또는 서열로 RCSB를 조회합니다."
    : readyPaths + " · 모델 " + order.length + "개 실행 가능");
  if ($("run-availability").textContent !== availability) $("run-availability").textContent = availability;
  renderPlanModels(choice, path, order, blocked, route);
  const root = $("route-summary");
  root.replaceChildren();
  if (route) renderRouteDetail(root, route);
  else if (flow.routeError) root.append(element("p", flow.routeError), profileButton("다시 확인", updateRouting));
  else if (flow.routeRequest) root.textContent = "입력과 실행 조건을 확인하고 있습니다…";
  if (choices.length > 1 && plan && order.length)
    preview.append(element("p", "실행할 모델 " + order.length + "개 · 같은 모델의 결과는 경로 간에 공유합니다.", "field-hint"));
  if (!flow.profile && choice) $("plan-summary").append(element("small", "입력 프로파일에서 입력을 먼저 분석하세요."));
}

function resetRouting(keepChoice = false) {
  flow.routeRequest?.abort();
  flow.routeRequest = null; flow.plan = null; flow.routeToken = null; flow.routeError = "";
  if (!keepChoice) selectPipelines([]);
  $("route-summary").replaceChildren();
}

async function updateRouting(event) {
  const choices = pipelineChoices(), manual = choices.includes("manual");
  resetRouting(true);
  if (event) clearRunView();
  if (!choices.length || manual || flow.profile?.status !== "success" || flow.request) {
    chosenModels = new Set(manual ? flow.manualModels || defaultModels : []);
    renderModelChoices(); return;
  }
  const controller = new AbortController();
  flow.routeRequest = controller;
  chosenModels = new Set(); renderModelChoices();
  const args = {...draftPair(), ...(choices.length === 1 ? {purpose:choices[0]} : {purposes:choices})};
  if (choices.includes("measurements") && $("route-endpoint").value) args.endpoint = $("route-endpoint").value;
  if (choices.some(id => id !== "measurements") && $("route-budget").value) args.budget_seconds = Number($("route-budget").value);
  try {
    const headers = {"Content-Type":"application/json"};
    if (flow.profileToken) headers["X-Profile-Token"] = flow.profileToken;
    let routeToken;
    const route = await api("/api/route", {method:"POST", headers, body:JSON.stringify(args), signal:controller.signal},
      response => { routeToken = response.headers.get("X-Route-Token"); });
    if (controller.signal.aborted) return;
    if (route.status !== "success") throw new Error(route.error.message);
    flow.plan = route; flow.routeToken = routeToken; chosenModels = new Set(route.selected_models); renderModelChoices();
  } catch (error) {
    if (controller.signal.aborted) return;
    flow.routeRequest = null;
    flow.routeError = choices.length === 1 && choices[0] === "structure_dta" && modelCatalog.size && !modelCatalog.has("CASTER_DTA")
      ? "현재 서버에 구조 기반 DTA 엔진(CASTER-DTA)이 등록되어 있지 않습니다." : "경로 확인 실패 · " + error.message;
    renderPlan();
  }
}

function renderRouteDetail(root, route) {
  if (route.action !== "execute" || route.prepare_pocket) root.append(element("p", route.reason));
  if (route.harmonized?.rows.length) root.append(harmonizedAction(route.harmonized));
  if (route.action === "report_evidence") {
    for (const r of route.measurements.slice(0, 3)) {
      const line = element("p", [r.endpoint, r.relation, r.value, r.unit].filter(v => v != null).join(" ") + " · ");
      if (r.aid) line.append(profileLink("AID " + r.aid, r.source_url));
      else line.append(document.createTextNode(r.reference_id));
      root.append(line);
    }
    root.append(element("p", "조건별 측정 기록 " + route.measurements.length + "건", "field-hint"));
  }
  if (route.action === "review_structure") {
    for (const r of route.structure_matches.slice(0, 3)) root.append(profileLink(r.pdb_id + " · 사슬 " + r.chain + " · " + r.ccd, r.source_url));
  }
  for (const [id, a] of Object.entries(route.assessments)) {
    if (route.action !== "execute" || !a.purpose_fit) continue;
    const row = element("p", undefined, "field-hint");
    const checks = flow.profile?.models?.[id]?.checks || [];
    const issues = [...checks.filter(c => c.status === "fail" && !(route.prepare_pocket && c.code === "POCKET_NOT_READY")).map(c => profileRules[c.rule] || c.rule),
      ...a.warnings.map(rule => profileRules[rule] || rule)];
    const training = a.training?.supervised;
    if (a.candidate && training?.pair_context === "seen_pair") issues.push("학습에 동일 쌍 관측");
    if (a.candidate && a.applicability === "review_input_or_domain") issues.push("입력·학습 범위 검토 필요");
    if (a.candidate && a.applicability === "domain_unassessed") issues.push("학습 범위 미평가");
    const reasons = a.candidate && route.action === "execute" ? issues : [...a.reasons, ...issues];
    if (reasons.length) {
      row.append(element("strong", (modelMethods[id]?.name || id) + " · "),
        document.createTextNode(reasons.join(" · "))); root.append(row);
    }
  }
  if (route.action === "execute") root.append(element("p", "예측 구간 미보정", "field-hint"));
  else if (route.action !== "no_candidate") {
    const lookup = route.action === "lookup_evidence";
    const button = element("button", lookup ? "공개 DB 조회" : "실험값과 결합 구조 보기", "secondary-button"); button.type = "button";
    button.addEventListener("click", () => {
      goToStage("input");
      setDraftDetail("evidence");
      $("draft-profile").querySelector('[data-summary="evidence"]').focus();
      if (lookup) loadDraftProfile(true);
    }); root.append(button);
  }
}

function renderExecution() {
  const panel = $("execution-summary"), run = flow.run;
  panel.replaceChildren(); $("next-results").disabled = !run?.result;
  if (!run) {
    panel.append(element("p", "현재 입력으로 시작한 실행이 없습니다.", "stage-empty"));
    return;
  }
  const models = requestedModelNames(run);
  const results = run.result?.results || (run.result && models.length === 1 ? [run.result] : []);
  const prep = run.events.filter(e => e.component === "pocket").at(-1);
  if (prep) {
    panel.append(element("h2", "수용체·포켓 준비"), element("p", prep.message, "execution-row"));
  }
  panel.append(element("h2", "모델별 실행 상태"));
  for (const [idx, name] of models.entries()) {
    const last = run.events.filter(e => e.component === "model" && e.details?.model === name).at(-1);
    const result = results.find(r => r.requested_model === name) || (models.length === 1 ? results[0] : null);
    const status = result?.status || ({started:"running", completed:"success", failed:"error"}[last?.event.split(".")[1]]) ||
      (run.result ? "unexecuted" : models.length === 1 && run.events.some(e => e.event === "tool.started") ? "running" : "queued");
    const row = element("div", undefined, "execution-row");
    row.append(element("span", String(idx + 1), "plan-number"), element("strong", modelMethods[name]?.name || name),
      element("span", statusNames[status] || "미실행", "pill " + status));
    panel.append(row);
  }
}

function profileJsonUrl(profile) {
  return URL.createObjectURL(new Blob([JSON.stringify(profile, null, 2)], {type: "application/json"}));
}

function publicReportSummary(report, source) {
  const states = {matched: (report?.records?.length ?? 0) + "건", no_match: "조회 범위 내 일치 없음",
    not_queried: "미조회", unresolved: "입력 식별 미확정", failed: "조회 실패"};
  const status = states[report?.status] || "조회 상태 미기록";
  return source + " " + status + (report?.refresh_error ? " (갱신 실패)" : "");
}

function inputEvidenceSummary(profile) {
  const models = Object.entries(profile.models || {});
  const eligible = models.filter(([, model]) => model.eligible === true);
  const warnings = models.filter(([, model]) => model.status === "warn");
  const blocked = models.filter(([, model]) => model.status === "fail");
  const modelNames = entries => entries.map(([id]) => modelMethods[id]?.name || id).join(", ");
  const limitations = [];
  if (warnings.length) limitations.push(modelNames(warnings) + " 주의");
  if (blocked.length) limitations.push(modelNames(blocked) + " 입력 제한");

  const structures = profile.protein?.reference_structures;
  const ref = structures?.records?.[0];
  const structureLabel = ref ? "PDB " + ref.pdb_id + " · 사슬 " + ref.chain
    : ({failed:"구조 목록 확인 실패", no_match:"등록된 참조 구조 없음"}[structures?.status] || "참조 구조 미확인");
  const structureDetail = [profilePocket(profile).label];
  if (profile.models?.CASTER_DTA?.eligible === true) structureDetail.push("구조 기반 pKd 입력 충족");
  if (Number.isFinite(ref?.coverage)) structureDetail.push("서열 커버리지 " + Math.round(ref.coverage * 100) + "%");

  const assays = profile.public_evidence?.assays;
  const evidenceDetail = [];
  const measurements = (assays?.records || []).filter(r => r.kind === "quantitative");
  if (measurements.length) {
    const endpoints = [...new Set(measurements.map(r => r.endpoint).filter(Boolean))];
    evidenceDetail.push("정량 기록 " + measurements.length + "건" + (endpoints.length ? " (" + endpoints.join(", ") + ")" : ""));
  }
  const local = profile.enrichment?.experimental_assays_exact_pair;
  if (local?.records?.length) evidenceDetail.push("로컬 실험 기록 " + local.records.length + "건");
  evidenceDetail.push(publicReportSummary(profile.public_evidence?.structures, "동일 리간드 접촉 구조"));

  const compound = profile.compound || {};
  const conformer = compound.structures?.conformer?.status;
  const properties = [];
  if (Number.isFinite(compound.logp)) properties.push("logP " + compound.logp.toFixed(2));
  if (Number.isFinite(compound.tpsa_angstrom2)) properties.push("극성 표면적 " + compound.tpsa_angstrom2.toFixed(1) + " Å²");
  return {
    models: [models.length ? models.length + "개 중 " + eligible.length + "개 입력 가능" : "모델 검사 미기록",
      limitations.join(" · ") || "모델별 출력과 입력 제약"],
    protein: [structureLabel, structureDetail.join(" · ")],
    evidence: profile.evidence_policy === "blind" ? ["블라인드 · 조회 제외", "동일 입력 쌍의 공개 근거 제외"]
      : [publicReportSummary(assays, "PubChem 실험 기록"), evidenceDetail.join(" · ")],
    compound: [({available:"단독 3D 구조 생성", skipped:"3D 구조 생성 생략", unavailable:"3D 구조 생성 불가"}[conformer] || "3D 구조 미확인"),
      properties.join(" · ")]
  };
}

function renderDraftProfile() {
  const body = $("draft-profile"), link = $("draft-profile-download");
  if (link.hasAttribute("href")) {
    URL.revokeObjectURL(link.href);
    link.removeAttribute("href");
  }
  const profile = flow.stage === "input" && flow.profile;
  const ready = profile?.status === "success";
  $("analyze-input").hidden = ready;
  $("analyze-input").disabled = !!flow.request;
  $("next-models").disabled = !ready || !!flow.request;
  $("preview-profile").hidden = !ready;
  if (!ready) { setDraftDetail(null, false); return; }
  link.href = profileJsonUrl(profile);
  const summary = inputEvidenceSummary(profile);
  for (const item of body.querySelectorAll("[data-summary]")) {
    const [value, detail] = summary[item.dataset.summary];
    item.querySelector("strong").textContent = value;
    item.querySelector("small").textContent = detail;
  }
}

function setDraftDetail(view, animate = true) {
  const panel = $("draft-detail"), body = panel.firstElementChild;
  if (!view && panel.hidden) return;
  const from = panel.getBoundingClientRect().height;
  for (const animation of panel.getAnimations()) animation.cancel();
  for (const card of $("draft-profile").children) {
    card.setAttribute("aria-expanded", String(card.dataset.summary === view));
    if (card.dataset.summary === view && panel.contains(document.activeElement)) card.focus({preventScroll:true});
  }
  panel.dataset.view = view || "";
  panel.inert = !view;
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (view) {
    const profile = flow.profile;
    const refresh = profile.pair_id && profile.evidence_policy !== "blind" ? () => loadDraftProfile(true) : undefined;
    const section = profileSections(profile, null, refresh).find(([key]) => key === view);
    panel.setAttribute("aria-labelledby", "summary-" + view);
    body.replaceChildren(section ? section[2]() : element("p", "이 항목에 저장된 상세 기록이 없습니다."));
    panel.hidden = false;
  }
  function finish() {
    if (!panel.dataset.view) {
      panel.hidden = true; body.replaceChildren();
    } else if (animate && view === panel.dataset.view) {
      const bounds = panel.getBoundingClientRect();
      const reveal = bounds.top + Math.min(bounds.height, innerHeight / 2) - innerHeight;
      if (reveal > 0) window.scrollBy({top: reveal, behavior: reduceMotion ? "instant" : "smooth"});
    }
  }
  if (!animate || reduceMotion) { finish(); return; }
  const to = view ? panel.offsetHeight : 0;
  const slide = panel.animate([{height: from + "px"}, {height: to + "px"}],
    {duration: 220, easing: "cubic-bezier(.2,.7,.2,1)"});
  slide.onfinish = finish;
  if (view) body.firstElementChild.animate([{opacity: .4, transform: "translateY(-4px)"}, {opacity: 1, transform: "none"}],
    {duration: 180, easing: "ease-out"});
}

function openProfileSnapshot(profile, complexUrl) {
  openModal("입력 프로파일", []);
  $("info-modal").classList.add("profile-modal");
  const url = profileJsonUrl(profile);
  const link = profileLink("전체 프로파일 JSON 저장", url, "input-profile.json");
  $("info-modal").addEventListener("close", () => URL.revokeObjectURL(url), {once:true});
  renderInputProfile($("modal-body"), profile, complexUrl);
  $("modal-body").append(link);
}

function initWorkflow() {
  buildPipelinePicker();
  $("draft-profile").addEventListener("click", event => {
    const card = event.target.closest("button[data-summary]");
    if (card && flow.profile?.status === "success") {
      setDraftDetail(card.getAttribute("aria-expanded") === "true" ? null : card.dataset.summary);
    }
  });
  $("pipeline-options").addEventListener("change", event => {
    const input = event.target;
    if (input.checked) {
      if (input.value === "manual") selectPipelines(["manual"]);
      else $("pipeline-options").querySelector('[value="manual"]').checked = false;
      flow.focusPurpose = input.value;
    }
    updateRouting(event);
  });
  $("plan-paths").addEventListener("click", event => {
    const button = event.target.closest("button");
    if (button) { flow.focusPurpose = button.dataset.purpose; renderPlan(); }
  });
  for (const id of ["route-budget", "route-endpoint"]) $(id).addEventListener("change", updateRouting);
  for (const button of document.querySelectorAll("#stage-nav button")) {
    button.addEventListener("click", async () => {
      if ($("project-workspace").getAttribute("aria-busy") === "true") {
        resumeOnHistory = false;
        state.selected = null;
        $("project-workspace").setAttribute("aria-busy","false");
      }
      if (button.dataset.stage === "models" && flow.stage === "input" && flow.profile?.status !== "success"
          && ($("smiles").value.trim() || $("protein").value.trim())) {
        const profile = await analyzeDraft();
        if (profile?.status !== "success" || flow.stage !== "input") return;
      }
      goToStage(button.dataset.stage);
    });
  }
  for (const [id, view] of [["view-drug", "compound"], ["view-protein", "protein"]]) {
    $(id).addEventListener("click", () => {
      flow.view = view;
      renderSpecimen();
    });
  }
  $("analyze-input").addEventListener("click", analyzeDraft);
  $("next-models").addEventListener("click", () => goToStage("models"));
  $("next-results").addEventListener("click", () => goToStage("results"));
  function openAnalysisPaths() {
    const diagram = document.createElement("dta-pipeline");
    const choices = pipelineChoices();
    diagram.setAttribute("purpose", choices.includes(flow.focusPurpose) ? flow.focusPurpose : choices[0] || "");
    openModal("전체 분석 경로", [diagram]);
  }
  $("roadmap").addEventListener("click", openAnalysisPaths);
  $("all-paths").addEventListener("click", openAnalysisPaths);
  $("history-close").addEventListener("click", () => $("history-sidebar").close());
  clearRunView(); renderSpecimen(); goToStage("input", false);
}

function analyzeDraft() {
  const pair = draftPair();
  if (!pair.smiles.trim() || !pair.protein_sequence.trim()) {
    updateProfileStatus("화합물 SMILES와 단백질 서열을 모두 입력하세요.", true);
    $(pair.smiles.trim() ? "protein" : "smiles").focus();
    return;
  }
  return loadDraftProfile().then(profile => {
    if (profile && profile === flow.profile) saveProjectDraft();
    return profile;
  });
}
