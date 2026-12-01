import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";

export function verifyBundledBabelDOC(runtime, workspace) {
  const python = join(runtime, "python.exe");
  const launcher = join(runtime, "interleaf-pdf2zh.py");
  const windows = process.env.SystemRoot;
  const env = {
    SystemRoot: windows,
    WINDIR: windows,
    Path: join(windows, "System32"),
    TEMP: workspace,
    TMP: workspace,
    APPDATA: workspace,
    LOCALAPPDATA: workspace,
    USERPROFILE: workspace,
  };
  const check = (args) => {
    const result = spawnSync(python, ["-B", ...args], {
      cwd: workspace,
      env,
      encoding: "utf8",
      timeout: 60000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  assert.match(
    check([launcher, "--version"]),
    /pdf2zh-next version: 2\.10\.2\b/,
  );
  check([
    "-c",
    [
      "import ctypes, pathlib, sys",
      "for dll in ('msvcp140.dll','msvcp140_1.dll','vcomp140.dll','vcruntime140.dll','vcruntime140_1.dll'):",
      "    ctypes.WinDLL(str(pathlib.Path(sys.executable).with_name(dll)))",
      "import cv2, hyperscan, onnxruntime, pymupdf",
      "from babeldoc.format.pdf import high_level",
      "from babeldoc.assets.assets import generate_all_assets_file_list",
      "assets = pathlib.Path(sys.executable).with_name('assets')",
      "for category, entries in generate_all_assets_file_list().items():",
      "    for entry in entries:",
      "        file = assets / category / entry['name']",
      "        assert file.is_file(), f'Missing packaged asset: {file}'",
    ].join("\n"),
  ]);
}
