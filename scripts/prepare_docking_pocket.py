"""Prepare an offline docking pocket from a bundled, hash-verified structure."""

import argparse
import gzip
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile

from Bio.PDB import MMCIFParser, PDBIO, Select
from importlib.metadata import version

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from dti_tool.docking import pdbqt, pockets_root
from dti_tool.models import PROJECT, sha256
from dti_tool.profile_structures import structure_catalog


class Receptor(Select):
    def accept_residue(self, residue):
        # Rigid protein-only baseline.
        return residue.id[0] == " "

    def accept_atom(self, atom):
        return not atom.is_disordered() or atom.get_parent()[atom.id].selected_child is atom


def prepare(target):
    accession, pdb_id = {"a2a": ("P29274", "4EIY"), "cox1": ("P23219", "6Y3C")}[target]
    ref = structure_catalog()[accession]
    cif = PROJECT / "examples" / "structures" / f"{pdb_id}.cif.gz"
    coords = gzip.decompress(cif.read_bytes())
    if hashlib.sha256(coords).hexdigest() != ref["cif_sha256"]:
        raise ValueError(f"Unexpected {pdb_id} coordinate digest.")
    chain = MMCIFParser(QUIET=True).get_structure(pdb_id, io.StringIO(coords.decode("utf-8")))[0]["A"]
    if target == "cox1":
        anchors = [(120, "ARG", "CZ"), (355, "TYR", "OH"), (385, "TYR", "OH"), (530, "SER", "OG")]
        xyz = []
        for number, name, atom in anchors:
            residue = chain[number]
            if residue.resname != name:
                raise ValueError(f"Expected {name} at {pdb_id} A {number}.")
            xyz.append(residue[atom].coord)
        site = "6Y3C A channel: " + ", ".join(f"{name}{number}.{atom}" for number, name, atom in anchors)
        preparation = ("Rigid apo chain A, selected alternate locations; protein only, no heme; "
                       "Open Babel hydrogens. Residue-guided box with 8 A padding on each face.")
        padding = 8
    else:
        xyz = [atom.coord for atom in chain[("H_ZMA", 2401, " ")] if atom.element != "H"]
        site = "4EIY A ZMA 2401"
        preparation = "Rigid chimeric chain A, selected alternate locations; waters, ions, lipids and ZMA removed; Open Babel hydrogens."
        padding = 6
    bounds = [(min(axis), max(axis)) for axis in zip(*xyz)]
    writer, buf = PDBIO(), io.StringIO()
    writer.set_structure(chain)
    writer.save(buf, Receptor())
    root = pockets_root()
    root.mkdir(exist_ok=True, parents=True)
    dest = root / ref["sequence_sha256"]
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        staged = Path(tmp) / "pocket"
        staged.mkdir()
        receptor = staged / "receptor.pdbqt"
        receptor.write_text(pdbqt(buf.getvalue(), "pdb", rigid=True), encoding="ascii")
        metadata = {"source": ref["source_url"], "source_sha256": ref["cif_sha256"], "chain": "A",
                    "site": site, "sequence_sha256": ref["sequence_sha256"],
                    "center": [round(float((lo+hi)/2), 3) for lo,hi in bounds],
                    "size": [round(float(hi-lo+2*padding), 3) for lo,hi in bounds],
                    "preparation": preparation,
                    "openbabel_wheel": version("openbabel-wheel"), "receptor_sha256": sha256(receptor)}
        if target == "cox1":
            metadata["site_reference"] = "https://journals.iucr.org/m/issues/2025/02/00/pen5007/"
        (staged / "pocket.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        if dest.exists():
            if (json.loads((dest / "pocket.json").read_text()) != metadata
                    or sha256(dest / "receptor.pdbqt") != metadata["receptor_sha256"]):
                raise ValueError("A different pocket already exists for this sequence. Choose another DTI_DOCKING_POCKETS directory.")
        else:
            staged.rename(dest)
    return dest


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    inputs = parser.add_mutually_exclusive_group()
    inputs.add_argument("--target", choices=["a2a", "cox1"])
    inputs.add_argument("--input", type=Path, help="Input JSON containing protein_sequence.")
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--online", action="store_true", help="Allow RCSB sequence search and coordinate download.")
    source.add_argument("--cif", type=Path, help="Use a local mmCIF or mmCIF.gz with --chain and --ligand.")
    parser.add_argument("--chain", help="Author chain ID.")
    parser.add_argument("--ligand", help="Reference ligand CCD, optionally followed by its author residue ID (e.g. MZM:302).")
    args = parser.parse_args()
    if (args.online or args.cif or args.chain or args.ligand) and not args.input:
        parser.error("Use --input with structure preparation options.")
    if bool(args.cif) != bool(args.chain and args.ligand) or (args.chain or args.ligand) and not args.cif:
        parser.error("Use --cif, --chain and --ligand together.")
    if args.input:
        from dti_tool.pocket_setup import prepare_pocket
        from dti_tool.models import ToolError
        try:
            pair = json.loads(args.input.read_text(encoding="utf-8-sig"))
            pocket = prepare_pocket(pair["protein_sequence"], online=args.online, cif_path=args.cif,
                                    chain=args.chain, ligand=args.ligand)
        except (ToolError, ValueError, OSError, KeyError) as exc:
            parser.exit(1, f"{exc}\n")
        print(json.dumps(pocket, indent=2))
    else:
        print(prepare(args.target or "a2a"))
