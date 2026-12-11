"use strict";

const $ = (id) => document.getElementById(id);
const projectId = location.pathname.split("/")[2];
const isArchive = projectId === "legacy";
const projectApi = "/api/projects/" + encodeURIComponent(projectId);
const projectRuns = projectApi + "/runs";
const draftKey = "dti-project-input:" + projectId;
const entryParams = new URLSearchParams(location.search);
const linkedRun = entryParams.get("run");
let resumeOnHistory = !isArchive && !linkedRun && !entryParams.has("example");
const state = {selected: null, submitted: null, busy: false, polling: false, signature: "", historySignature: "", includeRelated: false};
const exampleLibrary = new Map();
const modelCatalog = new Map();
const defaultModels = ["CNN_CNN_BindingDB", "MPNN_CNN_BindingDB"];
let chosenModels = new Set(defaultModels);
let modelCatalogSignature = "";
const sourceNames = {web: "웹", agent: "에이전트", mcp: "MCP", cli: "CLI", python: "Python"};
const statusNames = {queued: "대기 중", running: "실행 중", success: "완료", partial: "일부 완료", error: "실패"};
const modelLabels = {CNN_CNN_BindingDB: "CNN · 서열 DTA", MPNN_CNN_BindingDB: "MPNN · 약물 그래프 DTA", ConPLex_v1_BindingDB: "ConPLex · DTI 점수", Boltz2: "Boltz-2 · 3D 구조·affinity"};
const modelMethods = {
  CASTER_DTA: {id:"method-caster", name:"CASTER-DTA", category:"구조 기반 DTA", drug:"약물 2D 그래프",
    diagram:[["graph","약물 그래프 · 표적 사슬"],["merge","3D 잔기 그래프와 결합"],["score","예측 pKd"]],
    protein:"실험 구조의 주사슬 좌표", structure:"등록된 표적 사슬", output:"예측 pKd",
    explanation:"약물의 2D 그래프와 실험 구조에서 관측한 단백질 잔기의 3D 그래프로 해리상수의 음의 상용로그를 예측합니다.",
    limit:"실험 구성체의 관측된 잔기를 사용합니다. 결합 자세를 생성하지 않습니다.", source:"https://github.com/rachitk/caster-dta"},
  RFScore: {id:"method-rfscore", name:"RF-Score v1", category:"도킹 자세 재점수화", drug:"저장된 리간드 자세",
    diagram:[["pose","저장된 도킹 자세"],["pocket","수용체와 원자 접촉 계산"],["score","자세별 예측 pK"]],
    protein:"도킹 당시 수용체", structure:"수용체–리간드 좌표", output:"자세별 예측 pK · 순위",
    explanation:"각 자세에서 12 Å 이내의 원소별 접촉을 세고 PDBbind 실험 자료로 학습한 랜덤 포리스트로 점수화합니다.",
    limit:"여러 실험 지표로 학습한 점수이며 모든 자세의 원래 도킹 점수도 보존합니다.", source:"https://github.com/oddt/oddt"},
  Vina: {id:"method-vina", name:"AutoDock Vina", category:"포켓 도킹", drug:"리간드 3D",
    diagram:[["pocket","리간드 · 수용체 포켓"],["search","결합 자세 탐색"],["pose","후보 자세 · 도킹 에너지"]],
    protein:"준비된 수용체", structure:"등록된 포켓 내 자세 탐색", output:"도킹 에너지 · kcal/mol",
    explanation:"수용체를 고정하고 포켓 안에서 리간드 자세를 탐색합니다. 첫 자세의 Vina 점수와 후보 좌표를 보관합니다.",
    limit:"도킹 에너지는 실험 결합 자유에너지나 IC50로 환산할 수 없습니다.", source:"https://vina.scripps.edu/"},
  GNINA: {id:"method-gnina", name:"GNINA", category:"CNN 재점수화 도킹", drug:"리간드 3D",
    diagram:[["pocket","리간드 · 수용체 포켓"],["score","도킹 후 CNN 자세 평가"],["pose","선택 자세 · CNNaffinity"]],
    protein:"준비된 수용체", structure:"포켓 도킹 후 CNN 평가", output:"CNNaffinity · CNNscore · 도킹 에너지",
    explanation:"도킹 후 CNNscore로 자세를 정렬하고 첫 자세의 CNNaffinity를 친화도 예측 점수로 보관합니다.",
    limit:"CNNscore는 자세 평가에 쓰입니다. CNNaffinity의 실험 지표와 보정은 별도로 검토해야 합니다.", source:"https://github.com/gnina/gnina"},
  CNN_CNN_BindingDB: {
    id: "method-cnn", name: "CNN_CNN", category: "서열 패턴 학습",
    diagram:[["pair","SMILES · 단백질 서열"],["merge","두 CNN의 특징 결합"],["score","로그 친화도 점수"]],
    drug: "SMILES 문자열 → 1D CNN", protein: "아미노산 서열 → 1D CNN", structure: "사용하지 않음",
    output: "로그 친화도 점수 · 정확한 예측 대상 미확인",
    explanation: "약물과 단백질을 각각 1차원 CNN으로 읽어 짧은 구간의 패턴을 추출합니다. 두 특징 벡터를 합쳐 친화도 점수 하나를 예측합니다. 이름의 앞 CNN은 약물, 뒤 CNN은 단백질 인코더이며 BindingDB는 학습 데이터의 출처입니다.",
    limit: "실제 결합 포즈나 원자 사이의 3D 거리를 계산하지 않습니다. 현재 출력은 upstream_log_affinity로 보존하며, pKd·IC50·nM로 단정하거나 환산하지 않습니다.",
    source: "https://github.com/kexinhuang12345/DeepPurpose/blob/master/DeepPurpose/encoders.py",
  },
  MPNN_CNN_BindingDB: {
    id: "method-mpnn", name: "MPNN_CNN", category: "약물 2D 그래프 학습",
    diagram:[["graph","분자 그래프 · 단백질 서열"],["merge","MPNN과 CNN 특징 결합"],["score","로그 친화도 점수"]],
    drug: "원자·결합 그래프 → MPNN", protein: "아미노산 서열 → 1D CNN", structure: "사용하지 않음",
    output: "로그 친화도 점수 · 정확한 예측 대상 미확인",
    explanation: "SMILES를 원자가 점, 화학결합이 선인 2D 그래프로 자동 변환합니다. MPNN(메시지 전달 신경망)이 연결된 주변 원자·결합 정보를 반복해서 모아 분자 특징을 만들고, 단백질 CNN의 특징과 합쳐 친화도 점수를 예측합니다.",
    limit: "그래프는 약물의 2D 연결 구조를 뜻합니다. 단백질 3D 그래프나 복합체 포즈를 사용하지 않으며, 현재 체크포인트의 정확한 예측 대상과 변환식은 추가 확인이 필요합니다.",
    source: "https://github.com/kexinhuang12345/DeepPurpose/blob/master/DeepPurpose/encoders.py#L222",
  },
  ConPLex_v1_BindingDB: {
    id: "method-conplex", name: "ConPLex", category: "단백질 언어모델 · 대조학습",
    diagram:[["pair","화합물 · 단백질 서열"],["vectors","분자 지문과 서열의 벡터 비교"],["score","상호작용 유사도"]],
    drug: "Morgan 분자 지문", protein: "ProtBert 언어모델", structure: "사용하지 않음",
    output: "코사인 유사도 · DTI 상호작용 점수",
    explanation: "약물은 부분구조를 기록한 Morgan fingerprint로, 단백질은 대량의 서열로 사전학습된 ProtBert의 특징 벡터로 표현합니다. 상호작용하는 약물·단백질의 표현이 공통 공간에서 가까워지도록 학습한 모델이며, 현재 구현은 두 벡터의 코사인 유사도를 출력합니다.",
    limit: "상호작용 점수는 IC50·Kd 같은 농도값이나 보정된 결합 확률이 아닙니다. 현재 Morgan 지문 설정은 입체화학을 구별하지 않으며 3D 결합 구조도 계산하지 않습니다.",
    source: "https://github.com/samsledje/ConPLex",
  },
  Boltz2: {
    id: "method-boltz2", name: "Boltz-2", category: "3D 복합체 구조 · affinity",
    diagram:[["pair","분자 결합 정보 · 서열"],["pose","복합체 구조 예측"],["score","3D 좌표 · 친화도 · 결합 확률"]],
    drug: "원자·결합 정보", protein: "단백질 서열 정보", structure: "복합체 3D 좌표 생성",
    output: "log10(IC50/µM) · binder 확률 · 복합체 구조",
    explanation: "Pairformer로 분자 구성요소 사이의 관계를 처리하고, 확산 모델로 원자의 3D 좌표를 생성합니다. 현재 파이프라인은 단백질–약물 복합체 구조를 예측한 뒤 affinity와 binder 확률을 계산합니다. SMILES와 서열에서 시작하므로 PDB를 따로 준비할 필요가 없습니다.",
    limit: "현재 앱은 유사 서열을 정렬한 MSA 없이 단일 서열로 실행합니다. 구조 생성에 시간이 걸리며 IC50는 실험값이 아닌 모델 예측입니다. Binder 확률과 구조 confidence는 affinity 예측 구간과 별개입니다.",
    source: "https://github.com/jwohlwend/boltz/blob/main/docs/prediction.md",
  },
};
const fixes = {
  POCKET_STRUCTURE_REQUIRED: ["도킹용 실험 구조가 필요합니다.", "표적 서열과 일치하는 구조 파일, 사슬, 참조 리간드를 지정해 포켓을 등록하세요."],
  POCKET_SITE_REQUIRED: ["사용할 결합 부위를 확인해야 합니다.", "실험 구조의 사슬과 참조 리간드를 지정해 포켓을 등록하세요."],
  POCKET_LOOKUP_FAILED: ["공개 구조 조회에 실패했습니다.", "네트워크 연결을 확인하고 도킹 경로를 다시 실행하세요."],
  POCKET_NOT_READY: ["실행 당시 도킹할 포켓이 준비되지 않았습니다.", "이 단백질 서열에 맞는 수용체와 탐색 영역을 등록한 뒤 입력을 다시 분석하세요."],
  INVALID_POCKET: ["등록된 도킹 포켓을 읽을 수 없습니다.", "수용체 파일과 pocket.json의 좌표·해시를 확인하고 다시 분석하세요."],
  UNSUPPORTED_PLATFORM: ["현재 운영체제에서 지원하지 않는 엔진입니다.", "해당 엔진을 지원하는 환경에서 실행하거나 모델 선택을 변경하세요."],
  MODEL_NOT_READY: ["모델 가중치를 먼저 준비해 주세요.", "파이프라인 선택 화면의 ‘실행 환경’에서 체크포인트 설치 명령을 확인하세요."],
  MODEL_INTEGRITY_ERROR: ["모델 파일 검증에 실패했습니다.", "체크포인트 파일과 manifest의 해시를 확인해 주세요."],
  INVALID_SMILES: ["SMILES를 해석할 수 없습니다.", "분자 표기와 괄호, 고리 번호를 확인한 뒤 다시 실행해 주세요."],
  UNSUPPORTED_SEQUENCE: ["지원하지 않는 서열 형식입니다.", "FASTA 헤더를 제거하고 표준 아미노산 20종으로 된 단일 서열을 입력해 주세요."],
  UNSUPPORTED_SMILES_TOKEN: ["이 모델이 지원하지 않는 SMILES 표기입니다.", "입체화학 기호 등을 자동으로 제거하지 않습니다. 해당 표기를 지원하는 모델이 필요합니다."],
  INPUT_TOO_LONG: ["모델의 입력 크기를 초과했습니다.", "모델별 입력 제한을 확인해 주세요. 분자나 단백질을 자동으로 절단하지 않습니다."],
  GRAPH_ENCODING_FAILED: ["약물 그래프 변환에 실패했습니다.", "그래프 특징을 확인할 수 없어 이 모델의 예측을 중단했습니다."],
  UNSUPPORTED_MOLECULE: ["지원하지 않는 분자 형식입니다.", "염이나 여러 분자 조각, 와일드카드 원자는 현재 어댑터에서 지원하지 않습니다."],
  DEVICE_UNAVAILABLE: ["이 모델의 실행 환경에서 선택한 장치를 사용할 수 없습니다.", "실행 장치를 ‘자동’으로 바꾸어 다시 실행하세요. CNN·MPNN·ConPLex는 CPU, Boltz-2는 GPU를 사용합니다. GPU 강제 실행에는 각 모델 환경의 CUDA 지원이 필요합니다."],
  INFERENCE_TIMEOUT: ["모델 실행 시간 제한에 도달했습니다.", "모델별 로그에서 진행 상태와 입력 크기, 실행 장치를 확인해 주세요."],
  RUNTIME_NOT_READY: ["모델 실행 환경이 준비되지 않았습니다.", "파이프라인 선택 화면의 ‘실행 환경’에서 설치 안내를 확인하세요."],
  DEPENDENCY_MISSING: ["모델 실행에 필요한 환경이 없습니다.", "파이프라인 선택 화면의 ‘실행 환경’에서 해당 모델의 설치 안내를 확인하세요."],
};

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
// Native dialogs keep keyboard focus inside the explanation and restore it on close.
function openModal(title, nodes) {
  const dialog = $("info-modal");
  dialog.classList.remove("graph-modal", "profile-modal");
  $("modal-title").textContent = title;
  $("modal-body").replaceChildren(...nodes.map(node => node.cloneNode(true)));
  if (!dialog.open) dialog.showModal();
}
function modalAction(title, nodes, label = title) {
  const button = element("button", label, "modal-action");
  button.type = "button";
  button.setAttribute("aria-haspopup", "dialog");
  button.addEventListener("click", () => openModal(title, typeof nodes === "function" ? nodes() : nodes));
  return button;
}
function convertDisclosures(root = document) {
  for (const detail of root.querySelectorAll("details")) {
    const summary = detail.querySelector("summary");
    if (!summary) continue;
    const wrapper = element("div");
    for (const attr of detail.attributes) if (attr.name !== "open") wrapper.setAttribute(attr.name, attr.value);
    wrapper.classList.add("modal-disclosure");
    // Keep source content addressable for the example picker without displaying it inline.
    const content = element("div"); content.hidden = true;
    content.append(...[...detail.childNodes].filter(node => node !== summary));
    wrapper.append(modalAction(summary.textContent, () => [...content.childNodes]));
    wrapper.append(content);
    detail.replaceWith(wrapper);
  }
}
function scoreReading(prediction, {fullPrecision = false} = {}) {
  const reading = element("span", undefined, "score-reading");
  if (!Number.isFinite(prediction.raw_value)) {
    reading.textContent = "값 없음";
    return reading;
  }
  const value = fullPrecision ? String(prediction.raw_value) : prediction.raw_value.toFixed(4);
  reading.append(element("span", value), " ", element("small", scoreMeaning(prediction).unit));
  const concentration = predictedConcentration(prediction);
  if (concentration) reading.append(" ", element("small", concentration, "score-conversion"));
  return reading;
}
function methodLink(model, label) {
  const method = modelMethods[model];
  if (!method) return null;
  const link = element("a", label, "method-link");
  link.href = `#${method.id}`;
  link.addEventListener("click", (event) => {
    event.preventDefault();
    const detail = $(method.id);
    detail.querySelector("button").click();
  });
  return link;
}
function renderMethods() {
  const table = $("methods-table-body"), explanations = $("methods-explanations");
  table.replaceChildren(); explanations.replaceChildren();
  for (const [model, method] of Object.entries(modelMethods)) {
    const row = element("tr"), name = element("th"); name.scope = "row";
    name.append(methodLink(model, method.name), element("small", method.category));
    row.append(name);
    for (const value of [method.drug, method.protein, method.structure, method.output]) row.append(element("td", value));
    table.append(row);
    const detail = element("details", undefined, "method-explanation"); detail.id = method.id; detail.tabIndex = -1;
    detail.append(element("summary", `${method.name} · 방법 자세히`), element("p", method.explanation), element("p", method.limit, "method-limit"));
    const source = element("a", "공식 문서·구현 ↗", "method-link");
    source.href = method.source; source.target = "_blank"; source.rel = "noopener noreferrer";
    detail.append(source); explanations.append(detail);
    if (location.hash === `#${method.id}`) detail.open = true;
  }
}
function time(value) { return new Date(value).toLocaleTimeString("ko-KR", {hour12: false}); }
function eventVisual(name) {
  if (name === "final.decided") return {tone:"completed", icon:"M5 12l4 4L19 6", label:"판정 완료"};
  if (name === "final.input_prepared") return {tone:"loaded", icon:"M5 12l4 4L19 6", label:"근거 준비"};
  if (name === "outputs.harmonized") return {tone:"completed", icon:"M5 12l4 4L19 6", label:"출력 정리"};
  if (name === "route.selected") return {tone: "completed", icon: "M5 12l4 4L19 6", label: "모델 추천"};
  if (name.endsWith("failed")) return {tone: "failed", icon: "M6 6l12 12M18 6L6 18", label: "실패"};
  if (name.endsWith("partial")) return {tone: "partial", icon: "M12 8v5m0 3h.01M12 3L2 21h20Z", label: "일부 완료"};
  if (name.endsWith("completed")) return {tone: "completed", icon: "M5 12l4 4L19 6", label: "완료"};
  if (name.endsWith("started")) return {tone: "started", icon: "M8 5l11 7-11 7Z", label: "시작"};
  if (name === "skill.loaded") return {tone: "loaded", icon: "M4 4h6l2 2 2-2h6v15h-6l-2 2-2-2H4ZM12 6v15", label: "스킬 로드"};
  return {tone: "received", icon: "M12 3v12m-5-5 5 5 5-5M4 15v6h16v-6", label: "요청 접수"};
}
function eventIcon(visual) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const [key, value] of Object.entries({viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": "1.8", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true", class: "event-icon"})) svg.setAttribute(key, value);
  const path = document.createElementNS(svg.namespaceURI, "path"); path.setAttribute("d", visual.icon); svg.append(path);
  return svg;
}
function renderTraceSummary(run) {
  const route = document.querySelector(".trace-route"); route.replaceChildren();
  document.querySelector(".trace-panel .section-heading").insertBefore(route, $("download-events"));
  route.classList.add("trace-progress"); route.setAttribute("aria-label", "실행 단계별 상태");
  const steps = [["요청", "request"], ...(run.use_skill ? [["스킬", "skill"]] : []), ["예측 도구", "tool"], ["결과", "run"]];
  if (run.events.some(e => e.component === "profiler")) steps.splice(steps.length - 2, 0, ["입력 검사", "profile"]);
  if (run.events.some(e => e.component === "final_agent")) steps.push(["최종 판정", "final"]);
  for (const [label, prefix] of steps) {
    const events = run.events.filter(event => event.event.startsWith(`${prefix}.`));
    const last = events.at(-1);
    const visual = last ? eventVisual(last.event) : {tone: "waiting", icon: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", label: "대기"};
    const step = element("span", undefined, `trace-step tone-${visual.tone}`);
    step.append(eventIcon(visual), element("span", `${label} · ${visual.label}`)); route.append(step);
  }
  const graphButton = element("button", `${sourceNames[run.source] || run.source} → 호출 그래프`, "call-graph-button");
  graphButton.type = "button"; graphButton.setAttribute("aria-haspopup", "dialog");
  graphButton.addEventListener("click", () => showCallGraph(run)); route.append(graphButton);
}
let graphEvidence = new Map();
let graphEdges = [];
window.addEventListener("resize", () => drawCallEdges(graphEdges));
function runLabel(run) {
  const request = run.request || {};
  const smiles = typeof request.smiles === "string" ? request.smiles.trim() : "";
  const protein = typeof request.protein_sequence === "string" ? request.protein_sequence.replace(/\s/g, "").toUpperCase() : "";
  const example = [...exampleLibrary.values()].find(item => item.input.smiles === smiles && item.input.protein_sequence.replace(/\s/g, "").toUpperCase() === protein);
  return example ? example.label : `직접 입력${protein ? ` · ${protein.length} aa` : ""}`;
}
function requestedModelNames(run) {
  const request = run.request || {};
  const names = Array.isArray(request.models) ? request.models : [request.model ?? request.models ?? "CNN_CNN_BindingDB"];
  return names.filter(name => typeof name === "string");
}
function showCallGraph(run) {
  const graph = element("div", undefined, "call-graph");
  const viewport = element("div", undefined, "call-graph-viewport");
  viewport.tabIndex = 0; viewport.setAttribute("role", "region"); viewport.setAttribute("aria-label", "호출 관계 그래프 · 가로로 이동할 수 있습니다");
  const canvas = element("div", undefined, "call-graph-canvas");
  const evidence = new Map(), edges = [];
  const hasHarmonizer = run.events.some(event => event.event === "outputs.harmonized");
  if (hasHarmonizer) canvas.classList.add("has-harmonizer");
  const columns = Array.from({length: hasHarmonizer ? 6 : 5}, () => element("div", undefined, "call-column"));
  const waiting = {tone: "waiting", icon: "M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0", label: "미호출"};
  function node(id, column, title, role, events, extra = "", status) {
    const last = events.at(-1), visual = status || (last ? eventVisual(last.event) : waiting);
    const button = element("button", undefined, `call-node tone-${visual.tone}`);
    button.type = "button"; button.dataset.graphNode = id; button.setAttribute("aria-pressed", "false");
    button.append(element("small", role), element("strong", title));
    const stateLabel = element("span", undefined, "call-node-state"); stateLabel.append(eventIcon(visual), element("span", visual.label)); button.append(stateLabel);
    if (extra) button.append(element("small", extra));
    button.setAttribute("aria-label", `${title} · ${role} · ${visual.label} · 관련 로그 보기`);
    evidence.set(id, {title, role, events, extra}); columns[column].append(button);
  }
  const matching = prefix => run.events.filter(event => event.event.startsWith(`${prefix}.`));
  const requests = matching("request"), tools = matching("tool"), skill = matching("skill");
  node("source", 0, sourceNames[run.source] || run.source, "요청자", requests);
  node("workflow", 1, "로컬 워크플로", "실행 조율", run.events.filter(event => /^(request|workflow|run)\./.test(event.event)));
  edges.push(["source", "workflow", requests.length ? "요청" : "요청 경로", !requests.length]);
  if (skill.length) {
    node("skill", 1, "predict-dta", "참조 지침", skill);
    edges.push(["workflow", "skill", "문서 로드", true]);
  }
  node("tool", 2, "predict_dta", "실행 도구", tools);
  if (matching("route").length) {
    node("router", 2, "모델 라우터", "모델 선택", matching("route"));
    edges.push(["workflow", "router", "추천 계획 사용", false]);
  }
  if (matching("profile").length) {
    node("profile", 2, "입력 프로파일", "입력 검사", matching("profile"));
    edges.push(["workflow", "profile", "프로파일 생성", false]);
  }
  edges.push(["workflow", "tool", tools.length ? "호출" : "호출 전", !tools.length]);
  const requested = requestedModelNames(run);
  const names = [...new Set([...requested, ...matching("model").map(event => event.details?.model).filter(Boolean)])];
  for (const [index, name] of names.entries()) {
    const events = matching("model").filter(event => event.details?.model === name);
    node(`model-${index}`, 3, modelMethods[name]?.name || name, "모델 · 순차 실행", events, events.at(-1)?.details?.elapsed_seconds != null ? `${events.at(-1).details.elapsed_seconds.toFixed(2)}초` : "");
    edges.push(["tool", `model-${index}`, events.length ? "모델 호출" : "선택됨 · 미호출", !events.length]);
    edges.push([`model-${index}`, hasHarmonizer ? "harmonizer" : "result", "출력", !events.some(event => /\.(completed|failed)$/.test(event.event))]);
  }
  if (hasHarmonizer) {
    node("harmonizer", 4, "출력 정리", "근거 비교", matching("outputs"));
    edges.push(["workflow","harmonizer","호출",false],["harmonizer","result","근거 저장",false]);
    if (matching("profile").length) edges.push(["profile","harmonizer","실험 기록",false]);
  }
  node("result", columns.length - 1, "예측 결과", "결과", matching("run"), run.result?.summary ? `${run.result.summary.succeeded}개 성공 · ${run.result.summary.failed}개 실패` : "", run.result ? undefined : {...waiting, label: "결과 대기"});
  if (matching("final").length) {
    node("judge", columns.length - 1, "최종 판정 에이전트", "결합 판정", matching("final"));
    edges.push([hasHarmonizer ? "harmonizer" : "result", "judge", "판정 입력", false]);
  }
  canvas.append(...columns); viewport.append(canvas);
  const legend = element("div", undefined, "graph-legend");
  legend.append(element("span", "호출", "legend-call"), element("span", "참조·대기", "legend-reference"), element("span", "모델은 순차 실행"));
  graph.append(element("p", `${runLabel(run)} · ${date(run.created_at)} · 모델 ${names.length}개 · ${statusNames[run.status] || run.status}`, "graph-meta"), viewport,
    legend, element("p", "노드를 선택하면 상세 로그를 볼 수 있습니다.", "graph-intro"), element("div", undefined, "graph-evidence"));
  graphEvidence = evidence;
  graphEdges = edges;
  openModal("호출 흐름", [graph]);
  $("info-modal").classList.add("graph-modal");
  requestAnimationFrame(() => drawCallEdges(edges));
  setTimeout(() => { if (graphEdges === edges) drawCallEdges(edges); }, 260);
}
function drawCallEdges(edges) {
  const canvas = document.querySelector("#modal-body .call-graph-canvas"); if (!canvas) return;
  canvas.querySelector("svg.call-edges")?.remove();
  const rect = canvas.getBoundingClientRect();
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "call-edges"); svg.setAttribute("aria-hidden", "true"); svg.setAttribute("viewBox", `0 0 ${rect.width} ${rect.height}`);
  for (const [from, to, label, dashed] of edges) {
    const a = canvas.querySelector(`[data-graph-node="${from}"]`).getBoundingClientRect();
    const b = canvas.querySelector(`[data-graph-node="${to}"]`).getBoundingClientRect();
    const vertical = from === "workflow" && to === "skill";
    const x1 = (vertical ? a.left + a.width / 2 : a.right) - rect.left, y1 = (vertical ? a.bottom : a.top + a.height / 2) - rect.top;
    const x2 = (vertical ? b.left + b.width / 2 : b.left) - rect.left, y2 = (vertical ? b.top : b.top + b.height / 2) - rect.top;
    const path = document.createElementNS(svg.namespaceURI, "path");
    path.setAttribute("d", vertical ? `M${x1},${y1}V${y2}` : `M${x1},${y1}H${(x1+x2)/2}V${y2}H${x2}`);
    path.setAttribute("class", dashed ? "planned-edge" : "recorded-edge");
    const title = document.createElementNS(svg.namespaceURI, "title"); title.textContent = label; path.append(title); svg.append(path);
    const arrow = document.createElementNS(svg.namespaceURI, "path");
    arrow.setAttribute("d", vertical ? `M${x2-3},${y2-5}l3 5 3-5` : `M${x2-5},${y2-3}l5 3-5 3`); svg.append(arrow);
  }
  canvas.prepend(svg);
}
function date(value) { return new Date(value).toLocaleString("ko-KR", {month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hour12: false}); }
async function api(path, options, onResponse) {
  const response = await fetch(path, options);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  onResponse?.(response);
  return data;
}

