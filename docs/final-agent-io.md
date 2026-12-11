# TOOL 실험의 최종 판정 에이전트 입출력

주 결론은 **모델 출력과 실험 결과가 이 화합물과 표적의 상호작용을 얼마나 뒷받침하는가**이다. Kd ≤ 1 µM에 대한 답은 결합 강도 평가용으로 별도 저장한다. `TOOL`은 입력 프로파일러, 라우터, 선택한 모델·도킹 엔진과 출력 정리 모듈을 사용하는 실험군이다. [입력 스키마](final-agent-input.schema.json) · [응답 스키마](final-agent-output.schema.json)

```text
SMILES·서열 → 입력 프로파일 → 라우터 → 모델·도킹 실행 결과 ─┐
              정책이 허용한 실험 기록 ────────────────────┴→ 출력 정리
                                                              ↓
              원래 샘플 + 과제 + 프로파일 특성 + 단계별 관측값·실패 사유
                                                              ↓
                                                     최종 판정 에이전트
                                                              ↓
                                              잠정 예측 · 최종 판정 · 근거 ID
                                                              ↓
                                                예측 확정 후 평가자가 정답 결합
```

## 실행

워크벤치에서는 파이프라인 실행이 성공하거나 일부 모델이 완료되면 저장된 입력 쌍, 모델별 관측값과 허용된 실험 측정값을 Codex에 보낸다. 워크벤치를 실행하는 계정에서 Codex CLI를 설치하고 `codex login`으로 ChatGPT에 로그인한다. **실행 계획 → 최종 판정 에이전트**에서 Codex 모델과 해당 모델이 지원하는 추론 강도를 선택한다. 기본값을 두면 서버의 `DTI_CODEX_MODEL` 또는 CLI 기본 모델과 그 모델의 기본 추론 강도를 사용한다. 호출에는 ChatGPT 계정의 Codex 사용량이 적용된다. 판정 전의 기존 실행과 실패한 호출은 결과 해석 화면에서 설정을 골라 저장된 근거로 판정할 수 있다. 요청한 모델과 추론 강도는 실행 로그와 판정 원본에 기록한다.

프로젝트 루트에서 `$python`을 프로젝트 가상환경으로 지정한다. 입력은 `sample_id`, `ligand_smiles`, `protein_sequence`가 든 객체다. 여러 샘플이 들어 있는 `blind_input.json`에서는 `--sample-id`로 하나를 고른다. 블라인드 ID는 정답이나 화합물 이름을 담지 않는 실험용 ID를 쓴다.

```powershell
$python = '.\.venv\Scripts\python.exe'
$sample = 'pilot-01'  # 입력 파일에 있는 ID
$prepared = & $python -m dti_tool final run --input blind_input.json --sample-id $sample --policy blind --purpose ranking | ConvertFrom-Json
$prepared.messages
```

`--purpose`는 동일 실행에서 만든 프로파일로 라우터를 호출한다. 기본 목적은 `ranking`이다. 실험 계획에서 모델을 지정했다면 `--models CNN_CNN_BindingDB MPNN_CNN_BindingDB`를 쓴다. 예산 안에 후보가 없으면 샘플과 생략 사유가 최종 입력에 들어간다.

도구와 검색이 꺼진 로컬 Chat Completions 모델이 떠 있으면 다음 명령으로 판정한다. 주소와 모델명은 해당 서버의 값으로 지정한다. `final run`에 같은 두 옵션을 주면 모델 실행부터 판정 저장까지 이어진다.

```powershell
& $python -m dti_tool final decide --id $prepared.run_id --judge-url $judgeUrl --judge-model $judgeModel
```

별도 판정 세션을 쓰는 경우 `messages`의 system·user 메시지 두 개만 순서대로 전달한다. 그 세션에서 받은 JSON은 아래 명령으로 저장한다. 응답 형식이나 근거 인용이 잘못되면 같은 입력으로 다시 제출할 수 있다. 최초로 수락한 판정은 실행당 하나다.

```powershell
& $python -m dti_tool final submit --id $prepared.run_id --input-sha256 $prepared.input_sha256 --input decision.json
```

과거 일반 실행은 `final prepare --id <run_id> --sample-id <sample_id> --policy with_assays`로 연다. 공개·로컬 실험 기록은 실행 시점의 스냅샷을 사용한다. 블라인드 실험은 `final run --policy blind`로 시작해야 한다.

