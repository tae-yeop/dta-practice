"""Prepare rigid receptors from experimentally observed, ligand-defined sites."""

import gzip
import hashlib
import io
import json
from pathlib import Path
import re
import tempfile
from importlib.metadata import version

import numpy as np
import requests
from Bio.PDB import MMCIFParser, NeighborSearch, PDBIO, Select
from Bio.PDB.MMCIF2Dict import MMCIF2Dict

from .docking import load_pocket, pdbqt, pockets_root, restricted_structures
from .input_rules import normalize_sequence
from .models import PROJECT, ToolError, sha256
from .public_evidence import RCSB


STRUCTURES = PROJECT / "examples" / "structures"
MAX_CIF = 32 * 1024 * 1024
METALS = {"ZN", "MG", "CA", "MN", "FE"}


def _digest(data):
    return hashlib.sha256(data).hexdigest()


def _request(url, *, query=None, limit=MAX_CIF):
    with requests.get(url, params=query, stream=True, timeout=(4, 10)) as response:
        response.raise_for_status()
        data = bytearray()
        for chunk in response.iter_content(65536):
            data.extend(chunk)
            if len(data) > limit:
                raise ValueError("구조 자료가 크기 제한을 초과했습니다.")
    return bytes(data)


def _search(sequence, accession):
    if accession:
        target = {"service": "text", "parameters": {
            "attribute": "rcsb_polymer_entity_container_identifiers.reference_sequence_identifiers.database_accession",
            "operator": "exact_match", "value": accession}}
    else:
        target = {"service": "sequence", "parameters": {"sequence_type": "protein",
                  "value": sequence, "evalue_cutoff": 0.001, "identity_cutoff": 0.98}}
    query = {"query": {"type": "group", "logical_operator": "and", "nodes": [
        {"type": "terminal", **target}, {"type": "terminal", "service": "text", "parameters": {
            "attribute": "rcsb_binding_affinity.comp_id", "operator": "exists"}}]},
        "return_type": "polymer_entity", "request_options": {"paginate": {"start": 0, "rows": 6}}}
    # POST keeps previously unregistered sequences out of query strings and access logs.
    response = requests.post(RCSB, json=query, timeout=(4, 12))
    response.raise_for_status()
    return [] if response.status_code == 204 else [r["identifier"] for r in response.json()["result_set"]]


class _Receptor(Select):
    def __init__(self, kept):
        self.kept = kept

    def accept_residue(self, residue):
        return residue in self.kept

    def accept_model(self, model):
        return model.id == 0

    def accept_atom(self, atom):
        return (atom.element not in {"H", "D"} and (atom.occupancy or 0) > 0
                and (not atom.is_disordered() or atom.parent[atom.id].selected_child is atom))


def _ligand_site(ligand, neighbors):
    heavy = [a for a in ligand if a.element not in {"H", "D"} and (a.occupancy or 0) > 0]
    if len(heavy) < 4:
        return None
    nearby = {r for a in heavy for r in neighbors.search(a.coord, 5.0, level="R")}
    contacts = {r for r in nearby if r.id[0] == " "}
    if len(contacts) < 3 or len({r.parent.id for r in contacts}) != 1:
        return None
    metals = {r for r in nearby if r.resname in METALS and len(r) == 1}
    # A single-chain rigid receptor cannot represent an adjacent unprepared organic cofactor.
    if any(r is not ligand and r not in metals and r.resname != "DOD"
           and r.id[0].startswith("H_") for r in nearby):
        return None
    if any(other.parent in contacts for a in heavy for other in neighbors.search(a.coord, 1.9)):
        return None
    coords = np.array([a.coord for a in heavy], dtype=float)
    return next(iter(contacts)).parent.id, ligand, coords, metals, contacts


