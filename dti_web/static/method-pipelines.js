/* A–I is the method catalogue. The two accountable agents belong to the proposed design. */
const DtaMethodMap = (() => {
  "use strict";
  const agents = {orchestrator:"오케스트레이터", verifier:"검증 계획 에이전트"};
  const tasks = {
    preparation:"입력·근거 준비", pair:"약물–표적 쌍 예측", embedding:"표현 비교·검색",
    structure:"구조 기반 예측", docking:"결합 자세 생성", folding:"복합체 구조 예측",
    scoring:"자세별 점수 비교", network:"생물학적 맥락 조사", physics:"자유에너지 계산",
    validation:"검증·판정"
  };
  const modules = {};
  function add(id, name, role, state, executor, output, description, lane, depth, owner = agents.orchestrator) {
    modules[id] = {name, owner, task:tasks[role], state, executor, output, description, lane, depth};
  }
  add("input","SMILES + 단백질 서열","preparation","ready","웹·CLI·MCP","화합물과 표적의 입력 쌍",
    "화합물 SMILES와 단백질 전체 서열을 한 쌍으로 받습니다.",2,0);
  add("normalize","입력 정규화·검증","preparation","ready","입력 프로파일러","구조 식별자·정규화 서열·입력 조건",
    "입력을 식별하고 분자와 서열을 검사합니다. 목적과 입력 조건에 따라 사용할 분석 경로를 선택합니다.",2,1);
  add("protein3d","단백질 3D 확보","preparation","partial","입력 프로파일러","구조 ID·사슬·관측 범위",
    "카탈로그 표적의 참조 구조와 공개 접촉 기록을 조회할 수 있습니다. 임의 표적의 수용체·포켓 준비는 개발 대상입니다.",2,2);
  add("A","A · 서열 예측","pair","ready","DeepPurpose CNN","서열 기반 원시 DTA 점수",
    "SMILES와 단백질 서열을 CNN으로 인코딩합니다. 현재 체크포인트의 실험 지표는 미확인입니다.",0.54,5);
  add("B","B · 분자 그래프","pair","ready","DeepPurpose MPNN","그래프 기반 원시 DTA 점수",
    "약물의 2D 분자 그래프와 단백질 서열을 사용합니다. 사용한 체크포인트와 원시 점수를 함께 기록합니다.",1.5,6);
  add("C1","C1 · 서열 임베딩","embedding","partial","ConPLex","쌍별 상호작용 점수·후보 검색 순위",
    "ConPLex의 쌍별 코사인 유사도는 실행할 수 있습니다. 임베딩 색인과 전체 후보에서 상위 결과를 검색하는 기능은 계획 단계입니다.",0,4);
  add("C2","C2 · 포켓 임베딩","embedding","candidate",null,"3D 포켓–화합물 유사도",
    "표적 구조에서 포켓을 준비한 후 화합물 표현과 비교해 후보를 검색하는 경로입니다.",1,3);
  add("D","D · 구조 기반 DTA","structure","ready","CASTER-DTA","예측 pKd · 표적 구조와 사슬",
    "약물의 2D 그래프와 등록된 단백질 사슬의 3D 좌표로 해리상수를 예측합니다.",2,3);
  add("E1","E1 · 탐색 도킹","docking","ready","GNINA / AutoDock Vina","자세별 점수와 좌표 파일",
    "등록된 수용체와 포켓에서 리간드 자세를 탐색합니다. GNINA는 CNNaffinity와 CNNscore, Vina는 도킹 에너지를 반환합니다.",3,3);
  add("E2","E2 · 생성형 도킹","docking","candidate",null,"생성한 결합 자세 후보",
    "단백질 구조와 리간드에서 결합 자세 후보를 생성하고, 자세 검증을 통과한 후보를 점수화합니다.",4,3);
  add("F","F · 복합체 공동 접힘","folding","ready","Boltz-2","예측 복합체 CIF·구조 신뢰도·모델 출력",
    "단백질 서열과 화합물로 복합체를 예측합니다. 구조와 모델 고유의 친화도 출력을 근거로 보관하고, 설계상 좌표는 자세 검증에도 전달합니다.",3,2);
  add("G","G · 친화도 점수화","scoring","ready","RF-Score v1","원본 자세별 pK · 순위",
    "저장된 Vina·GNINA 자세와 당시 수용체의 원자 접촉으로 친화도를 예측합니다. 결과에서 원본 자세 번호와 도킹 점수를 확인할 수 있습니다.",3.5,5,agents.verifier);
  add("H","H · 생물 네트워크","network","candidate",null,"네트워크 연결과 생물학적 근거",
    "화합물·표적·질병 사이의 연결을 조회해 출처와 함께 전달합니다. 현재 프로파일러의 PubChem 실험 조회와 별도로 설계된 분석 경로입니다.",4,2);
  add("I","I · 자유에너지","physics","candidate",null,"자유에너지 추정값과 불확실성",
    "정밀 비교가 필요하고 비교할 복합체와 계산 예산을 확보한 경우에 수행합니다. 추정값과 수렴 진단을 근거 통합으로 전달합니다.",3,7,agents.verifier);
  add("poseQC","결합 자세 검증","validation","partial","RF-Score 입력 검사","좌표·수용체 확인과 접촉 거리 검사",
    "저장된 탐색 도킹 자세의 좌표와 수용체를 확인하고 최근접 원자 접촉을 검사합니다. 입체화학·결합 변형 검증은 계획 단계입니다.",3.5,4,agents.verifier);
  add("precision","정밀 비교 필요?","validation","planned",null,"자유에너지 계산 여부",
    "비교할 복합체와 계산 예산을 검토해 자유에너지 계산을 요청하거나 현재 근거를 통합 단계로 반환합니다.",3.5,6,agents.verifier);
  add("integrate","근거 통합","validation","partial","모델별 결과 수집기","출처·척도·검증 상태를 갖춘 근거 묶음",
    "실행 결과와 실험 측정값에 원래 지표, 단위, 출처를 붙여 최종 판정 입력으로 저장합니다.",2,8.45);
  add("conclusion","최종 결합 판정","validation","ready","Codex 판정 에이전트","Kd 기준 충족·미달 예측 또는 판정 보류",
    "Codex가 해당 실행의 근거를 읽고 실험 Kd가 1 µM 이하일지 판정합니다. 인용한 관측값과 보류 사유를 결과 화면에 표시합니다.",2,9.45);

  const criteria = {
    A:"후보 순위를 비교할 때 CNN 또는 MPNN 중 적격 모델 하나를 선택합니다.",
    B:"후보 순위에 약물의 분자 그래프 표현을 사용할 때 선택할 수 있습니다.",
    C1:"한 쌍의 상호작용 점수는 ConPLex로 구합니다. 후보 라이브러리 검색에는 별도 색인이 필요합니다.",
    C2:"표적의 결합 포켓이 정해져 있고 포켓에 맞는 후보를 검색할 때 검토합니다.",
    D:"이용 가능한 표적 3D 구조가 있고 서열 기준선 대비 이득을 평가할 때 검토합니다.",
    E1:"표적 서열에 맞는 수용체와 포켓이 준비되어 있고 도킹 자세·점수를 요청할 때 선택합니다.",
    E2:"생성된 자세를 탐색 도킹 기준선과 비교할 연구 과제가 있을 때 검토합니다.",
    F:"구조 조회에서 일치하는 자세를 찾지 못했거나 Boltz-2의 IC50 예측값을 요청했을 때 선택합니다.",
    G:"서로 다른 도구가 만든 자세를 같은 기준으로 비교해야 할 때 검토합니다.",
    H:"질병·경로·표적 네트워크가 연구 질문에 포함될 때 검토합니다. 기존 실험값은 입력 프로파일에서 조회합니다.",
    I:"비교할 리간드와 복합체, 계산 예산이 정해진 자유에너지 연구에 사용합니다."
  };
  const routes = Object.keys(criteria);
  // Bends are in lane/depth units; the same dependency graph can be laid out in either direction.
  const dependencies = [];
  function connect(from, to, family = "common", via = [], ports = [.5,.5], label = "") {
    dependencies.push({from,to,kind:family,via,ports,label});
  }
  connect("input","normalize");
  connect("normalize","A","A",[[0.54,1.44]],[.20,.5]);
  connect("normalize","B","B",[[1.52,1.56],[1.52,5.55],[1.5,5.55]],[.36,.5]);
  connect("normalize","C1","C1",[[0,1.36]],[.09,.5]);
  connect("normalize","protein3d");
  connect("normalize","F","F",[[3,1.55]],[.67,.5]);
  connect("normalize","H","H",[[4,1.40]],[.89,.5]);
  connect("protein3d","C2","C2",[[1,2.48]],[.18,.5]);
  connect("protein3d","D","D");
  connect("protein3d","E1","E1",[[3,2.55]],[.69,.5]);
  connect("protein3d","E2","E2",[[4,2.39]],[.86,.5]);
  connect("E1","poseQC","E1",[[3,3.55],[3.25,3.55]],[.5,.20]);
  connect("E2","poseQC","E2",[[4,3.55],[3.75,3.55]],[.5,.80]);
  connect("F","poseQC","F",[[3.50,2.32],[3.50,3.57]],[.78,.5]);
  connect("poseQC","G","G");
  connect("G","precision","G");
  connect("precision","I","I",[[3,6.5]],[.26,.5],"예");
  connect("precision","integrate","G",[[3.76,6.50],[3.76,8.00]],[.78,.85],"아니오");
  connect("C1","integrate","C1",[[0,7.38]],[.5,.06]);
  connect("A","integrate","A",[[0.54,7.46]],[.5,.16]);
  connect("C2","integrate","C2",[[1,7.55]],[.5,.27]);
  connect("B","integrate","B",[[1.5,7.64]],[.5,.38]);
  connect("D","integrate","D");
  connect("F","integrate","F",[[2.50,2.32],[2.50,7.81]],[.21,.62]);
  connect("I","integrate","I",[[3,7.91]],[.5,.73]);
  connect("H","integrate","H",[[4.50,2.31],[4.50,8.10]],[.85,.96]);
  connect("integrate","conclusion");

  const graph = {title:"분석 경로", caption:"A–I 방법 카탈로그 · 각 방법을 선택하면 사용 조건을 볼 수 있습니다.", responsibility:"설계 책임", edges:dependencies};

  const purposes = {
    measurements:{name:"기존 실험값", input:"화합물·표적 식별자", method:"실험 기록 대조", output:"조건별 실험 측정값", scale:"Ki · Kd · IC50 · EC50", caption:"측정 지표와 실험 조건이 맞는 기록을 원문 출처와 함께 확인합니다."},
    interaction:{name:"상호작용 점수", model:"pairScore", family:"C1", input:"화합물·표적 서열", method:"분자·서열 표현 비교", output:"상호작용 점수", scale:"코사인 유사도 · 무단위", caption:"ConPLex가 한 쌍의 표현을 비교합니다. 값이 클수록 모델이 더 높은 상호작용 점수를 부여한 쌍입니다."},
    ranking:{name:"후보 순위", input:"화합물·표적 서열", method:"서열·그래프 DTA", output:"후보 비교용 점수", scale:"모델 고유 척도", caption:"CNN 또는 MPNN으로 한 쌍의 원시 점수를 계산합니다. 후보 간 비교에는 같은 모델을 사용하며, 체크포인트의 실험 지표는 미확인입니다."},
    structure_dta:{name:"구조 기반 친화도", model:"D", family:"D", input:"화합물·표적 3D 사슬", method:"구조 기반 DTA", output:"예측 결합 친화도", scale:"pKd · −log₁₀(Kd/M)", caption:"CASTER-DTA가 약물 그래프와 서열이 일치하는 표적 사슬의 좌표로 결합 해리 상수를 예측합니다."},
    ic50_prediction:{name:"IC50 예측", model:"F", family:"F", input:"화합물·표적 서열", method:"복합체·활성 예측", output:"예측 억제 농도", scale:"log₁₀(IC50/µM)", caption:"Boltz-2가 예측한 IC50를 로그 척도로 기록합니다. 억제 농도는 같은 척도의 실험값과 비교할 수 있습니다."},
    pose:{name:"결합 자세", model:"F", family:"F", input:"화합물·표적 서열", method:"실험 구조 대조·공동 접힘", output:"복합체 3D 구조", scale:"실험 PDB 또는 예측 CIF", caption:"동일 리간드와 표적 사슬의 실험 구조를 먼저 찾습니다. 일치 기록이 없으면 Boltz-2 복합체 예측을 검토합니다."},
    docking:{name:"포켓 도킹", model:"E1", family:"E1", input:"리간드·표적 서열", method:"포켓 준비·자세 탐색", output:"도킹 자세와 점수", scale:"자세 좌표 · 엔진별 점수", caption:"등록된 포켓을 재사용하거나 실험 구조의 결합 부위에서 포켓을 준비합니다. Vina 또는 GNINA로 자세를 탐색하고 저장된 자세는 RF-Score로 추가 평가할 수 있습니다."}
  };
  function purposeFlow(id) {
    const purpose = purposes[id];
    const measurements = id === "measurements";
    const middle = measurements ? 0 : .5;
    const coordinates = {profile:[middle,0], router:[middle,1]};
    const edges = [];
    function link(from,to,kind = "common",via = [],ports = [.5,.5],label = "") {
      edges.push({from,to,kind,via,ports,label});
    }
    link("profile","router");
    if (measurements) {
      coordinates.database = [1,1];
      coordinates.router = [0,2];
      coordinates.routeEnd = [0,3];
      link("profile","database","common",[[1,.5]],[.8,.5],"갱신 요청");
      link("database","router","common",[[.28,1.5]],[.5,.8],"갱신된 근거");
      link("router","routeEnd");
    } else {
      const stop = id === "pose" ? "routeEnd" : "noCandidate";
      coordinates[stop] = [0,2];
      coordinates.workers = [1,2];
      link("router",stop,"common",[[0,1.5]],[.25,.5]);
      link("router","workers","common",[[1,1.5]],[.75,.5]);
      const ranking = id === "ranking";
      const outputLane = ranking ? middle : 1;
      coordinates.collector = [outputLane,4];
      if (ranking) {
        coordinates.A = [0,3];
        coordinates.B = [1,3];
        link("workers","A","A",[[0,2.5]],[.25,.5]);
        link("workers","B","B");
        link("A","collector","A",[[middle-.16,3.5]],[.5,.32]);
        link("B","collector","B",[[middle+.16,3.5]],[.5,.68]);
      } else {
        coordinates[purpose.model] = [1,3];
        link("workers",purpose.model,purpose.family);
        link(purpose.model,"collector",purpose.family);
      }
      coordinates.harmonize = [outputLane,5];
      coordinates.history = [outputLane,6];
      link("collector","harmonize");
      link("harmonize","history");
      if (id === "docking") {
        coordinates.G = [outputLane,7];
        link("history","G","G",[],[.5,.5],"선택 · 저장된 자세 재점수화");
      }
    }
    return {coordinates,edges,laneCount:2,lastDepth:Math.max(...Object.values(coordinates).map(p => p[1]))};
  }

  function layout(focus, horizontal) {
    const purpose = Object.hasOwn(purposes,focus) ? purposeFlow(focus) : null;
    const filtered = !purpose && focus !== "all";
    let edges = purpose?.edges || dependencies;
    let ids = Object.keys(purpose?.coordinates || modules);
    if (filtered) {
      // Include ancestors and descendants of the selected method, without crossing into siblings at a join.
      const selected = new Set([focus]);
      const selectedEdges = new Set();
      function walk(id, backwards, seen) {
        for (const edge of dependencies) {
          if ((backwards ? edge.to : edge.from) !== id) continue;
          selectedEdges.add(edge);
          const next = backwards ? edge.from : edge.to;
          if (seen.has(next)) continue;
          seen.add(next);
          selected.add(next);
          walk(next, backwards, seen);
        }
      }
      walk(focus,true,new Set([focus]));
      walk(focus,false,new Set([focus]));
      ids = ids.filter(id => selected.has(id));
      edges = dependencies.filter(edge => selectedEdges.has(edge));
    }
    const boxes = {};
    const coordinates = purpose?.coordinates || {};
    let laneCount = purpose?.laneCount ?? 5, lastDepth = purpose?.lastDepth ?? 9.45;
    if (filtered) {
      const depths = [...new Set(ids.map(id => modules[id].depth))].sort((a,b) => a-b);
      const levels = depths.map(depth => ids.filter(id => modules[id].depth === depth).sort((a,b) => modules[a].lane-modules[b].lane));
      laneCount = Math.max(...levels.map(level => level.length));
      levels.forEach((level, depth) => level.forEach((id,lane) => {
        coordinates[id] = [lane + (laneCount-level.length)/2,depth];
      }));
      lastDepth = levels.length-1;
    } else if (!purpose) {
      for (const id of ids) coordinates[id] = [modules[id].lane,modules[id].depth];
    }
    const w = 184, h = 64;
    const laneStep = horizontal ? 102 : 205, depthStep = horizontal ? 300 : 122;
    const laneMargin = horizontal ? 58 : 119, depthMargin = horizontal ? 108 : 50;
    function point(lane,depth) {
      const across = laneMargin + lane*laneStep, along = depthMargin + depth*depthStep;
      return horizontal ? [along,across] : [across,along];
    }
    for (const id of ids) {
      const [cx,cy] = point(...coordinates[id]);
      boxes[id] = {x:cx-w/2,y:cy-h/2,w};
    }
    const bypasses = filtered ? edges.filter(e => coordinates[e.to][1]-coordinates[e.from][1] > 1) : [];
    const crossHalf = (horizontal ? h : w)/2;
    const railOffset = crossHalf + 17;
    const gutter = bypasses.length ? Math.max(0,railOffset + 18*bypasses.length - laneMargin + 12) : 0;
    const acrossSize = 2*laneMargin + (laneCount-1)*laneStep + gutter;
    const alongSize = 2*depthMargin + lastDepth*depthStep;
    const lines = edges.map(edge => {
      const [startLane,startDepth] = coordinates[edge.from], [endLane,endDepth] = coordinates[edge.to];
      const [outPort,inPort] = filtered ? [.5,.5] : edge.ports;
      const crossFraction = (horizontal ? h : w)/laneStep;
      const endFraction = (horizontal ? w : h)/(2*depthStep);
      const start = [startLane+(outPort-.5)*crossFraction,startDepth+endFraction];
      const end = [endLane+(inPort-.5)*crossFraction,endDepth-endFraction];
      let bends = edge.via;
      if (filtered) {
        bends = [];
        if (endDepth-startDepth > 1) {
          const rail = laneCount-1 + (railOffset + 18*bypasses.indexOf(edge))/laneStep;
          bends = [[rail,startDepth+.5],[rail,endDepth-.5]];
        } else if (startLane !== endLane) {
          bends = [[endLane,(startDepth+endDepth)/2]];
        }
      }
      const path = [start];
      for (const bend of bends) {
        const last = path[path.length-1];
        path.push([last[0],bend[1]],bend);
      }
      const last = path[path.length-1];
      if (Math.abs(last[0]-end[0]) > .0001) path.push([end[0],last[1]]);
      path.push(end);
      const points = path.map(p => point(...p).join(",")).join(" ");
      const labelAnchor = edge.label ? point(...(bends[0] || [start[0],startDepth+.5])) : null;
      const at = labelAnchor && [labelAnchor[0] + (horizontal ? 0 : edge.label === "예" ? -14 : 12), labelAnchor[1]-5];
      return {...edge,points,at};
    });
    return {boxes,edges:lines,width:horizontal ? alongSize : acrossSize,height:horizontal ? acrossSize : alongSize};
  }
  return {agents, modules, graph, routes, criteria, purposes, layout};
})();
