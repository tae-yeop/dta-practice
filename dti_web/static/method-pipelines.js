/* A–I method families and proposed owners from docs/DTI.md. */
const DtaMethodMap = (() => {
  "use strict";
  const owners = {
    preparation: ["입력 준비 에이전트", "Evidence & Preparation Agent"],
    pair: ["쌍별 예측 에이전트", "Pairwise DTI Agent"],
    embedding: ["임베딩 검색 에이전트", "Embedding Retrieval Agent"],
    structure: ["구조 예측 에이전트", "Structure-aware Agent"],
    docking: ["도킹 에이전트", "Docking Agent"],
    folding: ["공동 접힘 에이전트", "Co-folding Agent"],
    scoring: ["친화도 평가 에이전트", "Affinity Scoring Agent"],
    network: ["생물 근거 에이전트", "Biological Evidence Agent"],
    physics: ["자유에너지 에이전트", "Physics Refinement Agent"],
    validation: ["검증·판정 에이전트", "Validation & Adjudication"]
  };
  const modules = {};
  function add(id, name, role, state, executor, output, description, lane, depth) {
    const [owner, roleName] = owners[role];
    modules[id] = {name, owner, roleName, state, executor, output, description, lane, depth};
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
  add("C2","C2 · 포켓 임베딩","embedding","planned",null,"3D 포켓–화합물 유사도",
    "표적 구조에서 포켓을 준비한 후 화합물 표현과 비교해 후보를 검색하는 경로입니다.",1,3);
  add("D","D · 구조 기반 DTA","structure","planned",null,"3D 표적을 반영한 DTI·DTA 예측",
    "약물 그래프와 단백질 3D 구조를 입력으로 받아 별도의 결합 자세 생성 없이 쌍을 평가합니다.",2,3);
  add("E1","E1 · 탐색 도킹","docking","planned",null,"탐색한 결합 자세와 순위",
    "준비된 수용체·포켓과 리간드로 결합 자세를 탐색합니다. 생성된 좌표는 자세 검증으로 전달합니다.",3,3);
  add("E2","E2 · 생성형 도킹","docking","planned",null,"생성한 결합 자세 후보",
    "단백질 구조와 리간드에서 결합 자세 후보를 생성하고, 자세 검증을 통과한 후보를 점수화합니다.",4,3);
  add("F","F · 복합체 공동 접힘","folding","ready","Boltz-2","예측 복합체 CIF·구조 신뢰도·모델 출력",
    "단백질 서열과 화합물로 복합체를 예측합니다. 구조와 모델 고유의 친화도 출력을 근거로 보관하고, 설계상 좌표는 자세 검증에도 전달합니다.",3,2);
  add("G","G · 친화도 점수화","scoring","planned",null,"검증된 자세별 점수와 순위",
    "외부 도킹 자세나 복합체를 공통 입력으로 받는 점수화 경로입니다. 현재 Boltz-2가 자체 복합체에서 반환하는 친화도는 F 경로의 출력입니다.",3.5,5);
  add("H","H · 생물 네트워크","network","planned",null,"네트워크 연결과 생물학적 근거",
    "화합물·표적·질병 사이의 연결을 조회해 출처와 함께 전달합니다. 현재 프로파일러의 PubChem 실험 조회와 별도로 설계된 분석 경로입니다.",4,2);
  add("I","I · 자유에너지","physics","planned",null,"자유에너지 추정값과 불확실성",
    "정밀 비교가 필요하고 비교할 복합체와 계산 예산을 확보한 경우에 수행합니다. 추정값과 수렴 진단을 근거 통합으로 전달합니다.",3,7);
  add("poseQC","결합 자세 검증","validation","planned",null,"검증된 자세·검사 결과",
    "탐색 도킹, 생성형 도킹, 공동 접힘에서 받은 좌표의 적합성을 검사합니다. 통과한 자세를 친화도 점수화에 넘깁니다.",3.5,4);
  add("precision","정밀 비교 필요?","validation","planned",null,"자유에너지 계산 여부",
    "정밀 비교가 필요하면 자유에너지 계산을 요청하고, 현재 근거로 충분하면 바로 통합합니다.",3.5,6);
  add("integrate","근거 통합","validation","partial","모델별 결과 수집기","출처·척도·검증 상태를 갖춘 근거 묶음",
    "현재는 모델별 출력과 오류를 보존합니다. 계획된 통합 단계에서는 지표가 호환되는 결과끼리 비교하고 실험·구조·네트워크 근거와 불일치를 기록합니다.",2,8.45);
  add("conclusion","결합 예측·근거 보고","validation","planned",null,"결합 예측·신뢰도·불일치 또는 보류 사유",
    "표적·실험 지표별 근거, 불확실성, 해결되지 않은 충돌을 최종 보고에 함께 표시합니다.",2,9.45);

  const routes = ["A","B","C1","C2","D","E1","E2","F","G","H","I"];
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

  const graph = {title:"분석 경로", caption:"전문 에이전트 배치안 · 실행 총괄은 오케스트레이터, 추가 검증은 검증 계획 에이전트", responsibility:"담당", edges:dependencies};
  function layout(focus, horizontal) {
    const filtered = focus !== "all";
    let edges = dependencies;
    let ids = Object.keys(modules);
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
    const coordinates = {};
    let laneCount = 5, lastDepth = 9.45;
    if (filtered) {
      const depths = [...new Set(ids.map(id => modules[id].depth))].sort((a,b) => a-b);
      const levels = depths.map(depth => ids.filter(id => modules[id].depth === depth).sort((a,b) => modules[a].lane-modules[b].lane));
      laneCount = Math.max(...levels.map(level => level.length));
      levels.forEach((level, depth) => level.forEach((id,lane) => {
        coordinates[id] = [lane + (laneCount-level.length)/2,depth];
      }));
      lastDepth = levels.length-1;
    } else {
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
  return {modules, graph, routes, layout};
})();
