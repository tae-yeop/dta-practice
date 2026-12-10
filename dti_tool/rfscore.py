"""RF-Score v1 on fixed, saved docking coordinates using PDBbind 2016 descriptors."""

import json
from pathlib import Path
import re
import shutil
from tempfile import TemporaryDirectory
from urllib.request import urlopen

import numpy as np
from scipy.spatial.distance import cdist

from .docking import docking_jobs, parse_poses
from .models import ToolError, cache_root, sha256

SOURCE = ("https://raw.githubusercontent.com/oddt/oddt/65fd6410cb2cdf50ebc399862339ed7d91ced66e/"
          "oddt/scoring/functions/RFScore/rfscore_descs_v1.csv")
DATA_SHA = "1c1fbf6b1b75755b70b7fdeb9902f91c14e6cff2c461e74ca8488e68b3e7de01"
LIGAND = (6, 7, 8, 9, 15, 16, 17, 35, 53)
PROTEIN = (6, 7, 8, 16)
AD_TYPES = {"C": 6, "A": 6, "N": 7, "NA": 7, "NS": 7, "O": 8, "OA": 8, "OS": 8, "F": 9,
            "P": 15, "S": 16, "SA": 16, "Cl": 17, "Br": 35, "I": 53, "H": 1, "HD": 1, "HS": 1}


def checkpoint():
    folder = cache_root() / "RFScore"
    if not (folder / "manifest.json").is_file():
        raise ToolError("MODEL_NOT_READY", "Run prepare-model --model RFScore first.")
    manifest = json.loads((folder / "manifest.json").read_text())
    weights = folder / "forest.npz"
    if manifest["data_sha256"] != DATA_SHA or not weights.is_file() or sha256(weights) != manifest["weights_sha256"]:
        raise ToolError("MODEL_INTEGRITY_ERROR", "RF-Score training source or fitted forest digest mismatch.")
    return weights, manifest


