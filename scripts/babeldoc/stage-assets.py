"""Stage BabelDOC's pinned public assets from the isolated build profile."""

import json
import shutil
import sys
from pathlib import Path

from babeldoc.assets.assets import generate_all_assets_file_list, verify_file, warmup
from babeldoc.const import CACHE_FOLDER


def stage(destination):
    manifest = generate_all_assets_file_list()
    files = [
        (Path(group) / entry["name"], entry["sha3_256"])
        for group, entries in manifest.items()
        for entry in entries
    ]
    if any(not verify_file(CACHE_FOLDER / file, digest) for file, digest in files):
        warmup()

    for file, digest in files:
        output = destination / file
        output.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(CACHE_FOLDER / file, output)
        if not verify_file(output, digest):
            raise ValueError(f"BabelDOC asset checksum mismatch: {file}")
    (destination / "manifest.json").write_text(
        json.dumps(manifest, indent=2) + "\n", encoding="utf-8"
    )
    print(f"Staged {len(files)} verified BabelDOC assets.")


if __name__ == "__main__":
    stage(Path(sys.argv[1]))