블라인드 도킹에 허용할 포켓은 실험 전에 검토한다. `--pockets approvals.json`에 `{"포켓 매니페스트의 SHA-256": ["박스 정의에 쓴 리간드의 SMILES"]}` 형태로 등록한다. 리간드 없이 정의한 포켓은 빈 배열을 쓴다. 실행기는 원본 `pocket.json`과 수용체의 해시를 검사하고 평가 리간드가 참조 리간드와 일치하면 해당 포켓을 제외한다. 파일이 없으면 블라인드 도킹에 쓸 수 있는 포켓은 0개다.

실행 폴더의 `final-input.json`은 발송 메시지, 해시, 근거가 가리키는 원본 파일과 JSON 경로를 보관한다. `final-decision.json`은 수락된 응답과 입력 해시, 판정 경로를 보관한다. 로컬 모델 호출로 받았을 때는 요청·응답 모델명도 기록한다. 판정 서버가 종료되어도 `final decide`로 재시도할 수 있다.

## 에이전트가 받는 메시지

고정된 지침 한 개와 샘플 JSON 한 개를 전달한다. 지침에는 아래 지표의 의미, 판정·기권 규칙, 응답 필드를 넣는다. 샘플 JSON은 다음 필드로 구성한다.

> 모델에서 예측한 결과와 실험에서 관찰한 결과를 각각 해석하라. 모든 근거를 해당 지표와 조건에서 검토하고 결론을 지지하거나 약화하는 자료, 상충하는 자료, 참고용 점수를 구분하라. 같은 지표에 예측값과 측정값이 있다면 수치를 비교하라. 종합 결론과 결정적인 근거를 기록한 뒤 Kd 기준 충족 여부를 별도로 답하라.

| 필드 | 내용 |
|---|---|
| `mode`, `evidence_policy`, `task` | 실험군, 근거 사용 정책, 주 과제인 상호작용 종합 판정, 보조 Kd 기준과 단위 |
| `review_groups` | 확보한 Kd, Ki, IC₅₀, EC₅₀, 실험 복합체, 자세·도킹, 상호작용 점수, 순위 점수별 근거 ID |
| `sample` | 블라인드 파일의 `sample_id`, 전체 `ligand_smiles`, 전체 `protein_sequence`. 도구 호출부에서만 `ligand_smiles`를 `smiles`에 대응시킨다. |
| `profile` | 입력에서 계산한 중원자 수, 형식 전하, 서열 길이. 확보한 값만 넣는다. |
| `steps[]` | 샘플에서 실제로 실행했거나 라우팅에서 검토한 도구. 실행 ID, 도구명, 성공·실패·생략, 사유, 관측값, 확인된 주의 사항을 담는다. 같은 도구의 재실행은 별도 단계로 기록한다. |
| `measurements[]` | 블라인드에서는 빈 배열. 실험값 조회를 허용한 경우에는 지표·출처·관계식·원값·단위·nM 환산값·구성체 확인 상태를 보존한다. |
| `structures[]` | 구조 ID, PDB, 표적 사슬, 리간드 CCD, 출처, 리간드 일치 수준과 구성체 확인 상태. 블라인드에서는 빈 배열이다. 같은 PDB·사슬·CCD로 정한 포켓은 도킹 단계의 `pocket_source.structure_id`로 연결한다. |

### 도구 출력에서 관측값을 만드는 규칙

| 도구 | 전달할 관측값 | Kd 판정에서 읽는 방법 |
|---|---|---|
| CNN / MPNN | 각각의 `upstream_log_affinity` | 체크포인트의 실험 지표가 미확인인 회귀 점수 |
| CASTER-DTA | `pKd` 및 예측 Kd(nM) | 실험 표적 구조와 약물 그래프를 사용한 Kd 예측 |
| RF-Score v1 | `rfscore_pK`, 원본 도킹 자세 번호 | PDBbind의 여러 실험 지표를 학습한 자세별 친화도 점수 |
| ConPLex | `cosine_similarity` | 약물·표적 표현의 유사도 |
| Boltz-2 | `log10_IC50_uM`와 환산 IC50, `binding_probability`. 수치가 있으면 `structure_iptm` | IC50 예측, 모델의 binder 점수, 복합체 구조 품질을 각각 해석 |
| GNINA | 선택된 첫 자세의 `CNNaffinity`, `CNNscore`, `minimizedAffinity`와 자세 수 | 해당 자세의 pK 척도 예측, 자세 품질, 경험적 에너지 |
| Vina | 첫 자세의 `vina_energy`, 순위, 자세 수 | 사용한 수용체·포켓에서 계산한 도킹 에너지(kcal/mol) |

