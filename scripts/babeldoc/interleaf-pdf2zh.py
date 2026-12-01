import os
import shutil
from pathlib import Path
from tempfile import NamedTemporaryFile


def seed_cache():
    from babeldoc.assets.assets import generate_all_assets_file_list
    from babeldoc.const import CACHE_FOLDER

    bundle = Path(__file__).resolve().parent / "assets"
    for group, files in generate_all_assets_file_list().items():
        cache = CACHE_FOLDER / group
        cache.mkdir(parents=True, exist_ok=True)
        for entry in files:
            source = bundle / group / entry["name"]
            target = cache / entry["name"]
            source_stat = source.stat()

            def is_current():
                try:
                    cached = target.stat()
                except FileNotFoundError:
                    return False
                # BabelDOC also verifies content hashes before using cached assets.
                return (cached.st_size, cached.st_mtime_ns) == (
                    source_stat.st_size,
                    source_stat.st_mtime_ns,
                )

            if is_current():
                continue
            with NamedTemporaryFile(dir=cache, suffix=".tmp", delete=False) as file:
                temporary = Path(file.name)
            try:
                shutil.copyfile(source, temporary)
                os.utime(
                    temporary, ns=(source_stat.st_atime_ns, source_stat.st_mtime_ns)
                )
                try:
                    temporary.replace(target)
                except PermissionError:
                    # A parallel job may have copied and opened the same asset.
                    if not is_current():
                        raise
            finally:
                temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    seed_cache()
    from pdf2zh_next.main import cli

    cli()
