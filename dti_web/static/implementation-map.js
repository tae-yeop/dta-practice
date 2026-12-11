/* The standalone roadmap embeds this component via scripts/sync_roadmap.py. */
function moduleFlowFigure(steps) {
  const paths = {
    pair:"M5 9h14m7 0h15M5 16h8m7 0h21M5 23h19m6 0h11",
    records:"M10 6h21v21H10z M31 10h5v21H16v-4 M14 12h12m-12 6h12",
    graph:"M10 16l9-9 13 5 4 13-14 2z M19 7l3 20m10-15-22 4",
    router:"M4 16h13m0 0 10-9h14m-24 9 10 9h14m-5-22 5 4-5 4m0 10 5 4-5 4",
    search:"M26 14a9 9 0 1 1-18 0 9 9 0 0 1 18 0zm-2 7 11 9",
    pocket:"M4 8l7 16 12 4 12-7 7-15 M15 8l7-3 7 5-2 8-8 1z",
    score:"M6 5v22h34M13 22v-5m8 5V9m8 13V6m7 16V12",
    vectors:"M5 9h24m-24 6h13m-13 8h20m10-6 4 4 6-8",
    merge:"M4 6h9l12 10h16M4 26h9l12-10m10-5 6 5-6 5",
    workers:"M6 6h9v9H6z M18 12h9v9h-9z M30 18h9v9h-9z",
    archive:"M5 7h14l4 5h18v16H5z M12 18h19m-19 5h13",
    pose:"M7 21l10-15 18 6 3 13-18 3z M17 6l3 22m15-16L7 21",
  };
  const figure = document.createElement("figure");
  figure.className = "module-flow";
  figure.setAttribute("aria-label", "입력에서 출력까지");
  steps.forEach(([icon, caption], index) => {
    const cell = document.createElement("div");
    const picture = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    picture.setAttribute("viewBox","0 0 46 34");
    picture.setAttribute("aria-hidden","true");
    const path = document.createElementNS(picture.namespaceURI,"path");
    path.setAttribute("d",paths[icon]);
    picture.append(path);
    const role = document.createElement("small");
    role.textContent = ["입력","처리","출력"][index];
    const label = document.createElement("strong");
    label.textContent = caption;
    cell.append(role, picture, label);
    figure.append(cell);
  });
  return figure;
}

