import { net, type IncomingMessage } from "electron";
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { dirname, isAbsolute, join } from "node:path";
import { createInterface } from "node:readline";
import { Transform, type Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  WINDOWS_TRANSLATION_RUNTIME_URL,
  type TranslationRuntimeInstallResult,
  type TranslationRuntimeProgress,
} from "../../../packages/interleaf-core/src/translation-runtime";

const megabyte = 1024 * 1024;
const maximumInstallerBytes = 128 * megabyte;
const microsoftHosts = new Set([
  "aka.ms",
  "download.microsoft.com",
  "download.visualstudio.microsoft.com",
]);
type Report = (progress: TranslationRuntimeProgress) => void;

function installerResponse(signal: AbortSignal): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const request = net.request({
      url: WINDOWS_TRANSLATION_RUNTIME_URL,
      credentials: "omit",
      redirect: "manual",
      bypassCustomProtocolHandlers: true,
    });
    let redirects = 0;
    const failed = () => reject(new Error("无法下载微软运行库，请重试"));
    const cancel = () => {
      failed();
      request.abort();
    };
    signal.addEventListener("abort", cancel, { once: true });
    request.on("redirect", (_status, _method, location) => {
      try {
        const next = new URL(location);
        if (
          ++redirects > 5 ||
          next.protocol !== "https:" ||
          next.username ||
          next.password ||
          next.port ||
          !microsoftHosts.has(next.hostname)
        )
          throw new Error();
        request.followRedirect();
      } catch {
        reject(new Error("微软运行库的下载地址无效"));
        cancel();
      }
    });
    request.once("response", resolve);
    request.once("error", failed);
    request.once("close", () => {
      signal.removeEventListener("abort", cancel);
      failed();
    });
    request.end();
  });
}

async function downloadInstaller(path: string, report: Report) {
  const signal = AbortSignal.timeout(3 * 60 * 1000);
  const response = await installerResponse(signal);
  // Electron's IncomingMessage implements Readable at runtime.
  const body = response as unknown as Readable;
  const length = Number(response.headers["content-length"]);
  const total = Number.isSafeInteger(length) && length > 0 ? length : undefined;
  if (response.statusCode !== 200 || (total && total > maximumInstallerBytes)) {
    body.destroy();
    throw new Error("微软运行库下载失败");
  }
  let signature = Buffer.alloc(0);
  let received = 0;
  let lastStep = 0;
  report({ phase: "download", received, total });
  const monitor = new Transform({
    transform(chunk: Buffer, _encoding, done) {
      received += chunk.length;
      if (received > maximumInstallerBytes) {
        done(new Error("微软运行库下载文件超过大小限制"));
        return;
      }
      if (signature.length < 2)
        signature = Buffer.concat([
          signature,
          chunk.subarray(0, 2 - signature.length),
        ]);
      const step = Math.floor(
        total ? (received / total) * 100 : received / megabyte,
      );
      if (step > lastStep) {
        lastStep = step;
        report({ phase: "download", received, total });
      }
      done(null, chunk);
    },
  });
  try {
    await pipeline(
      body,
      monitor,
      createWriteStream(path, { flags: "wx", mode: 0o600 }),
      { signal },
    );
  } catch {
    throw new Error("无法下载微软运行库，请重试");
  }
  if (
    received < megabyte ||
    (total !== undefined && received !== total) ||
    signature.toString("ascii") !== "MZ"
  )
    throw new Error("微软运行库安装文件不完整，请重新下载");
}