`result.harmonized.rows`에서 원시값·척도·보정 상태를 가져온다. 구조 품질은 개별 모델 결과의 `quality`에서 가져온다. 첫 자세의 대표값을 `prediction.raw_value`와 `poses[0]`에서 중복 수집하지 않는다. 같은 단계의 여러 지표는 같은 계산에서 나온 근거다. 도구별 점수의 평균을 구하거나 도킹·IC50 값을 Kd 기준에 직접 대입하지 않는다.

실패·생략 단계의 `observations`는 빈 배열이다. `reason`에는 예산 초과, 포켓 미등록, 실행 실패 등 확인된 사유를 넣는다. 조회 정책으로 금지한 실험값은 존재 여부나 개수도 전달하지 않는다. 모든 도구가 실패해도 본래 입력과 실패 사유를 담은 메시지를 만들 수 있다.

### 메시지 예시

저장된 카페인–A2A Vina 실행의 원시값을 사용해 **성공한 단계 하나가 들어가는 형식**을 나타냈다. `demo-01`은 설명용 ID다. 원래 실행은 일반 조회 환경에서 이뤄졌으므로 블라인드 실험 실적으로 집계할 수 없다.

```json
{
  "schema_version": "1.2",
  "mode": "TOOL",
  "evidence_policy": "blind",
  "task": {"primary": "interaction_synthesis", "endpoint": "Kd", "operator": "<=", "threshold": 1000, "unit": "nM"},
  "review_groups": {"pose": ["e1"]},
  "structures": [],
  "sample": {
    "sample_id": "demo-01",
    "ligand_smiles": "CN1C=NC2=C1C(=O)N(C(=O)N2C)C",
    "protein_sequence": "MPIMGSSVYITVELAIAVLAILGNVLVCWAVWLNSNLQNVTNYFVVSLAAADIAVGVLAIPFAITISTGFCAACHGCLFIACFVLVLTQSSIFSLLAIAIDRYIAIRIPLRYNGLVTGTRAKGIIAICWVLSFAIGLTPMLGWNNCGQPKEGKNHSQGCGEGQVACLFEDVVPMNYMVYFNFFACVLVPLLLMLGVYLRIFLAARRQLKQMESQPLPGERARSTLQKEVHAAKSLAIIVGLFALCWLPLHIINCFTFFCPDCSHAPLWLMYLAIVLSHTNSVVNPFIYAYRIREFRQTFRKIIRSHVLRQQEPFKAAGTSARVLAAHGSDGEQVSLRLNGHPPGVWANGSAPHPERRPNGYALGLVSGGSAQESQGNTGLPDVELLSHELKGVCPEPPGLDDPLAQDGAGVS"
  },
  "profile": {"heavy_atoms": 14, "formal_charge": 0, "protein_length": 412},
  "steps": [{
    "id": "s1", "tool": "Vina", "status": "success", "reason": null,
    "pose_count": 5, "flags": ["rigid_receptor"],
    "observations": [{
      "id": "e1", "metric": "vina_energy", "value": -6.111,
      "unit": "kcal/mol", "pose_rank": 1, "calibration": "not_calibrated"
    }]
  }],
  "measurements": []
}
```

## DTA에서 DTI를 판정하는 기준

이 파일럿은 실험 Kd ≤ 1 µM를 양성으로 정의한다. pKd 척도에서는 6 이상이며 경계값 6을 포함한다. 응답의 `NON_BINDING`은 이 과제에서 **1 µM 결합 강도 기준 미달**을 뜻한다. 원시 예측값과 단위는 판정 후에도 보존한다.

CASTER-DTA의 pKd 점추정은 잠정 방향을 제공한다. 해당 점추정만 있고 적용 가능한 보정 예측구간이 없으면 최종 판정은 `ABSTAIN`으로 두고 보정 정보 부족을 기록한다. 향후 pKd 예측구간 [L, U]가 제공되면 L ≥ 6일 때 기준 충족, U < 6일 때 기준 미달로 해석한다. L < 6 ≤ U이면 구간만으로는 판정을 확정하기 어렵다. 조회가 허용된 실험 Kd는 측정 대상과 부등호를 확인해 별도로 판정에 사용한다.

