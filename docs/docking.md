# 포켓 도킹

도킹 입력은 화합물 SMILES, 전체 표적 서열, 해당 서열에 등록한 수용체 PDBQT와 검색 상자다. `GNINA`와 `Vina`는 서로 다른 엔진 ID를 사용한다. 라우터의 `docking` 목적은 설치 상태·포켓·예산이 맞는 엔진 하나를 추천한다. 특정 엔진을 쓰려면 모델 선택에서 직접 지정한다.

## 카페인과 사람 A2A 수용체로 실행

프로젝트 환경에 `requirements/runtime.txt`를 설치한다. 아래 명령은 프로젝트 환경을 활성화한 상태에서 실행한다.

```powershell
python scripts/prepare_docking_pocket.py
python -m dti_tool prepare-model --model Vina
$pair = Get-Content -Raw examples/requests/caffeine-a2a.json | ConvertFrom-Json
$pair | Add-Member -NotePropertyName model -NotePropertyValue Vina
$pair | ConvertTo-Json | python -m dti_tool predict --input -
```

예제 준비 명령은 저장소에 포함된 4EIY 좌표 해시를 확인한 뒤 체인 A의 단백질을 고정 수용체로 변환한다. 결합된 ZMA의 좌표 범위에 각 방향으로 6 Å 여유를 더해 포켓을 정한다. 도킹 시 ZMA, 결정수, 이온과 지질은 제거한다. 실험 구조는 키메라 구성체이며 이 절차는 한 가지 고정 구조와 양성자화 상태를 사용한다. [4EIY 구조](https://www.rcsb.org/structure/4EIY)

GNINA는 Linux x86-64에서 같은 프로젝트 환경과 포켓을 준비하고 `python -m dti_tool prepare-model --model GNINA`를 실행한다. 약 1.43 GB의 공식 1.3.2 바이너리를 명시적으로 설치한다. 모델 선택 값은 `GNINA`다. Vina 1.2.7은 Windows와 Linux x86-64 CPU를 지원한다. 두 엔진 모두 설치 시 고정한 SHA-256을 검증하며, 추론은 로컬 파일만 사용한다. [GNINA 배포](https://github.com/gnina/gnina/releases/tag/v1.3.2) · [Vina 배포](https://github.com/forlilab/AutoDock-Vina/releases/tag/v1.2.7)

## 이부프로펜과 사람 COX-1로 실행

`python scripts/prepare_docking_pocket.py --target cox1`을 실행하면 사람 PTGS1(P23219) 서열에 포켓이 등록된다. 워크벤치에서 ‘이부프로펜–COX-1’ 예시의 입력을 다시 분석하고 Vina를 선택한다.

수용체는 저장소에 포함된 사람 COX-1 실험 구조 6Y3C의 A 사슬이다. COX-1의 이부프로펜 결합 부위 문헌을 근거로 Arg120 CZ, Tyr355 OH, Tyr385 OH, Ser530 OG를 선택했다. 이 네 원자의 **6Y3C 좌표**를 감싸는 상자에 각 면으로 8 Å를 더한다. 이는 리간드와 헴이 없는 고정 수용체에서 자세를 탐색하는 설정이다. 기본 예시 SMILES는 이부프로펜의 입체형을 지정하지 않으며, 한 번의 실행은 생성된 리간드 입체구조 하나를 평가한다. [사람 COX-1 구조](https://www.rcsb.org/structure/6Y3C) · [COX-1과 이부프로펜의 접촉 잔기](https://journals.iucr.org/m/issues/2025/02/00/pen5007/)

## 다른 표적 등록

워크벤치에서 ‘도킹 자세와 점수’를 선택하면 기존 포켓을 우선 사용한다. 입력 제한 중 포켓만 미등록이고 실행 가능한 엔진이 있으면 **포켓 준비 후 분석 실행** 버튼이 표시된다. 실행 추적에서 준비 상태를 볼 수 있다. 준비에 실패하면 해당 모델에 오류가 기록되며 다른 선택 모델은 계속 실행된다.

준비 작업은 번들 실험 구조를 우선 사용한다. 사람 CA2(P00918)에는 [5C8I](https://www.rcsb.org/structure/5C8I) A 사슬의 methazolamide(MZM) 좌표를 사용한다. 수용체에서 MZM과 결정수를 제거하고 포켓의 Zn을 보존한다. MZM 입력은 알려진 결합 부위에서의 재도킹이다. 기본 Vina 점수는 금속 배위나 실험 친화도의 검증값이 아니다.

번들 참조가 없으면 RCSB에서 표적 accession 또는 입력 서열로 검색한다. 친화도 주석이 있는 실험 구조 후보 최대 6건을 검사하고, 입력과 일치하는 사슬 또는 연속 도메인에 참조 리간드가 접촉하는지 확인한다. 선택한 구조, 참조 리간드, 접촉 잔기, 금속, 검색 영역, 파일 해시는 포켓 기록에 남는다. 알려진 부위를 찾지 못하면 구조 또는 부위 지정이 필요하다고 표시한다. 추론과 블라인드 평가에서는 구조를 다운로드하지 않는다.

```powershell
.\.venv\Scripts\python scripts/prepare_docking_pocket.py --input examples/requests/methazolamide-ca2.json
.\.venv\Scripts\python scripts/prepare_docking_pocket.py --input pair.json --online
.\.venv\Scripts\python scripts/prepare_docking_pocket.py --input pair.json --cif structure.cif --chain A --ligand MZM
```

자동 준비 자료는 서열 및 구조·부위·준비 결과의 해시로 저장하고 같은 표적의 후속 입력에서 재사용한다. 한 서열에 대한 기본 부위와 다른 부위를 시험하려면 별도의 `DTI_DOCKING_POCKETS`를 지정한다.

`DTI_DOCKING_POCKETS` 또는 기본 `.model-cache/docking-pockets` 아래에 정규화한 전체 단백질 서열의 SHA-256으로 디렉터리를 만든다. 예제가 생성한 `receptor.pdbqt`와 `pocket.json`이 등록 형식이다. 수용체 파일은 리간드를 제거하고 필요한 보조인자와 양성자화 상태를 검토해 준비한다.

| pocket.json 필드 | 내용 |
|---|---|
| `sequence_sha256`, `receptor_sha256` | 공백 제거·대문자 변환한 서열과 수용체 파일의 해시 |
| `source`, `chain`, `site` | 구조 출처, 대상 사슬, 결합 부위의 근거 |
| `center`, `size` | 수용체와 같은 좌표계의 x·y·z 중심과 양의 상자 길이(Å) |

## 결과 읽기

GNINA는 기본 CNN 앙상블로 자세를 재평가한다. 첫 자세의 CNNaffinity를 대표값으로 저장하고, 각 자세의 CNNscore와 경험적 에너지를 함께 보존한다. Vina는 에너지가 낮은 자세부터 정렬한다. 출력에는 원본 자세 파일, 포켓 출처와 상자, 시드, 엔진 해시, 실행 명령이 들어 있다. 결과 화면의 **도킹 자세 다운로드**에서 GNINA SDF 또는 Vina PDBQT를 받는다. [GNINA](https://github.com/gnina/gnina) · [AutoDock Vina](https://vina.scripps.edu/)

**실험·예측 근거 비교**에서는 도킹 점수가 모델 고유 척도로 남는다. GNINA의 CNNaffinity는 pK 척도로 학습한 예측값이다. 같은 표적과 포켓의 자세 순위를 해석할 수 있으며, 실험 IC50·Ki·Kd와 수치 오차를 계산하려면 해당 지표에 대한 별도 검증이 필요하다. [GNINA 모델과 출력 정의](https://pmc.ncbi.nlm.nih.gov/articles/PMC8191141/)
