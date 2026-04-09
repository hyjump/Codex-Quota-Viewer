import path from "node:path";
import { existsSync, readdirSync } from "node:fs";
import { execFileSync } from "node:child_process";

import type { LaunchConfiguration, DesktopResolution } from "./models";

export interface CodexExecutableResolutionOptions {
  cliOverridePath?: string | null;
  desktopOverridePath?: string | null;
  env?: NodeJS.ProcessEnv;
}

export function resolveCodexLaunchConfiguration(
  options: CodexExecutableResolutionOptions = {},
): LaunchConfiguration | null {
  const env = options.env ?? process.env;

  for (const candidate of [
    normalizeOverridePath(options.cliOverridePath),
    ...discoverCodexCliCandidates(env),
  ]) {
    if (candidate && existsSync(candidate)) {
      return {
        executablePath: candidate,
        argumentPrefix: [],
      };
    }
  }

  return null;
}

export function resolveCodexDesktopExecutable(
  options: CodexExecutableResolutionOptions = {},
  cliLaunchConfiguration?: LaunchConfiguration | null,
): DesktopResolution {
  const env = options.env ?? process.env;
  const override = normalizeOverridePath(options.desktopOverridePath);
  if (override && existsSync(override)) {
    return {
      executablePath: override,
      source: "override",
    };
  }

  const derived = deriveDesktopExecutablePath(
    cliLaunchConfiguration?.executablePath ?? null,
  );
  if (derived && existsSync(derived)) {
    return {
      executablePath: derived,
      source: "derived",
    };
  }

  for (const candidate of discoverCodexDesktopCandidates(env)) {
    if (existsSync(candidate)) {
      return {
        executablePath: candidate,
        source: "discovered",
      };
    }
  }

  return {
    executablePath: null,
    source: "missing",
  };
}

export function discoverCodexCliCandidates(
  env: NodeJS.ProcessEnv = process.env,
) {
  const fromWhere = runWhere("codex.exe");
  const localAppData = env.LOCALAPPDATA?.trim();
  const windowsAppsRoot = env.ProgramFiles
    ? path.join(env.ProgramFiles, "WindowsApps")
    : null;
  const bundledCandidates = windowsAppsRoot
    ? enumerateCodexInstallDirectories(windowsAppsRoot).map((directoryPath) =>
        path.join(directoryPath, "app", "resources", "codex.exe"),
      )
    : [];

  return deduplicateCandidates([
    ...fromWhere,
    localAppData
      ? path.join(localAppData, "Microsoft", "WindowsApps", "codex.exe")
      : null,
    ...bundledCandidates,
  ]);
}

export function discoverCodexDesktopCandidates(
  env: NodeJS.ProcessEnv = process.env,
) {
  const localAppData = env.LOCALAPPDATA?.trim();
  const windowsAppsRoot = env.ProgramFiles
    ? path.join(env.ProgramFiles, "WindowsApps")
    : null;
  const portableInstallCandidate = localAppData
    ? path.join(localAppData, "Programs", "Codex", "Codex.exe")
    : null;
  const windowsAppCandidates = windowsAppsRoot
    ? enumerateCodexInstallDirectories(windowsAppsRoot).map((directoryPath) =>
        path.join(directoryPath, "app", "Codex.exe"),
      )
    : [];

  return deduplicateCandidates([
    portableInstallCandidate,
    ...windowsAppCandidates,
  ]);
}

export function deriveDesktopExecutablePath(cliExecutablePath: string | null) {
  if (!cliExecutablePath) {
    return null;
  }

  const normalized = path.normalize(cliExecutablePath);
  const resourcesSuffix = path.join("app", "resources", "codex.exe");
  if (normalized.toLowerCase().endsWith(resourcesSuffix.toLowerCase())) {
    return path.join(path.dirname(path.dirname(normalized)), "Codex.exe");
  }

  return null;
}

function runWhere(commandName: string) {
  try {
    const output = execFileSync("where.exe", [commandName], {
      encoding: "utf8",
      windowsHide: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    return output
      .split(/\r?\n/u)
      .map((line) => line.trim())
      .filter((line) => Boolean(line) && line.toLowerCase().endsWith(".exe"));
  } catch {
    return [] as string[];
  }
}

function enumerateCodexInstallDirectories(root: string) {
  try {
    return readdirSync(root, { withFileTypes: true })
      .filter(
        (entry) =>
          entry.isDirectory() &&
          entry.name.startsWith("OpenAI.Codex_"),
      )
      .map((entry) => path.join(root, entry.name));
  } catch {
    return [] as string[];
  }
}

function normalizeOverridePath(candidate: string | null | undefined) {
  const trimmed = candidate?.trim();
  return trimmed ? path.normalize(trimmed) : null;
}

function deduplicateCandidates(candidates: Array<string | null | undefined>) {
  return Array.from(
    new Set(candidates.filter((candidate): candidate is string => Boolean(candidate))),
  );
}