// Hold a read-only, deny-write handle from signature verification through
// process startup. The renderer supplies neither the download URL nor a path.
const verifyAndInstall = String.raw`
$ErrorActionPreference = 'Stop'
$path = $env:INTERLEAF_VC_INSTALLER
$file = [IO.File]::Open($path, 'Open', 'Read', 'Read')
try {
  $signature = Microsoft.PowerShell.Security\Get-AuthenticodeSignature -LiteralPath $path
  if ($signature.Status -ne 'Valid' -or $signature.SignatureType -ne 'Authenticode' -or
      $signature.SignerCertificate.Subject -notmatch '(?:^|, *)CN=Microsoft Corporation(?:,|$)' -or
      $signature.SignerCertificate.Subject -notmatch '(?:^|, *)O=Microsoft Corporation(?:,|$)') {
    exit 1
  }
  [Console]::WriteLine('verified')
  [Console]::Out.Flush()
  try {
    $options = @{
      FilePath = $path
      WorkingDirectory = [IO.Path]::GetDirectoryName($path)
      ArgumentList = '/install','/norestart'
      Verb = 'RunAs'
      WindowStyle = 'Normal'
      Wait = $true
      PassThru = $true
    }
    $installer = Microsoft.PowerShell.Management\Start-Process @options
    exit $installer.ExitCode
  } catch {
    $problem = $_.Exception
    while ($problem) {
      if ($problem -is [ComponentModel.Win32Exception] -and $problem.NativeErrorCode -eq 1223) {
        exit 1223
      }
      $problem = $problem.InnerException
    }
    exit 1
  }
} finally {
  $file.Dispose()
}
`;

function startInstaller(path: string, report: Report) {
  const windows = process.env.SystemRoot;
  if (!windows || !isAbsolute(windows))
    throw new Error("无法启动微软运行库安装程序");
  const system = join(windows, "System32");
  const powershell = join(system, "WindowsPowerShell", "v1.0");
  const command = Buffer.from(verifyAndInstall, "utf16le").toString("base64");
  // The installer only needs Windows paths. Model credentials and application
  // settings are never inherited by this helper.
  const env = Object.fromEntries(
    [
      "APPDATA",
      "LOCALAPPDATA",
      "ProgramData",
      "ProgramFiles",
      "ProgramFiles(x86)",
      "ProgramW6432",
      "TEMP",
      "TMP",
      "USERPROFILE",
      "SystemDrive",
    ].map((key) => [key, process.env[key]]),
  );
  return new Promise<TranslationRuntimeInstallResult>((resolve, reject) => {
    const child = spawn(
      join(powershell, "powershell.exe"),
      ["-NoLogo", "-NoProfile", "-NonInteractive", "-EncodedCommand", command],
      {
        cwd: dirname(path),
        windowsHide: true,
        env: {
          ...env,
          SystemRoot: windows,
          WINDIR: windows,
          PATH: system,
          PSModulePath: join(powershell, "Modules"),
          INTERLEAF_VC_INSTALLER: path,
        },
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    let verified = false;
    createInterface({ input: child.stdout }).on("line", (line) => {
      if (line === "verified" && !verified) {
        verified = true;
        report({ phase: "install" });
      }
    });
    child.once("error", () => reject(new Error("无法启动微软运行库安装程序")));
    child.once("close", (code) => {
      if (!verified) {
        reject(new Error("无法验证微软运行库的签名，请重新下载"));
        return;
      }
      const result = code === null ? null : code >>> 0;
      switch (result) {
        case 0:
        case 1638: // Another version is already installed.
        case 0x80070666:
          resolve("installed");
          break;
        case 1602:
        case 1223:
        case 0x80070642:
        case 0x800704c7:
          resolve("cancelled");
          break;
        case 1641:
        case 3010:
        case 0x80070bc2:
          resolve("restart-required");
          break;
        default:
          reject(new Error("微软运行库安装失败，请重试"));
      }
    });
  });
}

export async function installTranslationRuntime(
  directory: string,
  report: Report,
  canLaunch = () => true,
): Promise<TranslationRuntimeInstallResult> {
  const temp = await mkdtemp(join(directory, "interleaf-vc-"));
  const installer = join(temp, "vc_redist.x64.exe");
  try {
    await downloadInstaller(installer, report);
    if (!canLaunch()) return "cancelled";
    report({ phase: "verify" });
    return await startInstaller(installer, report);
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 }).catch(
      () => {},
    );
  }
}