const profileRules = {
  prepared_pocket:"서열에 맞는 포켓", target_structure:"서열에 맞는 실험 구조",
  protein_residues: "서열 길이", smiles_characters: "SMILES 길이", unsupported_smiles_tokens: "지원하지 않는 문자",
  atoms: "원자 수", directed_bond_slots: "방향성 결합 슬롯", neighbors: "원자당 최대 이웃 수",
  heavy_atoms: "중원자 수", atoms_after_remove_hs: "수소 제거 후 원자 수", recommended_ligand_atoms: "권장 원자 수",
};
function profileModelNodes(profile) {
  const nodes = [];
  const models = Object.entries(profile.models || {});
  if (models.length) {
    const list = element("ul", undefined, "profile-models");
    for (const [id, model] of models) {
      const issues = [...(model.checks || []), ...(model.warnings || [])];
      const detail = issues.map(check => {
        if (check.rule === "chirality_blind_fingerprint") return "분자 지문이 입체화학을 구별하지 않음";
        const value = Array.isArray(check.observed) ? (check.observed.join(" ") || "없음") : check.observed ?? "미등록";
        return (profileRules[check.rule] || check.rule) + " " + value + (check.maximum != null ? " / 상한 " + check.maximum : "");
      });
      const row = element("li");
      row.append(element("strong", modelLabels[id] || modelMethods[id]?.name || id),
        element("span", {pass:"통과", warn:"주의", fail:"입력 미지원"}[model.status] || "미확인", "check-state " + model.status));
      if (modelMethods[id]?.output) row.append(element("div", "예측 항목 · " + modelMethods[id].output));
      if (detail.length) row.append(element("div", detail.join(" · ")));
      const stages = {supervised: "지도학습", protein_pretraining: "단백질 사전학습", structure_training: "구조 학습"};
      const overlap = {seen: "관측", not_seen: "미관측", unknown: "미확인"};
      for (const [stage, audit] of Object.entries(model.training || {})) {
        if (audit.lookup_status === "queried") {
          row.append(element("div", stages[stage] + " 목록 · 분자 " + overlap[audit.overlap.compound] +
            " · 단백질 " + overlap[audit.overlap.protein] + " · 쌍 " + overlap[audit.overlap.pair], "field-hint"));
        }
      }
      list.append(row);
    }
    nodes.push(list);
    const stages = models.flatMap(([, model]) => Object.values(model.training || {}));
    const checked = stages.filter(stage => stage.lookup_status === "queried").length;
    const failed = stages.filter(stage => stage.lookup_status === "failed").length;
    nodes.push(element("p", (checked ? "학습 목록 " + checked + "건 대조 완료." : "대조한 학습 목록 없음.") +
      (failed ? " 목록 조회 실패 " + failed + "건." : "") + " 학습 분포 이탈 여부는 미평가입니다.", "field-hint"));
  }
  return nodes;
}
async function showProfile(path, options, complexUrl) {
  openModal("입력 프로파일", [element("p", "입력을 확인하고 있습니다…")]);
  const pending = $("modal-body").firstElementChild;
  try {
    const profile = await api(path, options);
    if (!pending.isConnected || !$("info-modal").open) return;
    openProfileSnapshot(profile, complexUrl);
  } catch (error) {
    if (pending.isConnected) pending.textContent = "프로파일을 열 수 없습니다. " + error.message;
  }
}
function countInputs() {
  const smilesLength = $("smiles").value.trim().length;
  const proteinLength = $("protein").value.replace(/\s/g, "").length;
  const selected = [...chosenModels].map(name => modelCatalog.get(name)).filter(Boolean);
  const smilesLimits = selected.map(item => item.limits?.smiles_characters).filter(Number.isFinite);
  const proteinLimits = selected.map(item => item.limits?.protein_residues).filter(Number.isFinite);
  $("smiles-count").textContent = `${smilesLength.toLocaleString()}자`;
  $("protein-count").textContent = `${proteinLength.toLocaleString()} aa`;
  $("smiles-count").classList.toggle("over-limit", smilesLimits.some(limit => smilesLength > limit));
  $("protein-count").classList.toggle("over-limit", proteinLimits.some(limit => proteinLength > limit));
  $("smiles-hint").textContent = chosenModels.has("CNN_CNN_BindingDB")
    ? "단일 분자 · CNN은 최대 100자 및 일부 입체화학 표기 미지원 · 제한은 모델별로 검사"
    : "단일 분자 · 원본 SMILES를 유지하며 모델별 입력 제한을 검사합니다.";
  $("protein-hint").textContent = "FASTA 헤더 없이 입력 · 표준 아미노산 20종 · 모델별 길이 제한 적용";
  $("model-selection-count").textContent = `· ${selected.length}개 선택`;
  $("model-selection-hint").textContent = chosenModels.has("Boltz2")
    ? "Boltz-2를 포함해 선택한 모델만 순차 실행합니다. 구조 예측은 오래 걸릴 수 있습니다."
    : "선택한 모델만 순차 실행합니다. Boltz-2는 별도로 선택하세요.";
  describeDevice();
}
function describeDevice() {
  const selected = [...chosenModels].map(name => modelCatalog.get(name)).filter(Boolean);
  const defaults = selected.map(item => `${item.model.split("_")[0]}: ${item.default_device === "cuda" ? "GPU" : "CPU"}`).join(" · ");
  const device = $("device-selection").value;
  $("device-hint").textContent = device === "auto"
    ? `자동 실행 — ${defaults || "모델별 권장 장치"}`
    : device === "cuda"
      ? "선택한 모든 모델에 GPU를 강제합니다. GPU가 있어도 각 모델 실행 환경에 CUDA 지원이 필요합니다. 여러 모델 비교에는 ‘자동’을 권장합니다."
      : "선택한 모든 모델을 CPU로 실행합니다. Boltz-2 구조 예측은 매우 오래 걸릴 수 있습니다.";
}
function inputLimits(item) {
  const limits = item.limits || {};
  const parts = [];
  if (Number.isFinite(limits.smiles_characters)) parts.push(`SMILES ≤${limits.smiles_characters}자`);
  if (Number.isFinite(limits.atoms)) parts.push(`원자 ≤${limits.atoms}`);
  if (Number.isFinite(limits.heavy_atoms)) parts.push(`리간드 중원자 ≤${limits.heavy_atoms}`);
  if (Number.isFinite(limits.protein_residues)) parts.push(`단백질 ≤${limits.protein_residues.toLocaleString()} aa`);
  if (item.default_device) parts.push(`자동: ${item.default_device === "cuda" ? "GPU" : item.default_device.toUpperCase()}`);
  return parts.join(" · ");
}
function engineIssue(item) {
  const checkpoint = item.checkpoint;
  if (checkpoint?.status === "ready") return "";
  if (item.model === "GNINA" && checkpoint?.code === "UNSUPPORTED_PLATFORM")
    return "GNINA는 Linux x86-64 환경에서 실행할 수 있습니다.";
  return checkpoint?.message || fixes[checkpoint?.code]?.[0] || "모델 준비 상태를 확인하세요.";
}
function modelBlockReasons(item) {
  const issue = engineIssue(item);
  const reasons = issue ? [issue] : [];
  const profile = flow.profile?.models?.[item.model];
  if (profile?.eligible === false) {
    const failed = profile.checks.filter(check => check.status === "fail");
    for (const check of failed) {
      if (check.code === "POCKET_NOT_READY" && hasRoutedPipelines() &&
          (flow.plan?.routes || [flow.plan]).some(r => r?.prepare_pocket && r.selected_models.includes(item.model))) continue;
      if (Number.isFinite(check.maximum)) reasons.push(`${profileRules[check.rule] || check.rule} · 입력 ${check.observed}, 최대 ${check.maximum}`);
      else reasons.push(check.code === "POCKET_NOT_READY" ? check.description : fixes[check.code]?.[0] || check.description);
    }
  }
  if (["Vina","CASTER_DTA"].includes(item.model) && $("device-selection").value === "cuda")
    reasons.push((modelMethods[item.model]?.name || item.model) + "는 CPU에서 실행합니다. 실행 장치를 자동 또는 CPU로 선택하세요.");
  return reasons;
}
function renderModelChoices() {
  const list = $("model-selection"); list.replaceChildren();
  for (const item of modelCatalog.values()) {
    const row = element("label", undefined, "model-option");
    const checkbox = element("input"); checkbox.type = "checkbox"; checkbox.name = "models"; checkbox.value = item.model;
    checkbox.checked = chosenModels.has(item.model); checkbox.defaultChecked = defaultModels.includes(item.model);
    const reasons = modelBlockReasons(item);
    checkbox.disabled = reasons.length > 0 && !checkbox.checked;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) chosenModels.add(item.model); else chosenModels.delete(item.model);
      flow.manualModels = [...chosenModels];
      checkbox.disabled = reasons.length > 0 && !checkbox.checked;
      clearRunView(); countInputs(); renderPlan();
    });
    const text = element("span", undefined, "model-option-text");
    const heading = element("span", undefined, "model-option-heading");
    const ready = !reasons.length;
    heading.append(element("strong", modelMethods[item.model]?.name || item.display_name || item.model),
      element("span", ready ? (flow.profile?.status === "success" ? "실행 가능" : "설치됨") : "실행 불가", `model-availability ${ready ? "ready" : ""}`));
    text.append(heading, element("small", item.description || inputLimits(item)));
    for (const reason of reasons) text.append(element("small", reason, "model-unavailable"));
    row.append(checkbox, text);
    const card = element("div", undefined, "model-card");
    card.append(row);
    const method = modelMethods[item.model];
    if (method) {
      const guide = modalAction(method.name + " · 작동 원리", () => [
        moduleFlowFigure(method.diagram), element("p", method.explanation), methodLink(item.model, "방법과 해석 범위 자세히 ↗")
      ], "원리 보기");
      guide.setAttribute("aria-label", method.name + " 작동 원리 보기");
      card.append(guide);
    }
    list.append(card);
  }
  if (!modelCatalog.size) list.append(element("p", "사용 가능한 모델 목록이 없습니다.", "field-hint"));
  countInputs(); renderPlan();
}
function note(message, error = false) {
  $("form-note").textContent = message;
  $("form-note").classList.toggle("error", error);
}
function setBusy(busy) {
  state.busy = busy;
  renderPlan();
}
function setDownload(id, run, kind, enabled) {
  const link = $(id);
  link.hidden = !enabled;
  if (enabled) link.href = `${projectRuns}/${run.run_id}/download/${kind}`;
  else link.removeAttribute("href");
}
function renderModelResult(result, runId) {
  const box = element("section", undefined, "model-result");
  const heading = element("div", undefined, "model-result-heading");
  const model = result.requested_model || result.model?.model || "CNN_CNN_BindingDB";
  heading.append(element("strong", modelMethods[model]?.name || model),
    element("span", statusNames[result.status] || result.status, `pill ${result.status}`));
  box.append(heading);
  if (result.status === "error") {
    const code = result.error.code;
    const [title, resolution] = fixes[code] || ["예측을 완료하지 못했습니다.", "입력과 실행 환경을 확인한 뒤 다시 실행해 주세요."];
    const error = element("div", undefined, "error-result");
    error.append(element("code", code), element("h3", title), element("p", result.error.message), element("p", resolution, "resolution"));
    box.append(error);
    return box;
  }
  const prediction = result.prediction || {};
  const isInteractionScore = result.task === "DTI" || prediction.scale === "cosine_similarity" || result.requested_model === "ConPLex_v1_BindingDB";
  const reading = scoreReading(prediction);
  reading.classList.add("score");
  box.append(element("p", result.task === "structure_docking" ? scoreMeaning(prediction).name : isInteractionScore ? "약물–단백질 상호작용 점수" : "예측 친화도", "score-label"), reading);
  const facts = element("dl", undefined, "result-facts");
  const seconds = result.execution?.elapsed_seconds;
  const meaning = scoreMeaning(prediction);
  const explanation = element("div", undefined, "score-explanation");
  explanation.append(element("strong", meaning.name), scoreReading(prediction, {fullPrecision:true}), element("p", meaning.text),
    element("p", "예측 구간 미보정: 실제 오차를 검증해 만든 신뢰 범위를 아직 제공하지 않습니다. 점수는 실험 측정값이 아닙니다."), element("pre", JSON.stringify(prediction, null, 2)));
  const rows = [["점수 척도", meaning.name], ["예측 대상", meaning.endpoint],
    ["예측 구간", result.uncertainty?.status === "not_calibrated" ? "미보정 · 오차 범위 미제공" : result.uncertainty?.status || "미제공"],
    ["실행 장치", result.execution?.device || "미기록"],
    ["실행 시간", typeof seconds === "number" ? `${seconds.toFixed(2)} s` : "미기록"]];
  if (typeof prediction.higher_is_stronger === "boolean") rows.splice(2, 0, ["점수 방향", isInteractionScore
    ? "높을수록 상호작용 점수 큼"
    : prediction.higher_is_stronger ? "높을수록 강한 결합" : "낮을수록 강한 결합"]);
  const probability = prediction.binding_probability;
  if (typeof probability === "number" && Number.isFinite(probability)) rows.push(["모델의 binder 확률", `${(probability * 100).toFixed(2)}%`]);
  for (const [label, value] of rows) {
    const row = element("div"); row.append(element("dt", label), element("dd", value)); facts.append(row);
  }
  explanation.append(facts);
  if (modelMethods[model]) {
    const method = modelMethods[model];
    explanation.append(element("h3", "예측 방법"), element("p", method.explanation), element("p", method.limit));
  }
  if (isInteractionScore) explanation.append(element("p", "상호작용 점수이며 결합 확률이나 nM 값이 아닙니다.", "result-warning"));
  if (typeof probability === "number") explanation.append(element("p", "Binder 확률은 이 모델의 출력입니다. 이 프로젝트에서 독립적인 확률 보정을 검증하지 않았으며, affinity 예측 구간과 다릅니다.", "result-warning"));
  box.append(modalAction(`${modelMethods[model]?.name || model} · 점수 해석`, [explanation], "점수 해석"));
  box.append(element("span", `${result.execution?.device || "장치 미기록"} · ${typeof seconds === "number" ? `${seconds.toFixed(1)}초` : "시간 미기록"}`, "execution-inline"));
  const warnings = result.quality?.warnings || [];
  if (warnings.length) {
    const details = element("section", undefined, "result-details");
    details.append(element("h3", `해석·입력 주의점 (${warnings.length})`));
    const list = element("ul"); for (const warning of warnings) list.append(element("li", String(warning)));
    details.append(list); explanation.append(details);
  }
  const structure = result.quality?.structure_confidence || result.quality?.structural_confidence;
  if (structure) {
    const details = element("section", undefined, "result-details");
    details.append(element("h3", "구조 예측 품질"), element("p", "구조 confidence는 결합 확률이나 affinity의 예측 구간이 아닙니다."),
      element("pre", JSON.stringify(structure, null, 2)));
    explanation.append(details);
  }
  if (model === "Boltz2" && result.artifacts?.complex_cif) {
    const button = element("button", "복합체 3D 보기", "modal-action complex-action");
    button.type = "button"; button.setAttribute("aria-haspopup", "dialog");
    button.addEventListener("click", () => showRunComplex(runId));
    box.append(button);
  }
  if (result.artifacts?.docked_poses && ["Vina","GNINA"].includes(model)) {
    const pocket = result.quality?.pocket;
    if (pocket?.site) {
      box.append(element("span", "사용한 포켓 · " + pocket.site, "execution-inline"));
      const facts = [["결합 부위", pocket.site]];
      if (pocket.reference_ligand) facts.push(["참조 리간드", pocket.reference_ligand]);
      if (pocket.retained_metals?.length) facts.push(["보존한 금속", pocket.retained_metals.join(", ")]);
      if (pocket.center && pocket.size) facts.push(["검색 중심 (Å)", pocket.center.join(", ")],
        ["검색 상자 (Å)", pocket.size.join(" × ")]);
      explanation.append(profileFacts(facts));
    }
    const link = element("a", "도킹 자세 다운로드 · " + prediction.poses.length + "개", "method-link");
    link.href = projectRuns + "/" + runId + "/download/" + model.toLowerCase() + "-poses";
    box.append(link);
    if (!isArchive) {
      const button = element("button", "이 자세로 친화도 계산", "method-link pose-rescore");
      button.type = "button";
      button.addEventListener("click", async () => {
        if (button.disabled || state.busy || flow.run?.run_id !== runId) return;
        button.disabled = true;
        const {smiles, protein_sequence} = flow.run.request;
        try {
          const job = await api(projectRuns, {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({model:"RFScore", smiles, protein_sequence, pose_source:{run_id:runId, engine:model},
              judge_settings:flow.run.judge_settings})});
          if (flow.run?.run_id === runId) {
            const url = new URL(location.href);
            url.searchParams.set("run", job.run_id);
            history.pushState(null, "", url);
            await selectRun(job.run_id, {preferResult:true});
          }
          await poll();
        } catch (error) { button.textContent = "다시 시도 · " + error.message; }
        finally { button.disabled = false; }
      });
      box.append(button);
    }
  }
  if (result.task === "structure_dta" && result.quality?.structure) {
    const ref = result.quality.structure;
    box.append(element("p", `PDB ${ref.pdb_id} · ${ref.chain} 사슬 · 관측 잔기 ${ref.observed_backbones}개`, "structure-origin"));
  }
  if (result.task === "pose_rescoring" && result.pose_source) {
    const source = result.pose_source;
    const table = element("table", undefined, "methods-table pose-scores");
    const head = table.createTHead().insertRow();
    const originalGnina = source.engine === "GNINA";
    for (const label of ["원본 자세", originalGnina ? "GNINA CNNaffinity (pK)" : "Vina (kcal/mol)", "RF-Score (pK)", "순위"]) {
      const th = element("th", label); th.scope = "col"; head.append(th);
    }
    const body = table.createTBody();
    for (const pose of prediction.poses) {
      const tr = body.insertRow(), rank = prediction.ranked_source_poses.indexOf(pose.source_pose);
      const original = pose.source_scores[originalGnina ? "CNNaffinity" : "vina_energy"];
      for (const value of [pose.source_pose, original, pose.score?.toFixed(4) ?? pose.error?.message, rank < 0 ? "제외" : rank + 1])
        tr.insertCell().textContent = value;
    }
    const compare = modalAction("원본 자세별 친화도", [table], "자세별 점수 · " + prediction.poses.length + "개");
    compare.classList.add("pose-comparison"); box.append(compare);
    const link = element("a", source.engine + " 원본 도킹 실행", "method-link");
    link.href = location.pathname + "?" + new URLSearchParams({run:source.run_id});
    box.append(link);
  }
  return box;
}

