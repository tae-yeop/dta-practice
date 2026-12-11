"""Offline, rigid-receptor docking with an explicitly selected engine and pocket."""

from functools import lru_cache
from contextlib import contextmanager
from contextvars import ContextVar
import hashlib
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import tempfile
import urllib.request
import uuid

from .models import MODELS, PROJECT, ToolError, cache_root, model_dir, sha256
from .processes import process_options


GNINA_SHA = "5d33538324b40050a03aa262d51832837e0ea6cc100945abbd2d7b732589690e"
_allowed_pockets = ContextVar("blind_allowed_pocket_digests", default=None)


def restricted_structures():
    return _allowed_pockets.get() is not None


@contextmanager
def blind_pockets(allowed_digests):
    """Limit both eligibility checks and the actual docking call to reviewed manifests."""
    token = _allowed_pockets.set(frozenset(allowed_digests))
    try:
        yield
    finally:
        _allowed_pockets.reset(token)
RELEASES = {
    ("GNINA", "Linux"): ("https://github.com/gnina/gnina/releases/download/v1.3.2/gnina.1.3.2", GNINA_SHA),
    ("Vina", "Windows"): ("https://github.com/forlilab/AutoDock-Vina/releases/download/v1.2.7/vina_1.2.7_win.exe",
                          "e0c4b2715e0c1a74f6e92d0f3be0328ac97542eafbc111e6b1efad897a73cce5"),
    ("Vina", "Linux"): ("https://github.com/forlilab/AutoDock-Vina/releases/download/v1.2.7/vina_1.2.7_linux_x86_64",
                        "f31f774f723bba7bbe6e9d1c47577020eea9a8da16424284c043d22593570644"),
}


@lru_cache(maxsize=32)
def _digest(path, file_stat):
    return sha256(path)


def checked_hash(path):
    stat = path.stat()
    return _digest(path, (stat.st_size, stat.st_mtime_ns, stat.st_ctime_ns))


def pockets_root():
    return Path(os.environ.get("DTI_DOCKING_POCKETS", cache_root() / "docking-pockets")).resolve()


def docking_jobs():
    return Path(os.environ.get("DTI_DOCKING_RUNS_DIR", PROJECT / "runs" / "docking-jobs")).resolve()


def load_pocket(sequence):
    key = hashlib.sha256(sequence.encode("ascii")).hexdigest()
    folder = pockets_root() / key
    try:
        allowed = _allowed_pockets.get()
        if allowed == frozenset():
            raise ToolError("POCKET_NOT_READY", "No independent pocket approved for this sample.")
        pointer = folder / "site-id"
        identity = None
        if pointer.exists():
            identity = pointer.read_text(encoding="ascii")
            if not re.fullmatch("[0-9a-f]{64}", identity):
                raise ValueError("Invalid pocket reference.")
            folder = pockets_root() / "sites" / key / identity
        raw = (folder / "pocket.json").read_bytes()
        if identity and hashlib.sha256(raw).hexdigest() != identity:
            raise ValueError("Pocket manifest digest mismatch.")
        if allowed is not None and hashlib.sha256(raw).hexdigest() not in allowed:
            raise ToolError("POCKET_NOT_READY", "The registered pocket differs from the approved manifest.")
        pocket = json.loads(raw)
        receptor = folder / "receptor.pdbqt"
        if pocket["sequence_sha256"] != key or pocket["receptor_sha256"] != checked_hash(receptor):
            raise ValueError("Sequence or receptor digest mismatch.")
        if not all(isinstance(pocket[k], str) and pocket[k].strip() for k in ("source", "chain", "site")):
            raise ValueError("Expected receptor source, chain and binding site.")
        for field in ("center", "size"):
            vector = pocket[field]
            if not isinstance(vector, list) or len(vector) != 3 or not all(
                    type(v) in (float, int) and math.isfinite(v) and (field != "size" or v > 0) for v in vector):
                raise ValueError("Expected three finite box coordinates and positive dimensions.")
        return receptor, pocket
    except FileNotFoundError as exc:
        if (pockets_root() / key).is_dir():
            raise ToolError("INVALID_POCKET", "등록된 포켓의 수용체 또는 메타데이터 파일이 없습니다.") from exc
        raise ToolError("POCKET_NOT_READY", "이 표적 서열에 등록된 수용체와 포켓이 없습니다.") from exc
    except (KeyError, TypeError, ValueError, OSError) as exc:
        raise ToolError("INVALID_POCKET", f"Invalid docking pocket: {exc}") from exc