def _prepare_site(raw, sequence, *, ligands, chain_id=None, entity_id=None, residue_id=None):
    text = raw.decode()
    cif = MMCIF2Dict(io.StringIO(text))
    pdb = cif["_entry.id"][0].upper()
    methods = cif.get("_exptl.method", [])
    if not methods or any(m in {".", "?", "THEORETICAL MODEL"} for m in methods):
        raise ToolError("POCKET_STRUCTURE_REQUIRED", "결합 부위의 근거로 사용할 실험 구조가 필요합니다.")
    model = MMCIFParser(QUIET=True).get_structure(pdb, io.StringIO(text))[0]
    atoms = [a for a in model.get_atoms() if a.element not in {"H", "D"} and (a.occupancy or 0) > 0]
    neighbors = NeighborSearch(atoms)
    chains = set()
    for ent, kind, strands, canonical in zip(*(cif["_entity_poly." + k] for k in
            ("entity_id", "type", "pdbx_strand_id", "pdbx_seq_one_letter_code_can"))):
        canonical = "".join(canonical.split())
        # Accept full matches or unmutated domain constructs contained in the input.
        if kind != "polypeptide(L)" or (entity_id and ent != entity_id) or not canonical or canonical not in sequence:
            continue
        chains.update(strands.split(","))
    if chain_id:
        chains.intersection_update({chain_id})
    sites = []
    for ligand in model.get_residues():
        if ligand.resname in ligands and ligand.id[0].startswith("H_"):
            if residue_id and f"{ligand.id[1]}{ligand.id[2].strip()}" != residue_id:
                continue
            site = _ligand_site(ligand, neighbors)
            if site and site[0] in chains:
                sites.append(site)
    if not sites:
        raise ToolError("POCKET_SITE_REQUIRED", "서열이 일치하는 사슬에서 사용할 수 있는 비공유결합 포켓을 찾지 못했습니다.")
    strand, ligand, coords, metals, contacts = sites[0]
    center = coords.mean(axis=0)
    if any(other_strand == strand and np.linalg.norm(points.mean(axis=0) - center) > 6
           for other_strand, _, points, _, _ in sites[1:]):
        raise ToolError("POCKET_SITE_REQUIRED", "서로 다른 결합 부위가 있습니다. 참조 리간드의 CCD와 잔기 번호를 지정하세요.")
    low, high = coords.min(axis=0), coords.max(axis=0)
    size = high - low + 12
    if not np.isfinite(size).all() or max(size) > 36:
        raise ToolError("POCKET_SITE_REQUIRED", "참조 리간드의 검색 영역을 검토하세요.")
    kept = {r for r in model[strand] if r.id[0] == " "} | metals
    io_pdb, buf = PDBIO(), io.StringIO()
    io_pdb.set_structure(model.parent)
    io_pdb.save(buf, _Receptor(kept))
    receptor = pdbqt(buf.getvalue(), "pdb", rigid=True)
    site = f"{pdb} {strand} {ligand.resname} {ligand.id[1]}"
    return receptor, {"source": f"https://www.rcsb.org/structure/{pdb}", "pdb_id": pdb, "chain": strand,
        "source_sha256": _digest(raw), "sequence_sha256": _digest(sequence.encode()), "site": site,
        "reference_ligand": ligand.resname, "reference_ligand_chain": ligand.parent.id,
        "site_method": "experimental_ligand_contacts", "experimental_methods": methods,
        "contact_residues": sorted(f"{r.resname}{r.id[1]}{r.id[2].strip()}" for r in contacts),
        "retained_metals": sorted(f"{r.parent.id}:{r.resname}{r.id[1]}" for r in metals),
        "center": ((low + high) / 2).round(3).tolist(), "size": size.round(3).tolist(),
        "preparation": "Rigid single protein chain; local metals retained; reference ligand and waters removed; 6 Å box padding.",
        "openbabel_wheel": version("openbabel-wheel")}