function harmonizedAction(report, runId) {
  const panel = element("div", undefined, "score-explanation");
  const reasons = {prediction_failed:"모델 실행 실패", unverified_endpoint:"체크포인트 실험 지표 미확인",
    distinct_model_scale:"모델 고유 척도", invalid_value_or_qualifier:"값 또는 관계식 확인 필요",
    unsupported_endpoint_or_unit:"지표 또는 단위 확인 필요", assay_requires_review:"실험 대상·조건 검토 필요",
    no_quantitative_measurement:"정량 측정값 없음", pair_mismatch:"다른 입력 쌍", conversion_out_of_range:"변환 범위 초과"};
  function appendRow(row) {
    const raw = row.raw || {};
    const measured = row.kind === "measurement";
    const heading = measured ? raw.assay || raw.reference_id || "실험 기록" : row.source || "모델";
    const kind = measured ? "실험" : row.kind === "failure" ? "실패" : "예측";
    const original = measured ? [row.relation, raw.value, raw.unit] : [raw.raw_value, row.kind === "failure" ? raw.code : scoreMeaning(raw).unit];
    const value = typeof row.normalized_nM === "number" ? [row.relation, Number(row.normalized_nM.toPrecision(6)), "nM"].filter(x=>x!=null).join(" ") : null;
    const qualifier = {bound:"측정 한계값 · 정확한 오차 산출 보류", approximate:"근삿값"}[row.measurement_type];
    panel.append(element("strong", kind + " · " + heading), element("p", [row.endpoint, original.filter(x=>x!=null).join(" "),value && "환산 " + value, qualifier, reasons[row.reason]].filter(Boolean).join(" · ")));
    if (measured && row.source) panel.append(element("small", String(row.source)));
  }
  for (const [endpoint, group] of Object.entries(report.scale_groups)) {
    panel.append(element("h3", endpoint + " · " + group.unit));
    for (const index of [...group.measurements, ...group.predictions]) appendRow(report.rows[index]);
  }
  const separate = report.rows.filter(row => row.normalized_nM == null);
  if (separate.length) panel.append(element("h3","개별 점수·검토 항목"));
  separate.forEach(appendRow);
  const lookup = {not_queried:"미조회",unpublished:"미공개",matched:"기록 있음",no_match:"일치 기록 없음",failed:"조회 실패",unknown:"미기록"};
  panel.append(element("p","실험 조회 상태 · 공개 " + (lookup[report.assay_lookup.public] || report.assay_lookup.public) +
    " / 로컬 " + (lookup[report.assay_lookup.local] || report.assay_lookup.local)));
  if (runId) {
    const download = element("a","정리된 근거 JSON 저장","method-link");
    download.href = projectRuns + "/" + runId + "/download/harmonized";
    panel.append(download);
  }
  return modalAction(runId ? "실험값과 예측값 비교" : "측정 기록 상세", [panel]);
}
const modelRunSummaries = new Map();
function resetPairResults() {
  const panel = $("pair-results");
  panel.hidden = true;
  delete panel.dataset.key;
  $("pair-results-body").replaceChildren();
  $("pair-results-count").textContent = "";
  $("result-heading").textContent = "예측 결과";
}