def pdbqt(block, format_name, rigid=False):
    from openbabel import openbabel as ob

    conversion, mol = ob.OBConversion(), ob.OBMol()
    if not conversion.SetInAndOutFormats(format_name, "pdbqt") or not conversion.ReadString(mol, block):
        raise ToolError("DOCKING_PREPARATION_FAILED", "Open Babel could not read the molecular structure.")
    if rigid:
        mol.AddHydrogens()
        conversion.AddOption("r", ob.OBConversion.OUTOPTIONS)
    output = conversion.WriteString(mol)
    if not any(line.startswith(("ATOM  ", "HETATM")) for line in output.splitlines()):
        raise ToolError("DOCKING_PREPARATION_FAILED", "Open Babel did not produce PDBQT atoms.")
    return output


def parse_poses(path, model):
    poses = []
    if model == "GNINA":
        from rdkit import Chem
        for mol in Chem.SDMolSupplier(str(path), sanitize=False, removeHs=False):
            if mol is None or not mol.GetNumAtoms() or not mol.GetNumConformers():
                raise ValueError("Unreadable docked SDF pose.")
            poses.append({key: float(mol.GetProp(key)) for key in ("CNNaffinity", "CNNscore", "minimizedAffinity")})
    else:
        for block in path.read_text(encoding="utf-8").split("ENDMDL"):
            if not block.strip():
                continue
            lines = block.splitlines()
            scores = [line.split()[3] for line in lines if line.startswith("REMARK VINA RESULT:")]
            if len(scores) != 1 or not any(line.startswith(("ATOM  ", "HETATM")) for line in lines):
                raise ValueError("Expected one energy and docked atoms per pose.")
            poses.append({"vina_energy": float(scores[0])})
    if not poses or not all(math.isfinite(value) for pose in poses for value in pose.values()):
        raise ValueError("Expected finite docking scores.")
    if model == "GNINA" and any(not 0 <= pose["CNNscore"] <= 1 for pose in poses):
        raise ValueError("CNN pose scores must lie between zero and one.")
    return poses