def _install(sequence, receptor, metadata):
    root = pockets_root()
    key = metadata["sequence_sha256"]
    root.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        site = Path(tmp) / "site"
        site.mkdir()
        path = site / "receptor.pdbqt"
        path.write_text(receptor, encoding="ascii")
        metadata["receptor_sha256"] = sha256(path)
        manifest = site / "pocket.json"
        manifest.write_text(json.dumps(metadata, sort_keys=True), encoding="utf-8")
        identity = sha256(manifest)
        destination = root / "sites" / key / identity
        destination.parent.mkdir(parents=True, exist_ok=True)
        try:
            site.rename(destination)
        except OSError:
            if not destination.is_dir():
                raise
        # Publish the default only once. Readers see either a complete old or new site.
        entry = Path(tmp) / "default"
        entry.mkdir()
        (entry / "site-id").write_text(identity, encoding="ascii")
        try:
            entry.rename(root / key)
        except OSError:
            if not (root / key).is_dir():
                raise
    return load_pocket(sequence)[1]


def prepare_pocket(sequence, *, accession=None, online=False, cif_path=None, chain=None, ligand=None):
    """Explicit setup. Prediction and profiling only read the resulting registration."""
    sequence = normalize_sequence(sequence)
    if restricted_structures():
        raise ToolError("POCKET_NOT_READY", "블라인드 실행에는 승인된 포켓만 사용할 수 있습니다.")
    if cif_path is None:
        try:
            return load_pocket(sequence)[1]
        except ToolError as exc:
            if exc.code != "POCKET_NOT_READY":
                raise
    known = json.loads((STRUCTURES / "docking-sites.json").read_text())
    ref = known.get(_digest(sequence.encode())) if cif_path is None else None
    if ref:
        cif_path = STRUCTURES / (ref["pdb"] + ".cif.gz")
        chain, ligand = ref["chain"], ref["ligand"]
    if cif_path:
        if not chain or not ligand:
            raise ToolError("POCKET_SITE_REQUIRED", "구조 파일의 사슬과 참조 리간드 CCD를 지정하세요.")
        opener = gzip.open if str(cif_path).endswith(".gz") else open
        with opener(cif_path, "rb") as f:
            raw = f.read(MAX_CIF + 1)
        if len(raw) > MAX_CIF or ref and _digest(raw) != ref["sha256"]:
            raise ToolError("INVALID_POCKET", "구조 파일의 크기 또는 해시를 확인하세요.")
        ccd, _, residue_id = ligand.partition(":")
        receptor, meta = _prepare_site(raw, sequence, ligands={ccd}, chain_id=chain, residue_id=residue_id)
        installed = _install(sequence, receptor, meta)
        if installed != meta:
            raise ToolError("INVALID_POCKET", "다른 기본 포켓이 등록되어 있습니다. 별도 DTI_DOCKING_POCKETS 경로를 사용하세요.")
        return installed
    if not online:
        raise ToolError("POCKET_STRUCTURE_REQUIRED", "참조 구조가 필요합니다. 공개 구조 검색 또는 mmCIF 파일을 선택하세요.")
    try:
        hits = _search(sequence, accession)
        for hit in hits:
            if not re.fullmatch(r"[0-9A-Z]{4}_[0-9]+", hit):
                continue
            pdb, entity = hit.split("_")
            entry = json.loads(_request(f"https://data.rcsb.org/rest/v1/core/entry/{pdb}", limit=2**20))
            ligands = {r["comp_id"] for r in entry.get("rcsb_binding_affinity", []) if r.get("comp_id")}
            if not ligands:
                continue
            raw = _request(f"https://files.rcsb.org/download/{pdb}.cif")
            try:
                receptor, meta = _prepare_site(raw, sequence, ligands=ligands, entity_id=entity)
            except ToolError as exc:
                if exc.code != "POCKET_SITE_REQUIRED":
                    raise
                continue
            return _install(sequence, receptor, meta)
    except requests.RequestException as exc:
        raise ToolError("POCKET_LOOKUP_FAILED", "RCSB 구조 조회에 실패했습니다. 연결을 확인한 뒤 다시 시도하세요.") from exc
    if hits:
        raise ToolError("POCKET_SITE_REQUIRED", "조회한 실험 구조에서 사용할 포켓을 확인하지 못했습니다. 사슬과 참조 리간드를 지정하세요.")
    raise ToolError("POCKET_STRUCTURE_REQUIRED", "검색 범위에 결합 부위가 알려진 실험 구조가 없습니다. 참조 구조가 필요합니다.")