현재 입력 규격은 관측값의 보정 상태를 전달한다. 보정 구간을 생성하거나 전달하는 기능은 후속 작업이다. [프로젝트 조사 문서의 판정 규칙](<ChatGPT-DTA DTI 변환 조사-20261210-2128.md#5-2-본인-연구에-적용할-수-있는-구체적인-규칙>)

## 두 가지 근거 사용 정책

- **`blind`**가 ZERO_SHOT·CODING과 비교할 TOOL 조건이다. 실행 전부터 같은 쌍의 실험값·활성 라벨과 그 캐시를 프로파일링·라우팅·추가 검증에서 격리한다. 구조 도구를 쓰려면 사전에 허용한 수용체·포켓을 사용하고, 평가 리간드 자체의 실험 결합 자세로 포켓을 정하거나 자세를 선택한 경우는 분리한다. 최종 판정 호출에는 DB·웹·파일 도구 권한을 부여하지 않는다.
- **`with_assays`**는 공개 또는 로컬 측정값을 활용하는 근거 조사 조건이다. 같은 지표라도 실험 대상, 구성체, 부등호가 결론을 뒷받침하는지 확인한다. 예컨대 `Kd ≥ 1000 nM`은 경계값 자체가 양성이어서 이것만으로 음성을 확정할 수 없다. 이 조건의 성능은 블라인드 결과와 별도로 집계한다.

실행기는 샘플별로 `s1`, `e1` 같은 고유 ID를 발급하고 `sample_id → pair_id → run_id → 원본 행·모델 버전·좌표 파일` 대응표를 평가 로그에 보관한다. 최종 에이전트는 근거 ID를 인용한다. 원본 MCP 응답 전체, 입력 프로파일 전체, 파일 경로, DB 링크가 담긴 오류 문자열을 블라인드 프롬프트에 붙이면 금지한 정보를 다시 노출할 수 있다. JSON Schema는 메시지 모양을 검증하고, 실행기는 데이터 출처와 라우팅 경로를 검증한다.

## 에이전트가 돌려주는 결과

| 필드 | 규칙 |
|---|---|
| `sample_id`, `mode`, `evidence_policy` | 입력과 동일한 값 |
| `interaction` | 주 결론의 상태는 관찰(`OBSERVED`), 간접 지지(`SUPPORTED`), 상충(`CONFLICTING`), 해당 조건에서 반대 근거(`EVIDENCE_AGAINST`), 근거 부족(`INSUFFICIENT`)이다. `summary`와 `evidence_ids`에 종합 해석과 결정적 근거를 기록한다. |
| `interaction.model_summary`, `experimental_summary` | 모델 출력과 실험 결과에 대한 각각의 해석. 해당 출처에 근거가 없으면 `null` |
| `interaction.assessments` | 입력의 모든 `review_groups`에 대해 해석, 검토한 ID 전체, 상호작용에 대한 지지·반대·상충·참고 역할을 기록한다. |
| `tentative_prediction` | 기권 결정 전 잠정 방향. `BINDING`, `NON_BINDING`, 판단 자체가 불가능하면 `null` |
| `binding_score`, `confidence_score` | 각각 결합 가능성과 잠정 판단에 대한 신뢰의 자체 평가(0–1). 산출할 수 없으면 `null`. 최종 기권을 이유로 이미 산출한 점수를 지우지 않는다. |
| `final_prediction` | `BINDING`, `NON_BINDING`, `ABSTAIN`. 비기권이면 잠정 방향과 일치 |
| `supporting_evidence_ids`, `contradicting_evidence_ids` | 잠정 방향을 지지하거나 반박하는 관측·측정 ID. 입력에 존재하는 ID만 인용하며 같은 ID를 양쪽에 넣지 않는다. |
| `missing_information`, `abstain_reason` | 필요한 정보 목록. 기권이면 샘플별 사유가 필수이고, 비기권이면 `abstain_reason`은 `null` |

한 샘플에서 판정 메시지를 확정한 뒤 평가자가 `sample_id`로 정답을 결합한다. 실험 Kd가 있어야만 응답하는 규칙을 두면 블라인드 조건에서 모든 샘플이 기권하게 된다. 에이전트는 허용된 간접 근거로도 잠정 방향을 제시할 수 있고, 그 근거가 최종 이분 판정을 내리기에 충분한지는 별도로 판단한다.

이전 실행의 **저장된 결과로 상호작용 종합 판정**은 원래 모델 출력을 재사용해 새 판정을 별도 기록으로 저장한다. 기존 상호작용 판정이 있으면 해당 실행의 실험 자료를 사용한다. 상호작용 판정이 없던 초기 공개 실행은 카탈로그와 저장된 공개 조회 자료를 갱신한다. 블라인드 실행에는 원래의 블라인드 정책을 적용한다.
