import os
import shutil
import sys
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


def check_runtime():
    import ctypes
    from importlib import import_module

    # Resolve these system libraries without looking in the current directory.
    for library in ("msvcp140.dll", "msvcp140_1.dll", "vcruntime140.dll", "vcruntime140_1.dll"):
        try:
            ctypes.WinDLL(library, winmode=0x00000800)
        except OSError as error:
            if error.winerror in (126, 127, 193):
                return 73
            raise
    try:
        # Check the native model and PDF bindings that use the system DLLs.
        # Starting the full CLI here would delay every confirmed translation.
        for module in ("onnxruntime", "pymupdf"):
            import_module(module)
    except ImportError as error:
        if "DLL load failed" in str(error):
            return 73
        raise
    return 0


if __name__ == "__main__":
    if sys.argv[1:] == ["--interleaf-check-runtime"]:
        sys.exit(check_runtime())
    seed_cache()
    from pdf2zh_next.main import cli

    cli()
