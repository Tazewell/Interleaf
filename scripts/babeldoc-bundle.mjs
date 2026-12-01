import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("./babeldoc", import.meta.url));
const pythonVersion = "3.13.17";
const pythonArchive = `python-${pythonVersion}-embed-amd64.zip`;
const pythonSHA256 =
  "9e35319bffedab8b36ad44d8f377cb4f1733bcec257a0b6d04d94f01486ddb38";

async function downloadVerified(url, sha256, file) {
  const response = await fetch(url, { signal: AbortSignal.timeout(180_000) });
  if (!response.ok) {
    throw new Error(`Download of ${file} failed: ${response.status}`);
  }
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error(`Checksum mismatch for ${file}`);
  }
  await writeFile(file, bytes);
}

export async function stageBabelDOCRuntime(destination, run) {
  const temporary = await mkdtemp(join(tmpdir(), "interleaf-babeldoc-build-"));
  const archive = join(temporary, pythonArchive);
  try {
    await downloadVerified(
      `https://www.python.org/ftp/python/${pythonVersion}/${pythonArchive}`,
      pythonSHA256,
      archive,
    );
    await mkdir(destination);
    const tar = join(process.env.SystemRoot, "System32", "tar.exe");
    run(tar, ["-xf", archive, "-C", destination]);
    // CPython and the extension modules share the installed system runtime.
    for (const dll of ["vcruntime140.dll", "vcruntime140_1.dll"]) {
      await rm(join(destination, dll));
    }
    await writeFile(
      join(destination, "python313._pth"),
      "python313.zip\n.\nLib\\site-packages\nimport site\n",
    );

    const lock = "requirements-win-x64.txt";
    const python = join(destination, "python.exe");
    run("uv", [
      "--no-config",
      "pip",
      "install",
      "--python",
      python,
      "--target",
      join(destination, "Lib", "site-packages"),
      "--only-binary",
      ":all:",
      "--link-mode",
      "copy",
      "--require-hashes",
      "--requirements",
      join(source, lock),
    ]);
    const buildHome = process.env.INTERLEAF_BABELDOC_BUILD_CACHE || temporary;
    if (!isAbsolute(buildHome)) {
      throw new Error(
        "INTERLEAF_BABELDOC_BUILD_CACHE must be an absolute path",
      );
    }
    await mkdir(buildHome, { recursive: true });
    run(
      python,
      ["-B", join(source, "stage-assets.py"), join(destination, "assets")],
      temporary,
      {
        ...process.env,
        HOME: buildHome,
        USERPROFILE: buildHome,
      },
    );
    for (const file of [
      "interleaf-pdf2zh.py",
      lock,
      "THIRD-PARTY.md",
      "ASSETS-NOTICES.md",
    ]) {
      await cp(join(source, file), join(destination, file));
    }
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