function pairModelRow(row) {
  const name = modelMethods[row.model]?.name || row.model;
  const item = element("li");
  item.append(element("strong", name), element("span", statusNames[row.status] || row.status, "pill " + row.status));
  if (Number.isFinite(row.raw_value)) {
    const meaning = scoreMeaning(row);
    const score = modalAction(name + " · 점수 해석", [element("strong", meaning.name),
      scoreReading(row, {fullPrecision:true}), element("p", meaning.text)], "");
    score.append(scoreReading(row));
    score.setAttribute("aria-label", name + " " + score.textContent + " · 점수 해석");
    item.append(score);
  } else {
    item.append(element("span", fixes[row.error_code]?.[0] || row.error_code || "점수 없음", "muted"));
  }
  const link = element("a", date(row.created_at) + " · 원본 실행");
  link.href = location.pathname + "?" + new URLSearchParams({run:row.run_id});
  link.setAttribute("aria-label", name + " · " + link.textContent);
  item.append(link);
  return item;
}

async function loadPairResults(run) {
  if (!state.includeRelated || !run?.result || run.run_id !== state.selected) return;
  const finished = latestRuns.filter(r => ["success", "partial", "error"].includes(r.status)
    && JSON.stringify(r.final_task) === JSON.stringify(run.final_task));
  if (finished.length < 2) return;
  const panel = $("pair-results"), key = JSON.stringify([run.run_id, finished.map(r => r.run_id)]);
  if (panel.dataset.key === key) return;
  panel.dataset.key = key;
  try {
    modelRunSummaries.set(run.run_id, summarizeModelRun(run));
    const missing = finished.filter(r => !modelRunSummaries.has(r.run_id));
    for (let i = 0; i < missing.length; i += 4) {
      if (panel.dataset.key !== key) return;
      await Promise.all(missing.slice(i, i + 4).map(async r => {
        const record = await api(projectRuns + "/" + r.run_id);
        modelRunSummaries.set(r.run_id, summarizeModelRun(record));
      }));
    }
    if (panel.dataset.key !== key) return;
    const {runCount, models} = latestResultsForPair(modelRunSummaries.get(run.run_id), finished.map(r => modelRunSummaries.get(r.run_id)));
    if (runCount < 2) { resetPairResults(); panel.dataset.key = key; return; }
    const list = element("ul", undefined, "pair-models");
    list.append(...models.map(pairModelRow));
    const completed = models.filter(row => row.status === "success").length;
    const failed = models.filter(row => row.status === "error").length;
    $("pair-results-count").textContent = `실행 ${runCount}건 · 완료 ${completed} · 실패 ${failed}`;
    $("pair-results-body").replaceChildren(list);
    $("result-heading").textContent = "선택한 실행 상세";
    panel.hidden = false;
  } catch {
    if (panel.dataset.key !== key) return;
    const retry = element("button", "다시 불러오기", "modal-action");
    retry.type = "button";
    retry.addEventListener("click", () => { delete panel.dataset.key; loadPairResults(run); });
    $("pair-results-count").textContent = "";
    $("pair-results-body").replaceChildren(element("p", "이전 실행 결과를 불러오지 못했습니다."), retry);
    panel.hidden = false;
  }
}

