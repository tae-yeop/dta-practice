"use strict";

const implementationGroups = [
  {
    state: "available", label: "구현됨", fields: ["현재 동작", "사용 조건"],
    modules: [
      ["입력 프로파일러", "웹·CLI·MCP", "입력 프로파일",
        "SMILES와 단백질 서열을 확인하고 분자 2D·3D 정보와 표적의 참조 구조를 담은 프로파일을 만듭니다.",
        "공개 DB를 조회하면 PubChem 실험 기록과 표적 사슬·리간드 접촉 기록을 수집합니다. 예측할 때는 저장된 근거를 재사용합니다."],
      ["모델 라우터", "웹·CLI·MCP", "추천과 제외 사유",
        "요청 목적, 입력 제약, 준비된 가중치와 시간 예산을 바탕으로 실험값 보고, 기존 구조 검토 또는 모델 실행을 제안합니다.",
        "추천 경로에서 규칙이 적용됩니다. 사용자가 직접 실행할 모델을 지정할 수도 있습니다."],
      ["모델 실행기", "예측 도구", "모델별 예측값",
        "선택한 CNN·MPNN·ConPLex·Boltz-2를 로컬에서 실행하고 모델별 결과와 실패 사유를 수집합니다.",
        "선택한 모델의 가중치가 필요합니다. 여러 모델을 지정하면 순서대로 실행합니다."],
      ["실행 기록", "실행 워커", "결과·이벤트 로그",
        "입력 프로파일, 모델별 결과와 호출 이벤트를 실행별로 저장합니다.",
        "추천을 적용한 웹 실행에는 모델 선택 근거도 남습니다. 실행 추적에서 호출 주체와 결과를 확인할 수 있습니다."]
    ]
  },
  {
    state: "partial", label: "일부 구현", fields: ["현재 동작", "다음 작업"],
    modules: [
      ["학습 중복·적용 범위", "입력 프로파일러", "중복·최근접 사례",
        "체크포인트의 학습 목록을 연결하면 동일 화합물·표적·입력 쌍과 최근접 사례를 조회합니다. 부분 목록에서 발견되지 않은 항목은 미확인으로 기록합니다.",
        "기준 체크포인트 하나의 학습 목록을 확보하고, 독립 실험값으로 유사도별 오차를 측정해 학습 분포 이탈(OOD) 판정 기준을 정합니다."],
      ["출력 비교", "예측 도구", "모델별 출력 척도",
        "모델별 원시 점수, 예측 대상과 출력 척도를 따로 기록합니다.",
        "출력 정리 모듈에서 측정 지표와 단위가 호환되는 값만 묶고, 변환 근거와 제외 사유를 남깁니다."]
    ]
  },
  {
    state: "planned", label: "계획", fields: ["구현할 기능", "완료 기준"],
    modules: [
      ["결합·구간 보정", "오케스트레이터", "예측구간·보고 판단",
        "같은 지표의 예측을 결합하고 독립 보정 데이터로 예측구간과 보고 보류 기준을 정합니다.",
        "최종 평가 세트에서 구간 포함률·폭과 보고율에 따른 오차를 재현할 수 있습니다."],
      ["오케스트레이터", "분석 요청자", "실행·검증 계획",
        "프로파일러와 라우터를 호출하고, 실행 결과와 남은 예산으로 검증 요청 또는 보고를 결정합니다.",
        "주어진 입력에서 선택한 도구, 판단 근거와 종료 사유가 하나의 실행 기록으로 이어집니다."],
      ["검증 계획 에이전트", "오케스트레이터", "검증 결과·보류 사유",
        "비교 가능한 예측이 충돌하거나 근거가 부족할 때 오케스트레이터의 요청을 받아 추가 검사를 선택합니다.",
        "검증 도구의 결과를 돌려주고, 예산을 다 쓰거나 근거가 부족하면 보류 사유를 남깁니다."],
      ["에이전트 효과 평가", "비교 실험 실행기", "품질·비용 비교표",
        "고정 파이프라인, 오케스트레이터 단독, 검증 에이전트를 추가한 구성을 같은 입력과 예산으로 비교합니다.",
        "새 화합물·새 표적에 대한 오차, 검증 누락, 불필요한 도구 호출과 계산 비용을 비교할 수 있습니다."]
    ]
  }
];

function openImplementationMap() {
  const map = element("div", undefined, "implementation-map");
  const choices = [];
  for (const group of implementationGroups) {
    const lane = element("section", undefined, "impl-lane " + group.state);
    const heading = element("h3", group.label);
    const list = element("div", undefined, "impl-nodes");
    for (const module of group.modules) {
      const button = element("button", module[0], "impl-node");
      button.type = "button";
      button.dataset.choice = String(choices.length);
      button.setAttribute("aria-controls", "impl-detail");
      list.append(button);
      choices.push({group, module});
    }
    lane.append(heading, list);
    map.append(lane);
  }
  const detail = element("section", undefined, "impl-detail");
  detail.id = "impl-detail";
  detail.setAttribute("aria-live", "polite");
  map.append(detail);
  openModal("구현 현황·개발 계획", [map]);

  // openModal clones its content. Bind to the buttons in the displayed dialog.
  const panel = $("modal-body").querySelector(".implementation-map");
  const buttons = [...panel.querySelectorAll(".impl-node")];
  function select(button) {
    const {group, module: [name, caller, output, description, condition]} = choices[Number(button.dataset.choice)];
    for (const item of buttons) item.setAttribute("aria-pressed", String(item === button));
    const path = element("div", undefined, "impl-path " + group.state);
    for (const [label, value] of [["호출 주체", caller], [group.label, name], ["산출물", output]]) {
      const stop = element("div");
      stop.append(element("small", label), element("strong", value));
      path.append(stop);
    }
    const facts = element("dl");
    facts.append(element("dt", group.fields[0]), element("dd", description),
      element("dt", group.fields[1]), element("dd", condition));
    $("impl-detail").replaceChildren(path, facts);
  }
  panel.addEventListener("click", event => {
    const button = event.target.closest(".impl-node");
    if (button) select(button);
  });
  select(panel.querySelector(".partial .impl-node"));
}
