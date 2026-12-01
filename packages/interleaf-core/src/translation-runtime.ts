export const WINDOWS_TRANSLATION_RUNTIME_URL =
  "https://aka.ms/vc14/vc_redist.x64.exe";

export type TranslationRuntimeProgress =
  | { phase: "download"; received: number; total?: number }
  | { phase: "verify" | "install" };

export type TranslationRuntimeInstallResult =
  "installed" | "cancelled" | "restart-required";