class DockingEngine:
    def __init__(self, model):
        self.model = model

    def release(self):
        release = RELEASES.get((self.model, platform.system()))
        if not release or platform.machine().lower() not in ("amd64", "x86_64"):
            raise ToolError("UNSUPPORTED_PLATFORM", f"{self.model}: this platform has no configured upstream executable.")
        return release

    def binary(self):
        name = self.model.lower() + (".exe" if os.name == "nt" else "")
        return model_dir(self.model) / name

    def check(self):
        url, digest = self.release()
        binary = self.binary()
        if not binary.is_file():
            raise ToolError("MODEL_NOT_READY", f"Run prepare-model --model {self.model} first.")
        if checked_hash(binary) != digest:
            raise ToolError("MODEL_INTEGRITY_ERROR", "Docking executable digest differs from the pinned release.")
        if self.model == "Vina":
            from openbabel import openbabel  # required to prepare the input ligand
        return binary.parent, {"model": self.model, "source_url": url, "sha256": digest}

    def prepare(self, archive=None):
        url, digest = self.release()
        binary = self.binary()
        binary.parent.mkdir(parents=True, exist_ok=True)
        if not binary.is_file():
            with tempfile.TemporaryDirectory(dir=binary.parent) as temp:
                staged = Path(temp) / binary.name
                if archive:
                    shutil.copyfile(archive, staged)
                else:
                    with urllib.request.urlopen(url, timeout=120) as response, staged.open("wb") as handle:
                        shutil.copyfileobj(response, handle)
                if sha256(staged) != digest:
                    raise ToolError("MODEL_INTEGRITY_ERROR", "Download differs from the pinned release.")
                staged.chmod(0o755)
                staged.replace(binary)
        return self.check()[1]

    def predict(self, smiles, sequence, device):
        from rdkit import Chem
        from rdkit.Chem import AllChem

        _, manifest = self.check()
        gnina = self.model == "GNINA"
        if not gnina and device != "cpu":
            raise ToolError("UNSUPPORTED_DEVICE", "The configured AutoDock Vina executable uses CPU.")
        receptor, pocket = load_pocket(sequence)
        job = docking_jobs() / uuid.uuid4().hex
        job.mkdir(parents=True)
        receptor_copy = job / "receptor.pdbqt"
        shutil.copyfile(receptor, receptor_copy)
        if sha256(receptor_copy) != pocket["receptor_sha256"]:
            raise ToolError("INVALID_POCKET", "Receptor changed during input preparation.")
        mol = Chem.AddHs(Chem.MolFromSmiles(smiles))
        params = AllChem.ETKDGv3()
        params.randomSeed = 42
        if AllChem.EmbedMolecule(mol, params) < 0:
            raise ToolError("DOCKING_PREPARATION_FAILED", "Unable to embed ligand in 3D.")
        block = Chem.MolToMolBlock(mol)
        ligand = job / ("ligand.sdf" if gnina else "ligand.pdbqt")
        ligand.write_text(block + "$$$$\n" if gnina else pdbqt(block, "mol"), encoding="utf-8")
        poses_file = job / ("poses.sdf" if gnina else "poses.pdbqt")
        command = [str(self.binary()), "--receptor", str(receptor_copy), "--ligand", str(ligand),
                   "--out", str(poses_file), "--cpu", "2", "--seed", "42", "--exhaustiveness", "8", "--num_modes", "5"]
        for field in ("center", "size"):
            for axis, value in zip("xyz", pocket[field]):
                command.extend(["--" + field + "_" + axis, str(value)])
        if gnina:
            command.extend(["--cnn_scoring", "rescore"])
            if device == "cpu":
                command.append("--no_gpu")
        log = job / "docking.log"
        try:
            with log.open("wb") as stream:
                process = subprocess.run(command, stdout=stream, stderr=subprocess.STDOUT, cwd=job,
                                         timeout=MODELS[self.model]["timeout_seconds"],
                                         **(process_options() if os.name == "nt" else {}))
        except subprocess.TimeoutExpired as exc:
            raise ToolError("MODEL_TIMEOUT", f"Docking exceeded its time budget. Log: {log}") from exc
        if process.returncode:
            raise ToolError("DOCKING_FAILED", f"{self.model} exited with {process.returncode}. Log: {log}")
        if gnina and device == "cuda" and "No GPU detected" in log.read_text(errors="replace"):
            raise ToolError("DEVICE_UNAVAILABLE", "GNINA reported that CUDA was unavailable on this host.")
        try:
            poses = parse_poses(poses_file, self.model)
        except (KeyError, IndexError, ValueError, OSError) as exc:
            raise ToolError("INVALID_MODEL_OUTPUT", f"Invalid docking poses: {exc}") from exc
        scale = "gnina_cnn_affinity" if gnina else "vina_kcal_mol"
        return {"task": "structure_docking", "model": manifest, "execution": {"device": device, "seed": 42, "offline": True,
                "exhaustiveness": 8, "cpu_threads": 2, "command": command},
                "prediction": {"raw_value": poses[0]["CNNaffinity" if gnina else "vina_energy"],
                               "endpoint": "docking_affinity", "scale": scale, "higher_is_stronger": gnina,
                               "selected_pose": 1, "pose_order": "CNNscore descending" if gnina else "energy ascending",
                               "poses": poses}, "derived": None, "uncertainty": {"status": "not_calibrated", "interval": None},
                "quality": {"pocket": pocket, "warnings": ["Rigid receptor; ligand protonation and the experimental construct require review."]},
                "artifacts": {"docked_poses": str(poses_file), "poses_sha256": sha256(poses_file),
                              "receptor_pdbqt": str(receptor_copy), "log": str(log)}}