(() => {
  "use strict";
  const {orchestrator, verifier} = DtaMethodMap.agents;
  const research = "연구·평가 실행기";
  const statuses = {ready: "구현", partial: "일부 구현", planned: "계획", candidate: "확장 후보"};
  // The current owner is an executing module; the design owner is accountable for the stage.
  function stage(name, state, executor, owner, output, description) {
    return {name, state, executor, owner, output, description};
  }
  const modules = {
    ...DtaMethodMap.modules,
    profile: stage("입력 프로파일", "ready", "입력 프로파일러", orchestrator, "분자·서열·구조 프로파일",
      "화합물과 표적을 식별하고 분자·서열 특성과 저장된 실험·구조 근거를 모읍니다. 갱신을 요청하면 공개 DB를 조회합니다. 모델별 적용 가능성은 라우터에서 평가합니다."),
    database: stage("공개 근거 조회", "ready", "입력 프로파일러", orchestrator, "실험값·구조 근거와 출처",
      "갱신을 요청하면 PubChem 실험 기록과 RCSB·PDBe의 표적 사슬–리간드 접촉 근거를 조사합니다. 결과를 입력 쌍에 저장해 다음 실행에서 재사용합니다."),
    router: stage("모델·근거 라우팅", "ready", "규칙 기반 라우터", orchestrator, "추천 모델 또는 근거 검토 결정",
      "목적, 입력 조건, 가중치와 시간 예산을 대조합니다. 근거가 미조회면 조회를 제안하고, 조건을 만족하는 모델이 없으면 제외 사유를 반환합니다. 추천을 적용하거나 모델을 직접 지정할 수 있습니다."),
    routeEnd: stage("근거 보고·추천 보류", "ready", "규칙 기반 라우터", orchestrator, "측정값·구조 기록 또는 조회·보류 사유",
      "조건이 맞는 실험값이나 기존 구조를 보고합니다. DB 미조회 시 조회를 제안하고, 근거가 부족하거나 적격 모델이 없으면 사유를 반환합니다. 이 분기에서는 모델을 실행하지 않습니다."),
    noCandidate: stage("적격 모델 없음", "ready", "규칙 기반 라우터", orchestrator, "추천 보류 사유",
      "입력, 가중치 또는 시간 예산 조건을 충족하는 모델이 없으면 제외 사유를 반환합니다."),
    pairScore: stage("C1 · 쌍별 DTI 점수", "ready", "ConPLex", orchestrator, "약물–표적 한 쌍의 코사인 유사도",
      "ConPLex가 화합물과 단백질 표현의 유사도를 계산합니다. 현재 출력은 보정 전 상호작용 점수입니다."),
    workers: stage("선택 모델 실행", "ready", "예측 도구", orchestrator, "모델별 원시 출력과 오류",
      "실행 워커가 입력 프로파일을 저장한 뒤 선택된 모델이나 도킹 엔진을 순서대로 실행합니다."),
    collector: stage("실행 결과 수집", "ready", "예측 도구", orchestrator, "모델별 결과·실패 사유",
      "단일 실행 또는 다중 모델 비교 결과를 모읍니다. 한 모델이 실패해도 성공한 모델의 값과 좌표 파일을 보존합니다."),
    history: stage("결과·로그 저장", "ready", "실행 워커", orchestrator, "입력 프로파일·결과 JSON·이벤트 로그",
      "요청부터 종료까지 호출 이벤트를 기록하고 결과를 저장합니다. 웹에서 추천 경로를 적용한 실행은 라우팅 근거도 남깁니다."),
    harmonize: stage("출력 척도 정리", "ready", "출력 정리 모듈", orchestrator, "측정 지표별 실험·예측값과 제외 사유",
      "같은 지표의 농도를 nM로 환산하고 실험 관계식과 출처를 보존합니다. 도킹과 상호작용 점수는 모델 고유 척도로 남깁니다."),
    reliability: stage("신뢰도·불일치 판정", "planned", null, orchestrator, "보고 진행 또는 추가 검증 요청",
      "학습 범위와 검증 오차를 기준으로 비교 가능한 예측 사이의 충돌을 판단합니다. 검증 결과가 돌아오면 다시 판정하며, 예산 소진 시 남은 근거로 보고 또는 보류를 결정합니다."),
    verify: stage("검증 계획 수립", "planned", null, verifier, "선택한 검사·예산·종료 조건",
      "오케스트레이터에서 충돌 원인 후보와 남은 예산을 받아 실험 조건 재확인 또는 구조 검사를 선택합니다."),
    checks: stage("추가 검사 수행", "planned", null, verifier, "추가 근거·검사 실패 또는 예산 소진 사유",
      "선택한 도구를 호출하고 검증 결과를 오케스트레이터에 돌려줍니다. 종료 조건을 충족하면 추가 호출을 멈춥니다."),
    fusion: stage("예측 결합·구간 보정", "planned", null, orchestrator, "통합값·예측구간 또는 보류 사유",
      "비교 가능한 값에 시스템 평가에서 정한 결합·보정 정책을 적용합니다. 근거가 부족하거나 적용 범위를 벗어나면 보고를 보류합니다."),
    report: stage("최종 보고·보류", "planned", null, orchestrator, "예측·근거·불확실성 또는 보류 결정",
      "실험 근거, 모델별 결과와 적용 범위, 검증 이력을 함께 보고합니다. 판단을 보류할 때에는 해결되지 않은 조건을 기록합니다."),
    split: stage("실험 데이터 분할", "planned", null, research, "학습·검증·보정·평가 세트",
      "실험 정답과 공개 근거의 누출을 점검합니다. 새 화합물·새 표적·새 골격에 대한 분할을 고정합니다."),
    domain: stage("적용 범위 검증", "partial", "입력 프로파일러", research, "모델별 적용 범위 기준",
      "학습 목록의 중복·유사도 조회는 구현되어 있습니다. 독립 검증 세트에서 거리별 오차를 측정하고 라우터가 사용할 기준을 정합니다."),
    calibrate: stage("결합·보정 정책 학습", "planned", null, research, "버전이 고정된 보고 정책",
      "학습·검증 데이터로 결합 규칙을 선택하고 별도 보정 세트에서 예측구간을 조정합니다. 추가 검증 정책까지 고정한 뒤 최종 평가합니다."),
    evaluate: stage("에이전트 효과 평가", "planned", null, research, "정확도·신뢰성·계산 비용 비교",
      "같은 데이터와 도구, 예산으로 고정 파이프라인, 오케스트레이터 단독, 검증 에이전트를 추가한 구성을 비교합니다.")
  };

  const currentFlows = {
    profile: [["pair","SMILES · 단백질 서열"],["search","분자와 서열 확인"],["records","입력 프로파일"]],
    database: [["records","화합물 · 표적 식별자"],["search","공개 DB 조회"],["records","실험 · 구조 근거"]],
    router: [["records","프로파일 · 분석 목적"],["router","입력 조건과 예산 비교"],["records","경로와 선택 근거"]],
    routeEnd: [["records","실험 · 구조 조회 결과"],["search","근거 충족 여부 확인"],["records","조회 결과 또는 보류 사유"]],
    workers: [["pair","입력 쌍 · 선택 모델"],["workers","모델별 순차 실행"],["score","모델 출력 또는 오류"]],
    collector: [["score","모델별 출력 · 오류"],["merge","성공 · 실패별 수집"],["records","모델별 결과 목록"]],
    harmonize: [["records","실험 기록 · 예측값"],["merge","지표와 단위 대조"],["score","비교 가능한 값 · 개별 점수"]],
    history: [["records","입력 · 실행 이벤트 · 결과"],["archive","프로젝트 실행에 저장"],["records","결과 JSON · 호출 로그"]],
    A: [["pair","SMILES · 단백질 서열"],["workers","CNN 회귀"],["score","원시 친화도 점수"]],
    B: [["graph","분자 그래프 · 단백질 서열"],["workers","MPNN · CNN 회귀"],["score","원시 친화도 점수"]],
    pairScore: [["pair","화합물 · 단백질 서열"],["vectors","ConPLex 유사도 계산"],["score","상호작용 점수"]],
    E1: [["pocket","리간드 · 등록된 수용체 포켓"],["search","선택한 엔진으로 도킹"],["pose","후보 자세 · 엔진별 점수"]],
    D: [["graph","약물 그래프 · 표적 주사슬"],["merge","CASTER-DTA 구조 특징 결합"],["score","예측 pKd"]],
    G: [["pose","기존 도킹 자세"],["pocket","수용체와 원자 접촉 계산"],["score","RF-Score pK · 순위"]],
    F: [["pair","화합물 · 단백질 서열"],["pose","Boltz-2 복합체 예측"],["score","복합체 좌표 · IC50 예측"]],
    noCandidate: [["records","입력 조건 · 예산 · 준비 상태"],["router","실행 조건 대조"],["records","모델별 제외 사유"]],
  };

  // Coordinates use a four-column landscape grid or a two-column portrait grid.
  // Each edge specifies ports and optional bends only where the default route needs them.
  const cell = (x, y, mobileX, mobileY) => [[x, y], [mobileX, mobileY]];
  const wire = (from, to, label = "", wide = {}, narrow = {}, kind = "main") =>
    ({from, to, label, layouts: [wide, narrow], kind});
  const graphs = {
    methods: DtaMethodMap.graph,
    design: {title: "에이전트 협업 설계", caption: "두 에이전트의 협업은 도입 예정입니다."},
    current: {
      title: "모듈 실행 흐름", caption: "모델을 직접 선택하면 예측 도구로 전달하고, 추천을 요청하면 규칙 기반 라우터를 거칩니다.", responsibility: "실행",
      positions: {
        profile: cell(0,0,0,0), database: cell(0,1,1,0), router: cell(1,0,0,1),
        routeEnd: cell(1,1,1,1), workers: cell(2,0,0,2), collector: cell(3,0,1,2),
        harmonize: cell(3,1,1,3), history: cell(2,1,0,3), conclusion: cell(2,2,0,4)
      },
      edges: [
        wire("profile","database","갱신 요청", {ports:["s.29","n.29"],at:[66,127]}, {ports:["e.3","w.3"],at:[200,55]}),
        wire("database","profile","근거 반환", {ports:["n.78","s.78"],at:[175,148]}, {ports:["w.77","e.77"],at:[200,105]}),
        wire("profile","router"), wire("router","routeEnd","근거·보류", {at:[422,136]}, {at:[200,176]}),
        wire("router","workers","추천 적용", {at:[510,62]}, {at:[132,246]}),
        wire("profile","workers","모델 직접 지정",
          {ports:["n","n"],acrossAt:18,at:[380,14]},
          {ports:["n.35","w"],via:(start,end)=>[[start[0],16],[3,16],[3,end[1]]],at:[78,13]}, "manual"),
        wire("workers","collector"), wire("collector","harmonize"), wire("harmonize","history"), wire("history","conclusion")
      ]
    },
    study: {
      title: "시스템 평가", caption: "독립된 실험 데이터로 모델의 예측 오차와 에이전트 구성별 정확도·계산 비용을 비교합니다.", responsibility: "담당",
      positions: {split:cell(0,0,0,0), domain:cell(1,0,1,0), calibrate:cell(2,0,1,1), evaluate:cell(3,0,0,1)},
      edges: [wire("split","domain"), wire("domain","calibrate"), wire("calibrate","evaluate")]
    }
  };

  function svg(tag, attrs = {}, text) {
    const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
    for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function html(tag, text, className) {
    const el = document.createElement(tag);
    if (text !== undefined) el.textContent = text;
    if (className) el.className = className;
    return el;
  }
  function anchor(box, port) {
    const side = port[0], fraction = port.length > 1 ? Number(port.slice(1)) : 0.5;
    if (side === "w" || side === "e") return [box.x + (side === "e" ? box.w : 0), box.y + 64 * fraction];
    return [box.x + box.w * fraction, box.y + (side === "s" ? 64 : 0)];
  }
  function oppositePorts(a, b) {
    if (a.y === b.y) return a.x < b.x ? ["e","w"] : ["w","e"];
    return a.y < b.y ? ["s","n"] : ["n","s"];
  }
  function wirePoints(start, end, route) {
    let turns = [];
    if (route.acrossAt !== undefined) turns = [[start[0],route.acrossAt],[end[0],route.acrossAt]];
    else if (route.downAt !== undefined) turns = [[route.downAt,start[1]],[route.downAt,end[1]]];
    else if (route.via) turns = route.via(start,end);
    return [start,...turns,end].map(point => point.join(",")).join(" ");
  }
  let instances = 0;
  class PipelineDiagram extends HTMLElement {
    static get observedAttributes() { return ["purpose"]; }
    get initialFocus() {
      const purpose = this.getAttribute("purpose");
      if (Object.hasOwn(DtaMethodMap.purposes, purpose)) return purpose;
      return this.getAttribute("view") === "all" ? "all" : "workflow";
    }
    attributeChangedCallback() {
      if (!this.isConnected || !this.board || this.methodFocus === this.initialFocus) return;
      this.methodFocus = this.initialFocus;
      this.render();
    }
    connectedCallback() {
      this.graphId = "pipeline-" + (++instances);
      const view = this.getAttribute("view");
      this.overview = view === "current";
      const evaluation = view === "study";
      this.mode = evaluation ? "study" : "methods";
      this.direction = "vertical";
      this.methodFocus = this.initialFocus;
      this.compact = this.clientWidth < 760;
      const header = html("div", undefined, "pipe-header");
      this.switches = html("div", undefined, "pipe-switches");
      this.switches.setAttribute("role", "group");
      this.switches.setAttribute("aria-label", "파이프라인 보기");
      for (const id of ["methods", "design"]) {
        const button = html("button", graphs[id].title);
        button.type = "button";
        button.dataset.mode = id;
        button.onclick = () => { this.mode = id; this.render(); };
        this.switches.append(button);
      }
      const legend = html("div", undefined, "pipe-legend");
      legend.append(html("b", "모듈 상태"));
      const states = evaluation ? new Set(Object.keys(graphs.study.positions).map(id => modules[id].state)) : null;
      for (const [state, name] of Object.entries(statuses)) {
        if (!states || states.has(state)) legend.append(html("span", name, state));
      }
      if (!evaluation) header.append(this.switches);
      header.append(legend);
      this.methodControls = html("div", undefined, "pipe-method-controls");
      const pathLabel = html("label","경로 선택");
      this.pathSelect = html("select");
      const questions = html("optgroup");
      questions.label = "목적별 실행 경로";
      for (const [id, purpose] of Object.entries(DtaMethodMap.purposes)) questions.append(new Option(purpose.name,id));
      const reference = html("optgroup");
      reference.label = "설계 참고도";
      reference.append(new Option("A–I 전체 참고도","all"));
      for (const id of DtaMethodMap.routes) reference.append(new Option(modules[id].name,id));
      this.pathSelect.append(new Option("전체 실행 흐름","workflow"),questions,reference);
      this.pathSelect.onchange = () => { this.methodFocus = this.pathSelect.value; this.render(); };
      pathLabel.append(this.pathSelect);
      const directions = html("div",undefined,"pipe-directions");
      directions.setAttribute("role","group");
      directions.setAttribute("aria-label","흐름도 방향");
      for (const [value,label] of [["vertical","↓ 세로"],["horizontal","→ 가로"]]) {
        const button = html("button",label);
        button.type = "button";
        button.dataset.direction = value;
        button.onclick = () => { this.direction = value; this.render(); };
        directions.append(button);
      }
      this.methodControls.append(pathLabel,directions);
      this.owners = html("div",undefined,"pipe-owners");
      for (const [agent, owner] of Object.entries(DtaMethodMap.agents)) {
        const leads = owner === orchestrator;
        if (!leads) {
          const exchange = html("div",undefined,"pipe-exchange");
          for (const [label, payload, direction] of [
            ["검증 요청", "불일치한 근거 · 남은 예산", "request"],
            ["검증 결과 반환", "추가 근거 · 검사 결과 또는 중단 사유", "reply"]
          ]) {
            const message = html("div",undefined,direction);
            message.setAttribute("role","group");
            message.setAttribute("aria-label", direction === "request" ? orchestrator + "에서 " + verifier + "로" : verifier + "에서 " + orchestrator + "로");
            const arrow = html("span",undefined,"exchange-arrow");
            arrow.setAttribute("aria-hidden","true");
            message.append(html("strong",label), arrow, html("small",payload));
            exchange.append(message);
          }
          this.owners.append(exchange);
        }
        const card = html("section");
        const heading = html("h3",owner);
        heading.tabIndex = -1;
        heading.id = this.graphId + "-" + agent;
        card.setAttribute("aria-labelledby",heading.id);
        const scope = leads ? "분석 경로를 고르고, 근거가 충분하면 보고합니다. 충돌이 남으면 검증을 요청합니다."
          : "요청받은 쟁점을 확인할 검사를 선택하고, 예산 안에서 얻은 근거를 돌려줍니다.";
        const decisions = html("div",undefined,"pipe-decisions");
        for (const id of leads ? ["reliability","fusion","report"] : ["verify","checks"]) {
          const action = html("button", modules[id].name);
          action.type = "button";
          action.setAttribute("aria-haspopup","dialog");
          action.onclick = () => this.openDetail(id);
          decisions.append(action);
        }
        const links = html("div",undefined,"pipe-owner-links");
        for (const id of DtaMethodMap.routes.filter(id => modules[id].owner === owner)) {
          const button = html("button",modules[id].name);
          button.type = "button";
          button.title = modules[id].name;
          button.setAttribute("aria-label",modules[id].name + " 분석 경로 보기");
          button.dataset.route = id;
          button.onclick = () => {
            this.mode = "methods";
            this.methodFocus = id;
            this.render();
            this.board.querySelector('[data-node="'+id+'"]').focus();
            this.openDetail(id);
          };
          links.append(button);
        }
        card.append(heading,html("p",scope),decisions,html("h4","담당 분석 경로"),links);
        this.owners.append(card);
      }
      this.caption = html("p", undefined, "pipe-caption");
      this.board = html("div", undefined, "pipe-board");
      this.detail = html("dialog", undefined, "pipe-detail");
      const titleId = this.graphId + "-detail";
      this.detail.setAttribute("aria-labelledby", titleId);
      this.detail.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          this.detail.close();
        }
      });
      this.detail.onclick = event => {
        if (event.target !== this.detail) return;
        const r = this.detail.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) this.detail.close();
      };
      if (evaluation) this.replaceChildren(header, this.caption, this.board, this.detail);
      else if (this.overview) this.replaceChildren(this.board, this.detail);
      else this.replaceChildren(header, this.methodControls, this.caption, this.owners, this.board, this.detail);
      this.render();
      this.observer = new ResizeObserver(([entry]) => {
        if (entry.contentRect.width && (entry.contentRect.width < 760) !== this.compact) {
          this.compact = entry.contentRect.width < 760;
          this.render();
        }
      });
      this.observer.observe(this);
    }
    disconnectedCallback() { this.observer?.disconnect(); }
    render() {
      const analysis = this.mode === "methods", narrow = this.compact;
      const focus = this.methodFocus;
      const workflow = analysis && focus === "workflow";
      const methods = analysis && !workflow;
      const g = workflow ? graphs.current : graphs[this.mode];
      const design = this.mode === "design";
      this.methodControls.hidden = !analysis;
      this.methodControls.querySelector(".pipe-directions").hidden = workflow;
      this.owners.hidden = !design;
      this.board.hidden = design;
      this.dataset.view = this.mode;
      this.dataset.layout = narrow ? "compact" : "wide";
      for (const button of this.switches.children) button.setAttribute("aria-pressed", String(button.dataset.mode === this.mode));
      if (design) {
        this.caption.textContent = g.caption;
        this.visibleEdges = [];
        this.board.replaceChildren();
        return;
      }
      const purpose = methods && DtaMethodMap.purposes[focus];
      const executable = workflow || Boolean(purpose);
      this.pathSelect.value = focus;
      for (const button of this.methodControls.querySelectorAll("button")) {
        button.setAttribute("aria-pressed",String(button.dataset.direction === this.direction));
      }
      const layout = methods ? DtaMethodMap.layout(focus,this.direction === "horizontal") : null;
      const boxes = layout?.boxes || {};
      const activeNode = this.contains(document.activeElement) && document.activeElement.dataset.node;
      this.caption.textContent = purpose?.caption || (methods && DtaMethodMap.criteria[focus]) || g.caption;
      for (const [id, layouts] of Object.entries(g.positions || {})) {
        const [col,row] = layouts[Number(narrow)];
        boxes[id] = {x:(narrow ? 8 : 18) + col*(narrow ? 224 : 260), y:42+row*(narrow ? 111 : 119), w:narrow ? 160 : 208};
      }
      const height = layout?.height || Math.max(...Object.values(boxes).map(box => box.y)) + 83;
      const width = layout?.width || (narrow ? 400 : 1024);
      const edges = layout?.edges || g.edges;
      this.visibleEdges = edges;
      this.dataset.direction = this.direction;
      const diagram = svg("svg", {viewBox:"0 0 " + width + " " + height,
        role:"group", "aria-label":(purpose?.name || g.title) + " 흐름도"});
      if (methods) {
        // Keep labels legible when the whole network is wider than the viewport.
        // The scroll region is local to the diagram, including on narrow screens.
        diagram.style.minWidth = (purpose && this.direction === "vertical" ? Math.min(300,Math.round(width*.84)) : Math.round(width*.84)) + "px";
        diagram.style.maxWidth = Math.round(width * 1.05) + "px";
      }
      const defs = svg("defs");
      for (const kind of new Set(edges.map(edge => edge.kind))) {
        const marker = svg("marker", {id:this.graphId+"-"+kind, markerWidth:7, markerHeight:7, refX:6, refY:3.5, orient:"auto"});
        marker.append(svg("path", {d:"M 0 0 L 7 3.5 L 0 7 Z", class:"arrow-" + kind, ...(methods ? {"data-route":kind} : {})}));
        defs.append(marker);
      }
      diagram.append(defs);
      for (const edge of edges) {
        const route = methods ? edge : edge.layouts[Number(narrow)] || {};
        const a = boxes[edge.from], b = boxes[edge.to];
        const [exit, enter] = route.ports || oppositePorts(a,b);
        const points = edge.points || wirePoints(anchor(a,exit), anchor(b,enter), route);
        const line = svg("polyline", {points, class:"wire " + edge.kind,
          ...(methods ? {"data-route":edge.kind} : {}),
          "marker-end":"url(#"+this.graphId+"-"+edge.kind+")", "data-from":edge.from, "data-to":edge.to, "aria-hidden":"true"});
        diagram.append(line);
        if (route.at) diagram.append(svg("text", {x:route.at[0], y:route.at[1], class:"wire-label " + edge.kind, "aria-hidden":"true"}, edge.label));
      }
      for (const [id, box] of Object.entries(boxes)) {
        const mod = modules[id], owner = executable ? mod.executor : mod.owner;
        const role = executable ? "실행" : methods ? "설계" : g.responsibility;
        const successors = edges.filter(e => e.from === id).map(e => modules[e.to].name);
        const name = [mod.name, statuses[mod.state], role + " " + owner].join(", ");
        const family = id === "pairScore" ? "C1" : DtaMethodMap.routes.includes(id) ? id : "common";
        const node = svg("g", {transform:"translate("+box.x+" "+box.y+")", class:"pipe-node " + mod.state + (owner === verifier ? " delegated" : ""),
          ...(methods ? {"data-route":family} : {}),
          role:"button", tabindex:0, "aria-haspopup":"dialog", "aria-label":name, "data-node":id});
        node.append(svg("title", {}, name + (successors.length ? ". 다음 단계 " + successors.join(", ") : ". 종료")),
          svg("rect",{width:box.w, height:64, rx:7, class:"node-box"}),
          svg("text",{x:12, y:28, class:"node-name"},mod.name),
          svg("text",{x:12, y:51, class:"node-owner"},role + " · " + owner),
          svg("circle",{cx:box.w-11, cy:10, r:4.3, class:"node-state"}));
        if (mod.state === "partial") {
          node.append(svg("path",{d:"M "+(box.w-11)+" 5.7 a 4.3 4.3 0 0 0 0 8.6 Z",fill:"#95671f"}));
        }
        const highlight = on => {
          for (const edge of diagram.querySelectorAll('.wire[data-from="'+id+'"],.wire[data-to="'+id+'"]')) {
            edge.classList.toggle("highlight",on);
          }
        };
        node.onpointerenter = node.onfocus = () => highlight(true);
        node.onpointerleave = node.onblur = () => highlight(false);
        node.onclick = () => this.openDetail(id);
        node.onkeydown = event => {
          if (event.key === "Enter" || event.key === " ") { event.preventDefault(); this.openDetail(id); }
        };
        diagram.append(node);
      }
      this.board.replaceChildren(diagram);
      if (methods && this.direction === "vertical" && this.board.clientWidth) {
        const entry = boxes.input || boxes.profile;
        const center = (entry.x+entry.w/2)/width * diagram.getBoundingClientRect().width;
        this.board.scrollLeft = Math.max(0,center-this.board.clientWidth/2);
      } else this.board.scrollLeft = 0;
      if (activeNode) this.board.querySelector('[data-node="'+activeNode+'"]')?.focus();
    }
    openDetail(id) {
      const mod = modules[id];
      const title = html("h3", mod.name);
      title.id = this.graphId + "-detail";
      const close = html("button","닫기");
      close.type = "button";
      close.autofocus = true;
      close.onclick = () => this.detail.close();
      const header = html("div",undefined,"pipe-detail-head");
      header.append(title,close);
      if (this.mode === "design") {
        this.detail.replaceChildren(header,html("p",mod.description),html("p","산출물 · " + mod.output,"pipe-decision-output"));
        this.detail.showModal();
        return;
      }
      if (this.mode === "methods") {
        const upstream = this.visibleEdges.filter(edge => edge.to === id).map(edge => modules[edge.from].output);
        const input = upstream.length > 1 ? upstream.length + "개 경로의 산출물" : upstream[0];
        const steps = currentFlows[id] || [
          ["records",input || "화합물 · 단백질 입력"],
          ["workers",mod.name],["records",mod.output],
        ];
        this.detail.replaceChildren(header,moduleFlowFigure(steps),html("p",mod.description));
        if (!this.overview) {
          const role = mod.executor ? "실행 · " + mod.executor : "설계 · " + mod.owner;
          this.detail.append(html("small",statuses[mod.state] + " · " + role));
          if (DtaMethodMap.criteria[id]) this.detail.append(html("p", DtaMethodMap.criteria[id]));
        }
      } else {
        const info = html("dl");
        const pairs = [["모듈 상태", statuses[mod.state]], ["현재 실행 모듈", mod.executor || "미구현"],
          ["평가 책임", mod.owner], ["산출물",mod.output]];
        for (const [label,value] of pairs) info.append(html("dt",label),html("dd",value));
        const links = this.visibleEdges.filter(edge => edge.from === id);
        if (links.length) info.append(html("dt","다음 단계"),html("dd",links.map(edge =>
          modules[edge.to].name + (edge.label ? " ("+edge.label+")" : "")).join(" · ")));
        this.detail.replaceChildren(header,info,html("p",mod.description));
      }
      if (this.mode === "methods" && !this.overview) {
        const ownerLink = html("button",mod.owner + " 설계 보기 →","pipe-owner-link");
        ownerLink.type = "button";
        ownerLink.onclick = () => {
          this.detail.close();
          this.mode = "design";
          this.render();
          const agent = Object.keys(DtaMethodMap.agents).find(key => DtaMethodMap.agents[key] === mod.owner);
          this.owners.querySelector("#"+this.graphId+"-"+agent).focus();
        };
        this.detail.append(ownerLink);
      }
      this.detail.showModal();
    }
  }
  customElements.define("dta-pipeline", PipelineDiagram);
})();