function recordedRoutes(run) {
  return run.events.filter(event => event.event === "route.selected" && Object.hasOwn(DtaMethodMap.purposes, event.details?.purpose))
    .map(event => event.details);
}

function judgmentCitation(row) {
  if (row.pdb_id) return "PDB " + row.pdb_id + " · 사슬 " + row.chain + " · 리간드 " + row.ccd;
  if (!row.tool) {
    const aid = row.source.match(/\/aid\/(\d+)/i)?.[1];
    return `${aid ? "PubChem AID " + aid : "실험 측정"} · ${row.endpoint} ${row.relation} ${row.value} ${row.unit}`;
  }
  const specific = {vina_energy:"도킹 에너지", structure_iptm:"구조 신뢰도(ipTM)", CNNscore:"자세 점수", CNNaffinity:"예측 친화도", minimizedAffinity:"최소화 에너지"};
  const meaning = scoreMeaning({scale:row.metric});
  const label = specific[row.metric] || meaning.name;
  const unit = row.unit || (row.metric === "log10_IC50_uM" ? meaning.unit : "");
  return `${modelMethods[row.tool]?.name || row.tool} · ${label} ${Number(row.value.toPrecision(4))} ${unit}`.trim();
}

function renderJudgment(run) {
  const panel = $("judgment"), view = run.judgment;
  panel.replaceChildren();
  panel.hidden = !view || view.status === "unavailable";
  if (panel.hidden) return;
  const final = run.final_decision;
  if (!final?.decision.interaction) {
    const header = element("div", undefined, "section-heading");
    header.append(element("h2", "최종 결합 판정"));
    panel.append(header);
  }
  const docking = dockingEvidence(run.result);
  if (!final) {
    const active = ["queued","running"].includes(view.status);
    const labels = {queued:"Codex 판정 대기 중", running:"Codex가 근거를 검토하고 있습니다.", failed:"최종 판정 호출 실패", ready:"이 실행은 아직 최종 판정을 받지 않았습니다."};
    panel.append(element("strong", labels[view.status], "judgment-state"));
    if (view.message) panel.append(element("p", view.message));
    if (docking.length) panel.append(dockingSection(docking));
    if (!active) {
      const picker = document.createElement("codex-judge-picker");
      picker.value = run.judge_settings;
      panel.append(picker);
      const button = element("button", view.status === "failed" ? "Codex 판정 다시 요청" : "저장된 결과로 Codex 판정", "secondary-button");
      button.type = "button";
      button.addEventListener("click", async () => {
        button.disabled = true;
        try {
          const path = projectRuns + "/" + run.run_id;
          await api(path + "/judgment", {method:"POST", headers:{"Content-Type":"application/json"},
            body:JSON.stringify({judge_settings:picker.value})});
          const updated = await api(path);
          if (state.selected === run.run_id) showRun(updated);
        } catch (error) {
          button.disabled = false;
          if (state.selected === run.run_id) panel.append(element("p", error.message));
        }
      });
      panel.append(button);
    }
    return;
  }
  const assays = judgmentAssayGroups(view, run.result?.harmonized, final.decision);
  panel.append(judgmentSections(final.decision, view, assays));
  const outputs = element("div", undefined, "judgment-ledgers");
  outputs.append(moduleResultSection(run), assayResultSection(run, assays));
  panel.append(outputs);
  const footer = element("div", undefined, "judgment-footer");
  const judge = final.judge;
  const codexLabel = judge.source === "codex_cli" && ["Codex", judge.requested_model || "기본 모델",
    "추론 강도 " + (judge.reasoning_effort ? judgeEffortLabel(judge.reasoning_effort) : "모델 기본값")].join(" · ");
  footer.append(element("span", codexLabel || judge.model || (judge.source === "submitted" ? "제출된 판정" : "로컬 판정 모델")));
  const parent = run.events.find(e => e.event === "judgment.reused_predictions");
  if (parent) {
    const original = element("a", "예측을 가져온 원본 실행 ↗", "method-link");
    original.href = location.pathname + "?" + new URLSearchParams({run:parent.details.source_run});
    footer.append(original);
  }
  if (!final.decision.interaction?.assessments && !isArchive) {
    const upgrade = element("button", "저장된 결과로 상호작용 종합 판정", "secondary-button");
    upgrade.onclick = async () => {
      upgrade.disabled = true;
      try {
        const next = await api(projectRuns + "/" + run.run_id + "/judgment/upgrade",
          {method:"POST", headers:{"Content-Type":"application/json"}, body:"{}"});
        location.assign(location.pathname + "?" + new URLSearchParams({run:next.run_id}));
      } catch (error) {
        upgrade.disabled = false;
        footer.append(element("span", error.message));
      }
    };
    footer.append(upgrade);
  }
  for (const [kind, label] of [["final-input","전달한 근거"],["final-decision","판정 원본"]])
    footer.append(profileLink(label + " JSON", projectRuns + "/" + run.run_id + "/download/" + kind, kind + ".json"));
  panel.append(footer);
}

