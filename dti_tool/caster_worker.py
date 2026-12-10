"""Isolated worker for the pinned upstream graph features and network."""

import gzip
import json
from pathlib import Path
import sys


def predict(args):
    import numpy as np
    import torch
    from Bio.PDB.MMCIF2Dict import MMCIF2Dict
    from torch_geometric.data import Batch

    folder = Path(args["folder"])
    sys.path.insert(0, str(folder))
    from models.joint_gnn import JointGNN
    from utils.create_graphs import construct_graph
    from utils.create_protein_features import compute_residue_edge_features, compute_residue_node_features
    from utils.protein_definitions import PROTEIN_3LETTER_1LETTER_MAP, PROTEIN_1LETTER_INT_MAP
    from utils.smiles_utils import process_smiles

    with gzip.open(args["cif"], "rt") as handle:
        cif = MMCIF2Dict(handle)
    align = "_struct_ref_seq."
    ranges = [(int(start), int(end)) for chains, acc, start, end in zip(*[cif[align + col] for col in
              ("pdbx_strand_id", "pdbx_db_accession", "seq_align_beg", "seq_align_end")])
              if args["chain"] in chains.split(",") and acc == args["accession"]]
    backbone = ("N", "CA", "C", "O")
    residues = {}
    cols = ("pdbx_PDB_model_num", "auth_asym_id", "label_seq_id", "label_comp_id", "label_atom_id",
            "occupancy", "Cartn_x", "Cartn_y", "Cartn_z")
    for model, chain, seq, aa, atom, occ, x, y, z in zip(*[cif["_atom_site." + col] for col in cols]):
        if model != "1" or chain != args["chain"] or atom not in backbone or not seq.isdigit():
            continue
        if aa not in PROTEIN_3LETTER_1LETTER_MAP or not any(lo <= int(seq) <= hi for lo, hi in ranges):
            continue
        atoms = residues.setdefault((int(seq), aa), {})
        if float(occ) > atoms.get(atom, (0,))[0]:
            atoms[atom] = (float(occ), [float(x), float(y), float(z)])
    coords, types = [], []
    for (_, aa), atoms in sorted(residues.items()):
        if all(atom in atoms for atom in backbone):
            coords.append([atoms[atom][1] for atom in backbone])
            types.append(PROTEIN_1LETTER_INT_MAP[PROTEIN_3LETTER_1LETTER_MAP[aa]])
    if len(coords) < 3 or not np.isfinite(coords).all():
        raise ValueError("Insufficient mapped protein backbone coordinates.")
    config_dir = folder / "pretrained_model_downstream"
    def config(name):
        return json.loads((config_dir / (name + ".json")).read_text())
    data = config("dataset_kwargs")
    coords = np.asarray(coords, dtype=np.float32)
    node = compute_residue_node_features(coords, types, data["protein_vector_features"], data["protein_include_esm2"],
                                         data["protein_include_residue_posenc"], data["protein_include_aa_props"])
    edge = compute_residue_edge_features(coords, types, data["protein_edge_thresh"], data["protein_thresh_type"],
                                         data["protein_keep_selfloops"], data["protein_vector_features"])
    protein = construct_graph(node, edge, np.asarray(types), np.zeros((len(types), len(types)), dtype=int))
    ligand = construct_graph(*process_smiles(args["smiles"], data["molecule_full_atomtype"],
                             data["molecule_onehot_ordinal_feats"], data["molecule_include_selfloops"]))
    options = config("model_kwargs")
    model = JointGNN(options["protein_gnn_kwargs"], options["molecule_gnn_kwargs"], **options["joint_gnn_kwargs"])
    weights = torch.load(config_dir / args["weights"], map_location="cpu", weights_only=True)
    model.load_state_dict({k.removeprefix("_orig_mod."): v for k, v in weights.items()}, strict=True)
    model.eval()
    with torch.inference_mode():
        value, _ = model.forward_with_graphs(Batch.from_data_list([protein]), Batch.from_data_list([ligand]))
    factors = config("dataset_rescale_params")["standardize"]
    return {"pKd": value.item() * factors["scale_std_factor"] + factors["scale_mean_factor"], "residues": len(types)}


if __name__ == "__main__":
    from contextlib import redirect_stdout
    with redirect_stdout(sys.stderr):
        result = predict(json.load(sys.stdin))
    print(json.dumps(result, allow_nan=False))