def prepare(archive=None):
    """Fit once from the pinned upstream descriptor table; inference never fits a model."""
    import pandas as pd
    import sklearn
    from sklearn.ensemble import RandomForestRegressor
    dest = cache_root() / "RFScore"
    if not dest.exists():
        dest.parent.mkdir(parents=True, exist_ok=True)
        with TemporaryDirectory(dir=dest.parent) as tmp:
            table = Path(tmp) / "descriptors.csv"
            if archive:
                shutil.copyfile(archive, table)
            else:
                with urlopen(SOURCE, timeout=60) as src, table.open("wb") as out:
                    shutil.copyfileobj(src, out)
            if sha256(table) != DATA_SHA:
                raise ToolError("MODEL_INTEGRITY_ERROR", "Unexpected RF-Score training data digest.")
            df = pd.read_csv(table)
            train = df[df["2016_refined"] & ~df["2016_core"]]
            forest = RandomForestRegressor(n_estimators=500, max_features=6, min_samples_split=6,
                                           random_state=1, n_jobs=2)
            forest.fit(train[[str(i) for i in range(36)]].values, train["act"].values)
            # Store numeric arrays only. Children use global node offsets; leaves point to themselves.
            roots, left, right, feature, threshold, value = [], [], [], [], [], []
            offset = 0
            for estimator in forest.estimators_:
                tree = estimator.tree_
                roots.append(offset)
                for children, arrays in [(tree.children_left, left), (tree.children_right, right)]:
                    arrays.append(offset + np.where(children >= 0, children, np.arange(tree.node_count)))
                feature.append(np.maximum(tree.feature, 0))
                threshold.append(tree.threshold)
                value.append(tree.value.ravel())
                offset += tree.node_count
            stage = Path(tmp) / "ready"
            stage.mkdir()
            weights = stage / "forest.npz"
            np.savez_compressed(weights, roots=roots, left=np.concatenate(left), right=np.concatenate(right),
                                feature=np.concatenate(feature), threshold=np.concatenate(threshold), value=np.concatenate(value))
            manifest = {"model": "RFScore", "variant": "RF-Score v1 local fit", "training_dataset": "PDBbind 2016 refined minus core",
                        "training_complexes": len(train), "data_sha256": DATA_SHA, "source_url": SOURCE,
                        "sklearn": sklearn.__version__, "seed": 1, "weights_sha256": sha256(weights)}
            (stage / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
            try:
                stage.rename(dest)
            except OSError:
                if not dest.is_dir():
                    raise
    return checkpoint()[1]


def pdbqt_atoms(block, receptor=False):
    numbers, coords = [], []
    for line in block.splitlines():
        if line.startswith(("ATOM  ", "HETATM")):
            atom_type = line.split()[-1]
            number = AD_TYPES.get(atom_type)
            if number == 1 or (receptor and number not in PROTEIN):
                continue
            if number not in LIGAND:
                raise ToolError("UNSUPPORTED_MOLECULE", f"Unsupported ligand atom type {atom_type}.")
            numbers.append(number)
            coords.append([float(line[i:i+8]) for i in (30, 38, 46)])
    return np.asarray(numbers), np.asarray(coords)


def features(receptor, ligand):
    rn, rc = receptor
    ln, lc = ligand
    if not len(ln) or not len(rn) or not np.isfinite(lc).all() or not np.isfinite(rc).all():
        raise ToolError("INVALID_POSE", "Missing or non-finite heavy atom coordinates.")
    if any(number not in LIGAND for number in ln):
        raise ToolError("UNSUPPORTED_MOLECULE", "RF-Score does not describe this ligand element.")
    distances = cdist(lc, rc)
    nearest = float(distances.min())
    if nearest < 1 or nearest > 6:
        raise ToolError("INVALID_POSE", f"Closest ligand–receptor heavy atoms are {nearest:.2f} Å apart.")
    li, ri = np.nonzero(distances <= 12)
    # Upstream ODDT descriptor iteration is ligand-major, receptor-minor.
    counts = [int(((ln[li] == a) & (rn[ri] == b)).sum()) for a in LIGAND for b in PROTEIN]
    return np.array(counts), nearest


def forest_score(forest, descriptors):
    nodes = forest["roots"]
    while True:
        go_left = descriptors[forest["feature"][nodes]] <= forest["threshold"][nodes]
        children = np.where(go_left, forest["left"][nodes], forest["right"][nodes])
        if np.array_equal(nodes, children):
            return float(forest["value"][nodes].mean())
        nodes = children


def source_item(record, engine):
    if engine not in ("Vina", "GNINA"):
        raise ToolError("INVALID_ARGUMENT", "Select a Vina or GNINA source.")
    result = record.get("result") or {}
    for item in result.get("results", [result]):
        if item.get("requested_model") == engine and item.get("status") == "success":
            return item
    raise ToolError("POSE_NOT_READY", "이 실행에 선택한 엔진의 완료된 도킹 자세가 없습니다.")


def rescore(record, engine):
    from rdkit import Chem
    item = source_item(record, engine)
    weights, manifest = checkpoint()
    artifacts = item["artifacts"]
    path = Path(artifacts["docked_poses"]).resolve()
    receptor = Path(artifacts["receptor_pdbqt"]).resolve()
    name = "poses.pdbqt" if engine == "Vina" else "poses.sdf"
    if (path.name != name or not re.fullmatch("[0-9a-f]{32}", path.parent.name)
            or path.parent.parent != docking_jobs() or receptor != path.with_name("receptor.pdbqt")):
        raise ToolError("INVALID_POSE", "Unexpected docking artifact location.")
    pocket = item["quality"]["pocket"]
    if not receptor.is_file() or sha256(receptor) != pocket["receptor_sha256"] or not path.is_file():
        raise ToolError("POSE_NOT_READY", "Original poses or matching receptor unavailable.")
    digest = sha256(path)
    original = item["prediction"]["poses"]
    if (digest != artifacts.get("poses_sha256", digest) or parse_poses(path, engine) != original):
        raise ToolError("INVALID_POSE", "Pose file differs from the recorded docking output.")
    protein = pdbqt_atoms(receptor.read_text(), receptor=True)
    if engine == "Vina":
        ligands = [pdbqt_atoms(block) for block in path.read_text().split("ENDMDL") if block.strip()]
    else:
        ligands = []
        for mol in Chem.SDMolSupplier(str(path), sanitize=False, removeHs=False):
            atoms = np.array([atom.GetAtomicNum() for atom in mol.GetAtoms()])
            ligands.append((atoms[atoms != 1], mol.GetConformer().GetPositions()[atoms != 1]))
    with np.load(weights, allow_pickle=False) as archive:
        forest = dict(archive)
    poses = []
    for index, ligand in enumerate(ligands):
        row = {"source_pose": index + 1, "source_scores": original[index]}
        try:
            vector, nearest = features(protein, ligand)
            row.update(status="success", score=forest_score(forest, vector), nearest_contact_angstrom=nearest)
        except ToolError as exc:
            row.update(status="error", error={"code": exc.code, "message": str(exc)})
        poses.append(row)
    ranked = sorted((r for r in poses if r["status"] == "success"), key=lambda r: -r["score"])
    if not ranked:
        raise ToolError("INVALID_POSE", "No scorable poses: " + poses[0]["error"]["message"])
    return {"status": "success", "tool": "rescore_docking", "schema_version": "1.0", "requested_model": "RFScore",
            "task": "pose_rescoring", "model": manifest, "execution": {"device": "cpu", "offline": True},
            "prediction": {"raw_value": ranked[0]["score"], "scale": "rfscore_pK", "endpoint": "mixed_binding_affinity",
                           "higher_is_stronger": True, "selected_pose": ranked[0]["source_pose"], "poses": poses,
                           "ranked_source_poses": [r["source_pose"] for r in ranked]},
            "pose_source": {"run_id": record["run_id"], "engine": engine, "poses_sha256": digest,
                            "receptor_sha256": pocket["receptor_sha256"], "pocket": pocket},
            "derived": None, "uncertainty": {"status": "not_calibrated", "interval": None},
            "quality": {"ood_status": "not_assessed", "warnings": [
                "Fixed poses, elemental contact counts within 12 Å. Highest predicted pose score is reported.",
                "PDBbind affinity labels span experimental endpoints; this score is not a measured Kd."]}}