function showRun(run) {
  if (flow.run?.run_id === run.run_id && (flow.run.events.length > run.events.length || (flow.run.result && !run.result))) return;
  const elapsed = Math.max(0, Math.floor((Date.now() - new Date(run.started_at || run.created_at).getTime()) / 1000));
  const duration = $("run-duration");
  if (duration) duration.textContent = `경과 ${Math.floor(elapsed / 60)}분 ${elapsed % 60}초 · 모델별 로그를 확인하세요.`;
  const signature = `${run.run_id}:${run.status}:${run.events.length}:${Boolean(run.result)}:${run.judgment?.status}`;
  if (signature === state.signature) return;
  state.signature = signature; flow.run = run; renderExecution();
  renderJudgment(run);
  loadPairResults(run);
  if (["execution", "results"].includes(flow.stage)) goToStage(flow.stage, false);
  const badge = $("result-status");
  badge.textContent = statusNames[run.status] || run.status;
  badge.className = `pill ${run.status}`;
  $("run-meta").textContent = `${runLabel(run)} · ${date(run.created_at)} · ${sourceNames[run.source] || run.source}`;
  const output = $("result-content");
  const columns = element("div", undefined, "findings");
  const body = element("div", undefined, "model-findings");
  const sources = element("section", undefined, "source-findings");
  sources.append(element("h3", "근거와 원본"));
  columns.append(body, sources);
  output.replaceChildren(columns);
  const result = run.result;
  const routes = recordedRoutes(run);
  if (routes.length === 1) body.append(element("h3", DtaMethodMap.purposes[routes[0].purpose].output));
  if (routes.length > 1) {
    body.append(element("h3", "선택한 파이프라인"));
    for (const route of routes) {
      const engines = (route.selected_models || []).map(id => modelMethods[id]?.name || id);
      body.append(element("p", DtaMethodMap.purposes[route.purpose].output + " · " +
        (engines.join(", ") || routeOutcomes[route.action] || "조회"), "field-hint"));
    }
  }
  if (!result) {
    const box = element("div", undefined, "pending-result");
    const clock = element("p", `경과 ${Math.floor(elapsed / 60)}분 ${elapsed % 60}초 · 모델별 로그를 확인하세요.`, "run-duration"); clock.id = "run-duration";
    box.append(element("h3", run.status === "queued" ? "실행을 기다리고 있습니다." : "선택한 모델을 실행하고 있습니다."), element("p", "구조·단백질 임베딩 계산은 수 분 이상 걸릴 수 있습니다. 결과가 준비되면 자동으로 표시됩니다."), clock);
    body.append(box);
  } else if (Array.isArray(result.results)) {
    const succeeded = result.results.filter(item => item.status === "success").length;
    body.append(element("p", result.results.length
      ? `${succeeded}개 성공 · ${result.results.filter(item => item.status === "error").length}개 실패`
      : "실행된 모델이 없습니다.", "comparison-summary"));
    const grid = element("div", undefined, "result-grid");
    for (const item of result.results) grid.append(renderModelResult(item, run.run_id));
    if (result.results.length)
      body.append(grid, element("p", "각 점수는 해당 모델의 척도로 표시됩니다. 예측 구간은 미보정 상태입니다.", "result-warning"));
  } else if (result.status === "error") {
    const code = result.error.code;
    const [title, resolution] = fixes[code] || ["예측을 완료하지 못했습니다.", "입력과 실행 환경을 확인한 뒤 다시 실행해 주세요."];
    const box = element("div", undefined, "error-result");
    box.append(element("code", result.requested_model || "predict_dta"), element("code", code), element("h3", title), element("p", result.error.message), element("p", resolution, "resolution"));
    body.append(box);
  } else {
    body.append(renderModelResult(result, run.run_id), element("p", "모델 예측값 · 예측 구간 미보정", "result-warning"));
  }
  if (result?.harmonized) {
    const rows = result.harmonized.rows || [];
    sources.append(profileFacts([
      ["모델 예측값", rows.filter(row => row.kind === "prediction").length + "건"],
      ["실험 기록", rows.filter(row => row.kind === "measurement").length + "건"]
    ]), harmonizedAction(result.harmonized, run.run_id));
  }
  const inputs = element("details", undefined, "input-receipt");
  inputs.append(element("summary", "이 실행의 입력 확인"));
  const request = run.request || {};
  const requestedModels = requestedModelNames(run);
  inputs.append(element("pre", `Models\n${requestedModels.join(", ")}\n\nDevice\n${request.device || "cpu"}\n\nSMILES\n${request.smiles ?? ""}\n\nProtein sequence\n${request.protein_sequence ?? ""}`));
  sources.append(inputs);
  if (run.events.some(event => event.component === "profiler")) {
    const saved = element("button", "저장된 입력 프로파일", "modal-action");
    saved.type = "button"; saved.setAttribute("aria-haspopup", "dialog");
    const hasComplex = (result?.results || [result]).some(item => item?.artifacts?.complex_cif);
    saved.addEventListener("click", () => showProfile(projectRuns + "/" + run.run_id + "/download/profile", undefined,
      hasComplex ? projectRuns + "/" + run.run_id + "/complex.cif" : null));
    sources.append(saved);
  }
  setDownload("download-result", run, "result", Boolean(result));
  if (run.events.some(e => e.event === "route.selected")) {
    sources.append(profileLink("파이프라인 실행 계획 JSON", projectRuns + "/" + run.run_id + "/download/route", "routing.json"));
  }
  setDownload("download-events", run, "events", true);
  renderTraceSummary(run);
  $("event-count").textContent = `${run.events.length}개 · 최신순`;
  const list = $("events");
  list.replaceChildren();
  for (const event of [...run.events].reverse()) {
    const visual = eventVisual(event.event);
    const row = element("div", undefined, `event tone-${visual.tone} ${event.event.endsWith("failed") ? "error" : ""}`);
    const stamp = element("time", time(event.timestamp)); stamp.dateTime = event.timestamp;
    const modelName = modelMethods[event.details?.model]?.name || event.details?.model;
    const modelMessage = modelName && event.event.startsWith("model.")
      ? `${modelName} · ${visual.label}${event.event.endsWith("started") ? " — 예측을 계산하고 있습니다." : ""}` : event.message;
    const message = element("p", modelMessage);
    const errorCode = event.details?.error_code;
    if (event.event.endsWith("failed") && errorCode) {
      const help = fixes[errorCode];
      message.append(element("br"), element("strong", errorCode));
      if (help) message.append(element("br"), document.createTextNode(`${help[0]} ${help[1]}`));
      else if (event.details.error_message) message.append(element("br"), document.createTextNode(event.details.error_message));
    }
    const identity = element("span", undefined, "event-identity");
    const component = {model: "모델", final:"최종 판정", profile: "입력 검사", pocket: "포켓 준비", tool: "도구", run: "실행", worker: "작업", workflow: "워크플로"}[event.event.split(".")[0]];
    identity.append(eventIcon(visual), element("span", component ? `${component} ${visual.label}` : visual.label, "event-name"));
    identity.title = event.event;
    row.append(stamp, identity, message, modalAction(`${event.event} · ${time(event.timestamp)}`, [element("p", event.message), element("pre", JSON.stringify(event, null, 2))], "상세"));
    list.append(row);
  }
}
function renderHistory(runs) {
  const signature = JSON.stringify(runs.map(r => [r.run_id, r.status])) + state.selected;
  if (signature === state.historySignature) return;
  state.historySignature = signature;
  latestRuns = runs; paintHistory(); loadRunSummaries();
  loadPairResults(flow.run);
}
async function selectRun(runId, {loadInput = false, preferResult = loadInput, focus = true, includeRelated = false} = {}) {
  resumeOnHistory = false;
  if ($("history-sidebar").open) $("history-sidebar").close();
  flow.revision++;
  state.selected = runId; state.signature = "";
  $("judgment").hidden = true;
  state.includeRelated = includeRelated; resetPairResults();
  try {
    if (!/^[a-f0-9]{32}$/.test(runId)) {
      state.selected = null;
      goToStage("results");
      $("result-content").replaceChildren(element("p", "실행 링크를 확인해 주세요.", "stage-empty"));
      return;
    }
    const run = await api(`${projectRuns}/${runId}`);
    if (state.selected !== runId) return;
    if (loadInput && run.request && !isArchive) {
      $("smiles").value = run.request.smiles || "";
      $("protein").value = run.request.protein_sequence || "";
      syncExampleWithInput();
      chosenModels = new Set(requestedModelNames(run));
      flow.manualModels = [...chosenModels];
      $("device-selection").value = ["auto", "cpu", "cuda"].includes(run.request.device) ? run.request.device : "cpu";
      $("plan-judge").value = run.judge_settings;
      renderModelChoices(); changedPair({fromRun:true});
      const routes = recordedRoutes(run);
      selectPipelines(routes.length ? routes.map(r => r.purpose) : ["manual"]);
      $("route-budget").value = String(routes.find(r => r.budget_seconds)?.budget_seconds || "");
      $("route-endpoint").value = routes.find(r => r.endpoint)?.endpoint || "";
      renderPlan();
      countInputs(); note("선택한 실행의 입력입니다. 수정하여 다시 실행할 수 있습니다.");
    }
    showRun(run);
    goToStage(preferResult && run.result ? "results" : "execution", focus);
  } catch (error) {
    if (state.selected !== runId) return;
    state.selected = null;
    if (isArchive || preferResult) {
      goToStage("results");
      $("result-content").replaceChildren(element("p", error.message, "stage-empty"));
    } else { note(error.message, true); goToStage("models"); }
  } finally {
    $("project-workspace").setAttribute("aria-busy","false");
  }
}
async function refreshHealth() {
  try {
    const data = await api("/api/status");
    const models = Array.isArray(data.models) ? data.models : [];
    const signature = JSON.stringify(models.map(item => [item.model, item.display_name, item.description, item.limits, item.default_device, item.checkpoint?.status, item.checkpoint?.code, item.checkpoint?.message]));
    modelCatalog.clear(); for (const item of models) modelCatalog.set(item.model, item);
    if (signature !== modelCatalogSignature) { modelCatalogSignature = signature; renderModelChoices(); }
    const list = $("model-state"), setup = $("setup-command");
    if (!list) return;
    list.replaceChildren(); setup.replaceChildren(); setup.hidden = true;
    for (const item of models) {
      const issue = engineIssue(item);
      list.append(element("p", `${item.model}: ${issue || "파일 검증 완료 · 실제 로딩은 실행 시 확인"}`));
      if (issue && item.checkpoint?.code !== "UNSUPPORTED_PLATFORM") {
        setup.hidden = false;
        setup.append(element("code", item.setup_command || `.venv\\Scripts\\python.exe -m dti_tool prepare-model --model ${item.model}`));
        if (item.source_url) {
          const link = element("a", `${item.model} 공식 출처`, "download");
          link.href = item.source_url; link.target = "_blank"; link.rel = "noopener noreferrer";
          setup.append(link);
        }
      }
    }
  } catch (error) {
    const list = $("model-state");
    if (list) list.textContent = "서버에 연결하지 못했습니다. 서버 실행 상태를 확인해 주세요.";
  }
}
async function poll() {
  if (state.polling) return;
  state.polling = true;
  try {
    const {runs} = await api(projectRuns);
    $("connection").textContent = "로컬 연결됨"; $("connection").className = "connection online";
    renderHistory(runs);
    if (resumeOnHistory) {
      resumeOnHistory = false;
      const latest = runs[0], draft = readProjectDraft();
      try {
        if (draft && (!latest || draft.updatedAt > Date.parse(latest.created_at))) restoreProjectDraft(draft);
        else if (latest) await selectRun(latest.run_id, {loadInput:true, focus:false, includeRelated:true});
      } finally {
        $("project-workspace").setAttribute("aria-busy", "false");
      }
    }
    const selected = state.selected;
    if (selected && (flow.run?.run_id !== selected || !flow.run?.result || ["queued","running"].includes(flow.run.judgment?.status))) {
      const run = await api(`${projectRuns}/${selected}`);
      if (state.selected === selected) showRun(run);
    }
    if (state.submitted) {
      const submitted = runs.find(run => run.run_id === state.submitted);
      if ((submitted && ["success", "partial", "error"].includes(submitted.status)) || (state.submitted === flow.run?.run_id && flow.run?.result)) {
        if (state.selected === state.submitted) {
          const status = (submitted || flow.run).status;
          note(status === "success" ? "결과와 로그를 저장했습니다." : status === "partial" ? "일부 모델이 완료되었습니다. 각 모델의 결과와 오류를 확인하세요." : "실행이 끝났습니다. 결과에서 오류 원인을 확인하세요.");
        }
        setBusy(false); state.submitted = null;
      }
    }
  } catch (error) {
    $("connection").textContent = "서버 연결 끊김"; $("connection").className = "connection";
    if (resumeOnHistory) $("project-loading").textContent = "실행 기록에 다시 연결하는 중…";
    if (state.busy) note("서버 연결을 확인하고 있습니다. 연결되면 실행 결과를 다시 조회합니다.", true);
  } finally { state.polling = false; }
}
$("smiles").addEventListener("input", () => { countInputs(); syncExampleWithInput(); changedPair(); });
$("protein").addEventListener("input", () => { countInputs(); syncExampleWithInput(); changedPair(); });
$("device-selection").addEventListener("change", () => { clearRunView(); renderModelChoices(); });
function syncExampleWithInput() {
  if (!exampleLibrary.size) return;
  const smiles = $("smiles").value.trim();
  const sequence = $("protein").value.replace(/\s/g, "").toUpperCase();
  const match = [...exampleLibrary.values()].find(example => example.input.smiles === smiles
    && example.input.protein_sequence.replace(/\s/g, "").toUpperCase() === sequence);
  $("example-select").value = match ? match.id : "";
  describeExample();
}
function describeExample() {
  const example = exampleLibrary.get($("example-select").value);
  if (!example) {
    $("example-description").textContent = "";
    $("example-evidence").replaceChildren(); $("example-details").hidden = true;
    return;
  }
  $("example-description").textContent = `${example.target.organism} · ${example.target.accession} · 전체 서열 ${example.target.sequence_length} aa`;
  const evidence = $("example-evidence"); evidence.replaceChildren();
  evidence.append(element("p", example.note), element("p", "알려진 상호작용의 실행 예시입니다. 실험 affinity 정답이나 독립 성능 평가 데이터가 아닙니다."));
  const links = element("p", undefined, "example-links");
  for (const [label, url] of [["분자 · PubChem", example.compound.source_url], ["서열 · UniProt", example.target.source_url], ["상호작용 근거", example.evidence_url]]) {
    const link = element("a", label); link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer"; links.append(link);
  }
  evidence.append(links); $("example-details").hidden = false;
}
async function loadExamples() {
  try {
    const data = await api("/api/examples");
    const select = $("example-select"); select.replaceChildren();
    const custom = element("option", "직접 입력"); custom.value = ""; custom.defaultSelected = true; select.append(custom);
    for (const example of data.examples) {
      exampleLibrary.set(example.id, example);
      const option = element("option", example.label); option.value = example.id; select.append(option);
    }
    if (!exampleLibrary.size) throw new Error("예시 목록이 비어 있습니다.");
    select.disabled = false;
    $("example-total").textContent = `· ${exampleLibrary.size}개`;
    const requested = new URLSearchParams(location.search).get("example");
    if (!isArchive && !linkedRun && !flow.edited && exampleLibrary.has(requested)) {
      select.value = requested; select.dispatchEvent(new Event("change"));
      const url = new URL(location.href);
      url.searchParams.delete("example"); history.replaceState(null, "", url);
    } else syncExampleWithInput();
    loadRunSummaries();
  } catch (error) {
    $("example-select").replaceChildren(element("option", "예시 목록을 불러오지 못했습니다"));
    $("example-description").textContent = "페이지를 새로고침하거나 직접 입력해 주세요.";
  }
}
$("example-select").addEventListener("change", () => {
  const example = exampleLibrary.get($("example-select").value);
  describeExample();
  if (!example) { $("smiles").value = ""; $("protein").value = ""; countInputs(); changedPair(); return; }
  $("smiles").value = example.input.smiles;
  $("protein").value = example.input.protein_sequence;
  countInputs(); changedPair();
});
$("new-run").addEventListener("click", () => {
  if ($("history-sidebar").open) $("history-sidebar").close();
  $("prediction-form").reset(); flow.manualModels = [...defaultModels]; chosenModels = new Set(defaultModels); renderModelChoices(); describeDevice(); describeExample(); changedPair(); goToStage("input"); $("smiles").focus();
  $("plan-judge").value = {};
});
$("show-readiness").addEventListener("click", () => {
  openModal("모델 준비 상태", [...$("readiness-content").content.children]);
  refreshHealth();
});
$("toggle-history").addEventListener("click", () => {
  $("history-sidebar").showModal(); loadRunSummaries();
});
$("prediction-form").addEventListener("change", event => {
  if (event.target.closest("#plan-judge")) {
    if (state.selected) clearRunView();
    flow.edited = true; saveProjectDraft();
  }
  if (["models","pipeline"].includes(event.target.name) || ["device-selection","route-endpoint","route-budget"].includes(event.target.id))
    saveProjectDraft();
});
$("prediction-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (flow.stage === "input") {
    if (flow.profile?.status === "success") goToStage("models");
    else analyzeDraft();
    return;
  }
  if (flow.stage !== "models" || state.busy || !pipelineChoices().length ||
      (hasRoutedPipelines() && (flow.plan?.action !== "execute" || !flow.routeToken))) return;
  const smiles = $("smiles").value, protein_sequence = $("protein").value;
  if (!smiles.trim() || !protein_sequence.trim()) { goToStage("input"); updateProfileStatus("화합물과 단백질 서열을 모두 입력하세요.", true); return; }
  const models = [...chosenModels].filter(name => modelCatalog.has(name));
  if (!models.length) return note("실행할 모델을 하나 이상 선택해 주세요.", true);
  if (flow.profile?.status !== "success") { goToStage("input"); analyzeDraft(); return; }
  if (models.some(id => modelBlockReasons(modelCatalog.get(id)).length))
    return note("실행 불가로 표시된 모델의 선택을 해제하세요.", true);
  const revision = flow.revision;
  setBusy(true); note("로컬 실행을 요청하고 있습니다.");
  try {
    const selection = models.length === 1 ? {model: models[0]} : {models};
    const headers = {"Content-Type":"application/json"};
    if (hasRoutedPipelines()) headers["X-Route-Token"] = flow.routeToken;
    const run = await api(projectRuns, {method: "POST", headers, body: JSON.stringify({smiles, protein_sequence,
      device: $("device-selection").value, judge_settings:$("plan-judge").value, ...selection})});
    state.submitted = run.run_id;
    if (revision !== flow.revision) { await poll(); return; }
    await selectRun(run.run_id); await poll();
  } catch (error) { setBusy(false); note(error.message, true); }
});
$("modal-close").addEventListener("click", () => $("info-modal").close());
$("modal-body").addEventListener("click", event => {
  const graphNode = event.target.closest("[data-graph-node]");
  if (graphNode) {
    const data = graphEvidence.get(graphNode.dataset.graphNode);
    const pane = $("modal-body").querySelector(".graph-evidence");
    if (data && pane) {
      for (const node of $("modal-body").querySelectorAll(".call-node")) node.setAttribute("aria-pressed", String(node === graphNode));
      pane.replaceChildren(element("h3", `${data.title} · ${data.role}`), element("p", data.extra || "기록된 이벤트를 시간순으로 표시합니다."));
      if (!data.events.length) pane.append(element("p", "이 노드의 실행 이벤트가 아직 없습니다."));
      for (const item of data.events) pane.append(element("p", `${time(item.timestamp)} · ${item.event} · ${item.message}`), element("pre", JSON.stringify(item.details, null, 2)));
      pane.setAttribute("role", "region"); pane.setAttribute("aria-label", `${data.title}의 근거 로그`);
    }
  }
  const link = event.target.closest('a[href^="#method-"]');
  if (link) { event.preventDefault(); document.querySelector(`${link.getAttribute("href")} button`)?.click(); }
  if (event.target.closest("#refresh")) refreshHealth();
});
$("info-modal").addEventListener("click", event => {
  if (event.target !== $("info-modal")) return;
  const rect = event.target.getBoundingClientRect();
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) event.target.close();
});
$("info-modal").addEventListener("close", () => { document.body.classList.remove("modal-open"); });
new MutationObserver(() => {
  convertDisclosures();
  document.body.classList.toggle("modal-open", $("info-modal").open);
}).observe(document.body, {childList: true, subtree: true, attributes: true, attributeFilter: ["open"]});
function readProjectDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(draftKey));
    if (draft && typeof draft.smiles === "string" && typeof draft.protein_sequence === "string") return draft;
  } catch { /* Draft storage may be unavailable in this browser. */ }
}
function saveProjectDraft() {
  if (isArchive || state.selected) return;
  const pair = draftPair();
  try {
    if (!pair.smiles && !pair.protein_sequence) { localStorage.removeItem(draftKey); return; }
    localStorage.setItem(draftKey, JSON.stringify({...pair, updatedAt:Date.now(),
      stage:flow.stage === "models" ? "models" : "input", analyzed:flow.profile?.status === "success",
      models:flow.manualModels || defaultModels, device:$("device-selection").value,
      judge_settings:$("plan-judge").value,
      pipelines:pipelineChoices(), endpoint:$("route-endpoint").value, budget:$("route-budget").value}));
  } catch { /* Editing can continue without browser storage. */ }
}
function restoreProjectDraft(draft) {
  $("plan-judge").value = draft.judge_settings;
  $("smiles").value = draft.smiles;
  $("protein").value = draft.protein_sequence;
  if (Array.isArray(draft.models)) flow.manualModels = draft.models.filter(id => typeof id === "string");
  const choice = draft.pipeline ?? (draft.purpose || (draft.stage === "models" ? "manual" : ""));
  const choices = Array.isArray(draft.pipelines) ? draft.pipelines : [choice];
  selectPipelines(choices.includes("manual") ? ["manual"] : choices);
  chosenModels = new Set(choices.includes("manual") ? flow.manualModels || defaultModels : []);
  for (const [id, value] of [["device-selection",draft.device],
      ["route-endpoint",draft.endpoint],["route-budget",draft.budget]]) {
    if ([...$(id).options].some(option => option.value === value)) $(id).value = value;
  }
  flow.edited = true;
  syncExampleWithInput(); renderModelChoices();
  goToStage(draft.stage === "models" ? "models" : "input", false);
  if (draft.analyzed || draft.stage === "models") loadDraftProfile();
}

