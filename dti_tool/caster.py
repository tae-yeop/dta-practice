"""Pose-free CASTER-DTA with the published BindingDB Kd checkpoint."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
import gzip
from importlib.util import find_spec
import json
from pathlib import Path
import shutil
import subprocess
import sys
from tempfile import TemporaryDirectory
from urllib.request import urlopen

from .docking import checked_hash, restricted_structures
from .models import PROJECT, ToolError, model_dir
from .processes import process_options
from .profile_structures import structure_catalog

REVISION = "2fbe7a46b968184589984a34cf7966a75e9d53b3"
SOURCE = "https://github.com/rachitk/caster-dta"
WEIGHTS = "bestvalmodel_bindingdb_val0.6889_epoch01011.pt"
WEIGHTS_SHA = "77fda28bc8c99b7389514b404487c08e61191275aed6b8efcd9e31b3dffbcc2f"
BUNDLE_SHA = "bb0a237cdc2a1b55af24ad1933113c26659072c1e77bbfc353da4ac98543261c"
FILES = (["LICENSE"] + ["models/" + n + ".py" for n in
         ("gvp_layers", "joint_gnn", "model_utils", "molecule_gnn", "protein_gnn")]
         + ["utils/" + n + ".py" for n in ("create_graphs", "create_protein_features", "create_smiles_features",
                                            "protein_definitions", "smiles_definitions", "smiles_utils")]
         + ["pretrained_model_downstream/" + n for n in (WEIGHTS, "model_kwargs.json", "dataset_kwargs.json",
                                                         "dataset_rescale_params.json")])


def reference(sequence, blind=False):
    if blind or restricted_structures():
        raise ToolError("STRUCTURE_NOT_READY", "블라인드 실행에는 별도로 승인된 단백질 구조가 필요합니다.")
    digest = hashlib.sha256(sequence.encode("ascii")).hexdigest()
    try:
        catalog = structure_catalog()
    except (OSError, ValueError) as exc:
        raise ToolError("STRUCTURE_NOT_READY", "표적 구조 목록을 읽을 수 없습니다.") from exc
    for accession, entry in catalog.items():
        if entry["sequence_sha256"] == digest:
            path = PROJECT / "examples" / "structures" / (entry["pdb_id"] + ".cif.gz")
            try:
                digest = hashlib.sha256(gzip.decompress(path.read_bytes())).hexdigest()
            except (OSError, EOFError) as exc:
                raise ToolError("INVALID_STRUCTURE", "등록된 표적 좌표 파일을 읽을 수 없습니다.") from exc
            if digest != entry["cif_sha256"]:
                raise ToolError("INVALID_STRUCTURE", "등록된 표적 좌표 파일의 해시를 확인하세요.")
            return path, {**entry, "accession": accession}
    raise ToolError("STRUCTURE_NOT_READY", "이 서열에 등록된 단백질 3D 구조가 없습니다.")


def verify(folder):
    checksum = hashlib.sha256()
    for name in sorted(FILES):
        if not (folder / name).is_file():
            raise ToolError("MODEL_NOT_READY", "Run prepare-model --model CASTER_DTA first.")
        checksum.update(f"{name} {checked_hash(folder / name)}\n".encode())
    if checksum.hexdigest() != BUNDLE_SHA:
        raise ToolError("MODEL_INTEGRITY_ERROR", "CASTER-DTA code, config or checkpoint differs from the pinned release.")


def check():
    folder = model_dir("CASTER_DTA")
    verify(folder)
    if any(find_spec(m) is None for m in ("torch_scatter", "torch_geometric", "ipdb")):
        raise ToolError("DEPENDENCY_MISSING", "Install requirements/models/caster.txt in the project environment.")
    return folder, {"model": "CASTER_DTA", "revision": REVISION, "checkpoint_sha256": WEIGHTS_SHA, "source_url": SOURCE}


def prepare(archive=None):
    dest = model_dir("CASTER_DTA")
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=dest.parent) as tmp:
            staged = Path(tmp) / "caster"
            def fetch(name):
                target = staged / name
                target.parent.mkdir(parents=True, exist_ok=True)
                if archive:
                    shutil.copyfile(Path(archive) / name, target)
                else:
                    url = f"https://raw.githubusercontent.com/rachitk/caster-dta/{REVISION}/{name}"
                    with urlopen(url, timeout=60) as src, target.open("wb") as out:
                        shutil.copyfileobj(src, out)
            with ThreadPoolExecutor(max_workers=4) as pool:
                list(pool.map(fetch, FILES))
            verify(staged)
            try:
                staged.rename(dest)
            except OSError:
                if not dest.is_dir():
                    raise
    return check()[1]


def predict(smiles, sequence, device):
    folder, manifest = check()
    path, ref = reference(sequence)
    if device != "cpu":
        raise ToolError("UNSUPPORTED_DEVICE", "This CASTER-DTA adapter uses CPU.")
    params = {"folder": str(folder), "weights": WEIGHTS, "cif": str(path), "chain": ref["chain"],
              "accession": ref["accession"], "smiles": smiles}
    try:
        proc = subprocess.run([sys.executable, "-I", str(Path(__file__).with_name("caster_worker.py"))],
                              input=json.dumps(params), capture_output=True, text=True, timeout=300, **process_options())
    except subprocess.TimeoutExpired as exc:
        raise ToolError("INFERENCE_TIMEOUT", "CASTER-DTA exceeded its 300 s budget.") from exc
    if proc.returncode:
        raise ToolError("INFERENCE_FAILED", proc.stderr.strip()[-1200:] or "CASTER-DTA failed.")
    scored = json.loads(proc.stdout)
    return {"task": "structure_dta", "model": manifest, "execution": {"device": device, "offline": True},
            "prediction": {"raw_value": scored["pKd"], "scale": "pKd", "endpoint": "Kd", "higher_is_stronger": True},
            "derived": None, "uncertainty": {"status": "not_calibrated", "interval": None},
            "quality": {"structure": {**ref, "observed_backbones": scored["residues"]}, "ood_status": "not_assessed",
                        "warnings": ["Features use resolved backbone coordinates of the mapped experimental construct."]}}
