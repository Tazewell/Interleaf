import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

export function verifyBundledBabelDOC(runtime, workspace) {
  assert.deepEqual(
    readdirSync(runtime).filter((name) =>
      /^(?:msvcp140(?:_[\w]+)?|vcruntime140(?:_[\w]+)?|vcomp140|concrt140)\.dll$/i.test(
        name,
      ),
    ),
    [],
    "The packaged engine must use the system Visual C++ runtime",
  );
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
      timeout: 120_000,
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };

  check([launcher, "--interleaf-check-runtime"]);
  assert.match(
    check([launcher, "--version"]),
    /pdf2zh-next version: 2\.10\.2\b/,
  );
  check([
    "-c",
    [
      "import pathlib, sys",
      "import cv2, hyperscan, onnxruntime, pymupdf, sklearn",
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
