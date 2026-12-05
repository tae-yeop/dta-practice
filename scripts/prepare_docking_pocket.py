"""Prepare the bundled human A2A receptor and the 4EIY/ZMA orthosteric box."""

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
        # Rigid protein-only baseline. ZMA defines the box and is removed before docking.
        return residue.id[0] == " "

    def accept_atom(self, atom):
        return not atom.is_disordered() or atom.get_parent()[atom.id].selected_child is atom


def main():
    ref = structure_catalog()["P29274"]
    cif = PROJECT / "examples" / "structures" / "4EIY.cif.gz"
    coords = gzip.decompress(cif.read_bytes())
    if hashlib.sha256(coords).hexdigest() != ref["cif_sha256"]:
        raise ValueError("Unexpected 4EIY coordinate digest.")
    chain = MMCIFParser(QUIET=True).get_structure("4EIY", io.StringIO(coords.decode("utf-8")))[0]["A"]
    site = chain[("H_ZMA", 2401, " ")]
    xyz = [atom.coord for atom in site if atom.element != "H"]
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
                    "site": "4EIY A ZMA 2401", "sequence_sha256": ref["sequence_sha256"],
                    "center": [round(float((lo+hi)/2), 3) for lo,hi in bounds],
                    "size": [round(float(hi-lo+12), 3) for lo,hi in bounds],
                    "preparation": "Rigid chimeric chain A, selected alternate locations; waters, ions, lipids and ZMA removed; Open Babel hydrogens.",
                    "openbabel_wheel": version("openbabel-wheel"), "receptor_sha256": sha256(receptor)}
        (staged / "pocket.json").write_text(json.dumps(metadata, indent=2), encoding="utf-8")
        if dest.exists():
            if (json.loads((dest / "pocket.json").read_text()) != metadata
                    or sha256(dest / "receptor.pdbqt") != metadata["receptor_sha256"]):
                raise ValueError("A different pocket already exists for this sequence. Choose another DTI_DOCKING_POCKETS directory.")
        else:
            staged.rename(dest)
    print(dest)


if __name__ == "__main__":
    main()