api(projectApi).then(project => {
  $("current-project").textContent = project.name;
  document.title = project.name + " · DTI Lab";
  if (!isArchive) {
    try { localStorage.setItem("dti-last-project", project.id); } catch { /* Optional resume shortcut. */ }
  }
}).catch(() => { $("current-project").textContent = "이름을 불러오지 못했습니다"; });
renderMethods(); convertDisclosures(); initWorkflow();
countInputs(); loadExamples(); refreshHealth();
if (isArchive) {
  document.body.classList.add("archive");
  $("new-run").hidden = true;
  for (const stage of ["input","models"]) document.querySelector('[data-stage="' + stage + '"]').hidden = true;
  goToStage("results", false);
  $("result-content").replaceChildren(element("p", "실행 기록에서 확인할 분석을 선택하세요.", "stage-empty"));
  if (!linkedRun) $("toggle-history").click();
}
if (linkedRun) selectRun(linkedRun, {loadInput:!isArchive, preferResult:true, focus:false});
else if (!resumeOnHistory) $("project-workspace").setAttribute("aria-busy","false");
poll();
$("input-help").addEventListener("click", () => {
  const library = element("a", "예시 라이브러리 ↗", "method-link");
  library.href = "/static/index.html" + (isArchive ? "" : "?project=" + projectId) + "#library";
  openModal("입력 안내", [element("p", "화합물은 단일 분자의 SMILES로 입력하세요."),
    element("p", "단백질은 FASTA 헤더를 제외한 아미노산 한 글자 서열로 입력하세요."),
    element("p", "예시를 선택하면 두 입력란이 해당 약물과 단백질로 채워집니다."), library]);
});
document.querySelector('a[href="#model-methods"]').addEventListener("click", event => {
  event.preventDefault(); openModal("모델별 예측 방법", [...$("model-methods").childNodes]);
});
setInterval(poll, 1200);
setInterval(refreshHealth, 30000);
