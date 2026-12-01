import { EventEmitter } from "node:events";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough, Readable } from "node:stream";
import type { TranslationRuntimeProgress } from "../../../packages/interleaf-core/src/translation-runtime";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const { request, spawn } = vi.hoisted(() => ({
  request: vi.fn(),
  spawn: vi.fn(),
}));
vi.mock("electron", () => ({ net: { request } }));
vi.mock("node:child_process", () => ({ spawn }));

import { installTranslationRuntime } from "./windows-translation-runtime";

let temporary: string;
const bytes = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(1024 * 1024)]);
const official =
  "https://download.visualstudio.microsoft.com/download/pr/example/VC_redist.x64.exe";

function mockDownload(redirect: string) {
  const download = new EventEmitter();
  const received = Object.assign(Readable.from([bytes]), {
    statusCode: 200,
    headers: { "content-length": String(bytes.length) },
  });
  const followRedirect = vi.fn(() => download.emit("response", received));
  request.mockReturnValue(
    Object.assign(download, {
      end: () => download.emit("redirect", 301, "GET", redirect, {}),
      abort: () => {
        received.destroy();
        download.emit("close");
      },
      followRedirect,
    }),
  );
  return followRedirect;
}

function mockWindowsInstaller(code: number, signatureValid = true) {
  let readInstaller: Promise<Buffer> | undefined;
  spawn.mockImplementation((_program, _args, options) => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
    });
    readInstaller = readFile(options.env.INTERLEAF_VC_INSTALLER);
    void readInstaller.then(() => {
      child.stdout.end(signatureValid ? "verified\r\n" : "");
      child.stdout.once("end", () => child.emit("close", code));
    });
    return child;
  });
  return () => readInstaller;
}

beforeEach(async () => {
  vi.resetAllMocks();
  temporary = await mkdtemp(join(tmpdir(), "interleaf-vc-test-"));
  vi.stubEnv("SystemRoot", join(temporary, "Windows"));
  vi.stubEnv("OPENAI_API_KEY", "test-only-key");
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(temporary, { force: true, recursive: true });
});

it("downloads the official package, keeps it available during setup, and cleans up after exit", async () => {
  const redirect = mockDownload(official);
  const downloaded = mockWindowsInstaller(0);
  const progress: TranslationRuntimeProgress[] = [];
  expect(
    await installTranslationRuntime(temporary, (value) => progress.push(value)),
  ).toBe("installed");
  expect(request).toHaveBeenCalledWith(
    expect.objectContaining({
      url: "https://aka.ms/vc14/vc_redist.x64.exe",
      credentials: "omit",
      redirect: "manual",
    }),
  );
  expect(redirect).toHaveBeenCalledOnce();
  expect(await downloaded()).toEqual(bytes);
  expect(spawn.mock.calls[0]?.[2].env.OPENAI_API_KEY).toBeUndefined();
  expect(progress).toEqual([
    { phase: "download", received: 0, total: bytes.length },
    { phase: "download", received: bytes.length, total: bytes.length },
    { phase: "verify" },
    { phase: "install" },
  ]);
  expect(await readdir(temporary)).toEqual([]);
});

it("does not launch setup if the requesting window is no longer active", async () => {
  mockDownload(official);
  expect(
    await installTranslationRuntime(
      temporary,
      () => {},
      () => false,
    ),
  ).toBe("cancelled");
  expect(spawn).not.toHaveBeenCalled();
  expect(await readdir(temporary)).toEqual([]);
});

it("rejects an untrusted redirect before touching the installer", async () => {
  const redirect = mockDownload(
    "https://download.microsoft.com.example/vc.exe",
  );
  await expect(installTranslationRuntime(temporary, () => {})).rejects.toThrow(
    /下载地址/,
  );
  expect(redirect).not.toHaveBeenCalled();
  expect(spawn).not.toHaveBeenCalled();
  expect(await readdir(temporary)).toEqual([]);
});

it("reports verification failures, installer cancellation, and a required restart", async () => {
  mockDownload(official);
  mockWindowsInstaller(1, false);
  await expect(installTranslationRuntime(temporary, () => {})).rejects.toThrow(
    /签名/,
  );
  mockDownload(official);
  mockWindowsInstaller(1223);
  expect(await installTranslationRuntime(temporary, () => {})).toBe(
    "cancelled",
  );
  mockDownload(official);
  mockWindowsInstaller(3010);
  expect(await installTranslationRuntime(temporary, () => {})).toBe(
    "restart-required",
  );
  expect(await readdir(temporary)).toEqual([]);
});
