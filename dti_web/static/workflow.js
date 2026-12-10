"use strict";

const flow = {stage: "input", pairKey: "", profile: null, request: null, view: "protein", run: null, edited: false, revision: 0};
const stageCopy = {
  input: ["입력 프로파일", "SMILES와 단백질 서열을 입력한 뒤 입력 분석을 누르세요."],
  models: ["모델 선택", "예측하려는 값과 입력 조건을 보고 실행 순서를 확인하세요."],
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
  if (stage === "models") renderPlan();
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
  const title = $("stage-title");
  title.textContent = stageCopy[stage][0];
  $("new-run").hidden = isArchive || (stage === "input" && !$("smiles").value && !$("protein").value);
  $("stage-description").textContent = flow.run && ["execution", "results"].includes(stage)
    ? runLabel(flow.run) + " · " + date(flow.run.created_at)
    : stage === "input" && flow.profile?.status === "success"
      ? (pair ? pair.compound.name + " × " + targetLabel(pair.target.name) : "직접 입력") + " · 입력 분석 완료"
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
  if (entity) {
    const detail = profileButton("구조 상세 ↗", () => openProfileSnapshot(profile, null, flow.view));
    detail.setAttribute("aria-haspopup", "dialog");
    meta.append(detail);
  }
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
    if ($("route-purpose").value) chosenModels = new Set(flow.manualModels || defaultModels);
    resetRouting();
    renderModelChoices();
    $("refresh-public-evidence").disabled = true;
    $("evidence-notice").textContent = "PubChem·PDBe·RCSB에서 이 입력의 기록을 조회하고 있습니다…";
  }
  if (!refresh) updateProfileStatus("입력을 분석하는 중…");
  renderSpecimen(); renderDraftProfile();
  request.promise = api("/api/profile", {method: "POST", headers: {"Content-Type": "application/json"},
    body: refresh ? JSON.stringify({...pair, refresh_evidence:true}) : key, signal: controller.signal},
    response => { request.token = response.headers.get("X-Profile-Token"); }).then(profile => {
    if (flow.request !== request) return null;
    flow.pairKey = key; flow.profile = profile; flow.profileToken = request.token;
    if (refresh) $("evidence-notice").textContent = "조회 결과는 모델·실험 근거에서 확인할 수 있습니다.";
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
    if (flow.stage === "models" && $("route-purpose").value) updateRouting();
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
  const restoreManual = !fromRun && $("route-purpose").value;
  if (restoreManual) {
    chosenModels = new Set(flow.manualModels || defaultModels);
  }
  flow.profileToken = null; resetRouting(); $("evidence-notice").textContent = "";
  if (!fromRun) clearRunView();
  updateProfileStatus(""); renderSpecimen(); renderDraftProfile();
  if (hadProfile || restoreManual) renderModelChoices(); else renderPlan();
  if (!fromRun) saveProjectDraft();
}

function renderPlan() {
  const purpose = $("route-purpose").value;
  if ($("path-preview").getAttribute("purpose") !== purpose) $("path-preview").setAttribute("purpose", purpose);
  const list = $("plan-summary");
  list.replaceChildren();
  const example = exampleLibrary.get($("example-select").value);
  const residues = $("protein").value.replace(/\s/g, "").length;
  list.append(element("p", example?.label || (residues ? "직접 입력 · " + residues + " aa" : "입력 대기"), "plan-pair"));
  const order = [...chosenModels].filter(id => modelCatalog.has(id));
  const blocked = order.filter(id => modelBlockReasons(modelCatalog.get(id)).length);
  $("submit").disabled = state.busy || flow.profile?.status !== "success" || !order.length || blocked.length > 0;
  if (!flow.profile && !$("route-purpose").value) list.append(element("p", "입력 프로파일에서 입력을 분석하면 실행할 수 있습니다.", "plan-device"));
  if (blocked.length) list.append(element("p", "계속하려면 실행 불가 모델의 선택을 해제하세요.", "form-note error"));
  if (!order.length && !$("route-purpose").value) list.append(element("p", "실행할 모델을 선택하세요.", "muted"));
  for (const [index, id] of order.entries()) {
    const row = element("div", undefined, "plan-row"), info = element("div");
    const check = flow.profile?.models?.[id];
    const device = $("device-selection").value === "auto" ? modelCatalog.get(id).default_device : $("device-selection").value;
    info.append(element("strong", modelMethods[id]?.name || id), element("small", "실행 장치 · " + (device === "cuda" ? "GPU (CUDA)" : device?.toUpperCase() || "미확인")));
    row.append(element("span", String(index + 1), "plan-number"), info);
    if (blocked.includes(id)) row.append(element("span", "실행 불가", "check-state fail"));
    else if (check) row.append(element("span", {pass:"입력 가능",warn:"입력 주의"}[check.status], "check-state " + check.status));
    list.append(row);
  }
  if (order.length > 1) list.append(element("p", "선택한 순서대로 한 모델씩 실행합니다.", "plan-device"));
}

function resetRouting() {
  flow.routeRequest?.abort();
  flow.routeRequest = null; flow.route = null; flow.routeToken = null;
  $("route-purpose").value = "";
  $("route-summary").replaceChildren();
  $("endpoint-field").hidden = $("budget-field").hidden = true;
  $("submit").hidden = false;
}

async function updateRouting() {
  const purpose = $("route-purpose").value;
  flow.routeRequest?.abort(); flow.route = null;
  clearRunView();
  if (!purpose) {
    resetRouting();
    chosenModels = new Set(flow.manualModels || defaultModels);
    renderModelChoices(); return;
  }
  if (!flow.routeRequest) flow.manualModels = [...chosenModels];
  const controller = new AbortController();
  flow.routeRequest = controller;
  $("endpoint-field").hidden = purpose !== "measurements";
  $("budget-field").hidden = purpose === "measurements";
  $("submit").hidden = true;
  chosenModels = new Set(); renderModelChoices();
  const root = $("route-summary");
  root.textContent = "입력과 실행 조건을 확인하고 있습니다…";
  const args = {...draftPair(), purpose};
  if (purpose === "measurements" && $("route-endpoint").value) args.endpoint = $("route-endpoint").value;
  if (purpose !== "measurements" && $("route-budget").value) args.budget_seconds = Number($("route-budget").value);
  try {
    const headers = {"Content-Type":"application/json"};
    if (flow.profileToken) headers["X-Profile-Token"] = flow.profileToken;
    let routeToken;
    const route = await api("/api/route", {method:"POST", headers, body:JSON.stringify(args), signal:controller.signal},
      response => { routeToken = response.headers.get("X-Route-Token"); });
    if (controller.signal.aborted) return;
    if (route.status !== "success") throw new Error(route.error.message);
    flow.route = route; flow.routeToken = routeToken; chosenModels = new Set(route.selected_models); renderModelChoices();
    root.replaceChildren(element("p", route.reason));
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
      const row = element("p", undefined, "field-hint");
      const checks = flow.profile?.models?.[id]?.checks || [];
      const issues = [...checks.filter(c => c.status === "fail").map(c => profileRules[c.rule] || c.rule),
        ...a.warnings.map(rule => profileRules[rule] || rule)];
      const training = a.training?.supervised;
      if (a.candidate && training?.pair_context === "seen_pair") issues.push("학습에 동일 쌍 관측");
      if (a.candidate && a.applicability === "review_input_or_domain") issues.push("입력·학습 범위 검토 필요");
      if (a.candidate && a.applicability === "domain_unassessed") issues.push("학습 범위 미평가");
      row.append(element("strong", (modelMethods[id]?.name || id) + " · "),
        document.createTextNode([...a.reasons, ...issues].join(" · "))); root.append(row);
    }
    root.append(element("p", "학습 분포 이탈 미평가 · 예측 구간 미보정", "field-hint"));
    if (route.action === "execute") $("submit").hidden = false;
    else {
      const lookup = route.action === "lookup_evidence";
      const button = element("button", lookup ? "공개 DB 근거 조회" : "입력 근거 보기", "secondary-button"); button.type = "button";
      button.addEventListener("click", async () => {
        goToStage("input");
        const profile = lookup ? await loadDraftProfile(true) : flow.profile;
        if (profile && profile === flow.profile && flow.stage === "input" && !document.querySelector("dialog[open]"))
          openProfileSnapshot(profile, null, "evidence");
      }); root.append(button);
    }
  } catch (error) { if (!controller.signal.aborted) root.textContent = "추천 계획 조회 실패 · " + error.message; }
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
  $("next-models").hidden = !ready;
  $("refresh-public-evidence").disabled = !profile?.pair_id || !!flow.request;
  $("preview-profile").hidden = !ready;
  if (!ready) return;
  link.href = profileJsonUrl(profile);
  for (const button of body.querySelectorAll("[data-profile-view]")) {
    const view = button.dataset.profileView;
    button.disabled = view === "evidence" ? !Object.keys(profile.models || {}).length : !profile[view];
  }
}

function openProfileSnapshot(profile, complexUrl, selectedView = "compound") {
  openModal("입력 프로파일", []);
  $("info-modal").classList.add("profile-modal");
  const url = profileJsonUrl(profile);
  const link = profileLink("전체 프로파일 JSON 저장", url, "input-profile.json");
  $("info-modal").addEventListener("close", () => URL.revokeObjectURL(url), {once:true});
  renderInputProfile($("modal-body"), profile, {complexUrl, selectedView});
  $("modal-body").append(link);
}

function initWorkflow() {
  for (const button of $("draft-profile").querySelectorAll("[data-profile-view]")) {
    button.addEventListener("click", () => {
      if (flow.profile) openProfileSnapshot(flow.profile, null, button.dataset.profileView);
    });
  }
  $("refresh-public-evidence").addEventListener("click", () => loadDraftProfile(true));
  for (const id of ["route-purpose", "route-budget", "route-endpoint"]) $(id).addEventListener("change", updateRouting);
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
    diagram.setAttribute("purpose", $("route-purpose").value);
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
