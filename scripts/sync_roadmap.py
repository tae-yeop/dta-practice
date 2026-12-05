"""Embed the workbench diagram in the offline, single-file development roadmap."""

import argparse
from pathlib import Path


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="Check that the embedded diagram is current.")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    roadmap = root / "docs/development-roadmap.html"
    assets = root / "dti_web/static"
    original = roadmap.read_text(encoding="utf-8")
    updated = original
    for tag, slot, filename in [
        ("style", "pipeline-styles", "pipeline.css"),
        ("script", "pipeline-methods", "method-pipelines.js"),
        ("script", "pipeline-component", "implementation-map.js"),
    ]:
        start_tag = f'<{tag} id="{slot}">'
        end_tag = f"</{tag}>"
        start = updated.index(start_tag) + len(start_tag)
        end = updated.index(end_tag, start)
        source = (assets / filename).read_text(encoding="utf-8")
        updated = updated[:start] + "\n" + source.rstrip() + "\n  " + updated[end:]
    if args.check and original != updated:
        parser.exit(1, "Run python scripts/sync_roadmap.py to refresh the embedded diagram.\n")
    if original != updated:
        roadmap.write_text(updated, encoding="utf-8")


if __name__ == "__main__":
    main()
