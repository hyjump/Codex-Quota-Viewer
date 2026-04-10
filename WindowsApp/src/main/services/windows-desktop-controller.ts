import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);
const GRACEFUL_CLOSE_WAIT_MS = 4_000;
const CLOSE_POLL_DELAY_MS = 500;
const CLOSE_POLL_ATTEMPTS = 12;
const IGNORABLE_TASKKILL_PATTERNS = [
  /not found/iu,
  /no running instance/iu,
  /no tasks are running/iu,
  /cannot find the process/iu,
];

export interface ProcessSummary {
  imageName: string;
  pid: number;
}

export interface WindowsDesktopControllerDependencies {
  execFileAsync: (
    file: string,
    args?: readonly string[],
    options?: { windowsHide?: boolean },
  ) => Promise<{ stdout: string | Buffer; stderr: string | Buffer }>;
  sleep: (milliseconds: number) => Promise<unknown>;
}

const defaultDependencies: WindowsDesktopControllerDependencies = {
  execFileAsync: (file, args, options) => execFileAsync(file, args, options),
  sleep: (milliseconds) => delay(milliseconds),
};

export class WindowsDesktopController {
  constructor(
    private readonly processName = "Codex.exe",
    private readonly dependencies: WindowsDesktopControllerDependencies = defaultDependencies,
  ) {}

  async isRunning() {
    const processes = await this.listProcesses();
    return processes.length > 0;
  }

  async closeIfRunning() {
    const processes = await this.listProcesses();
    if (processes.length === 0) {
      return false;
    }

    await this.dependencies.execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        buildGracefulCloseCommand(processes.map((process) => process.pid)),
      ],
      { windowsHide: true },
    );

    await this.dependencies.sleep(GRACEFUL_CLOSE_WAIT_MS);

    let forceKillError: Error | null = null;
    const remainingProcesses = await this.listProcesses();
    for (const process of remainingProcesses) {
      try {
        await this.dependencies.execFileAsync(
          "taskkill.exe",
          ["/PID", String(process.pid), "/T", "/F"],
          { windowsHide: true },
        );
      } catch (error) {
        if (!isIgnorableTaskKillError(error)) {
          forceKillError = forceKillError ?? normalizeCommandError(error);
        }
      }
    }

    for (let attempt = 0; attempt < CLOSE_POLL_ATTEMPTS; attempt += 1) {
      if (!(await this.isRunning())) {
        return true;
      }
      await this.dependencies.sleep(CLOSE_POLL_DELAY_MS);
    }

    const suffix = forceKillError
      ? ` Last taskkill error: ${forceKillError.message}`
      : "";
    throw new Error(`Codex.exe did not close in time. Safe switch was aborted.${suffix}`);
  }

  async reopenIfNeeded(previouslyRunning: boolean, executablePath: string | null) {
    if (!previouslyRunning) {
      return;
    }

    if (await this.isRunning()) {
      return;
    }

    if (!executablePath) {
      throw new Error(
        "Codex.exe was running before the switch, but no desktop executable could be found to reopen it.",
      );
    }

    spawn(executablePath, [], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
      cwd: path.dirname(executablePath),
    }).unref();
  }

  async listProcesses() {
    const { stdout } = await this.dependencies.execFileAsync(
      "tasklist.exe",
      ["/FI", `IMAGENAME eq ${this.processName}`, "/FO", "CSV", "/NH"],
      { windowsHide: true },
    );
    return parseTasklistCsv(readCommandOutput(stdout));
  }
}

export function buildGracefulCloseCommand(pids: number[]) {
  const normalizedPids = [...new Set(
    pids.filter((pid) => Number.isInteger(pid) && pid > 0),
  )];
  if (normalizedPids.length === 0) {
    return "exit 0";
  }

  return `
$ErrorActionPreference = 'SilentlyContinue'
$targetPids = @(${normalizedPids.join(", ")})
foreach ($targetPid in $targetPids) {
  $app = Get-Process -Id $targetPid -ErrorAction SilentlyContinue
  if ($app -and $app.MainWindowHandle -ne 0) {
    $null = $app.CloseMainWindow()
  }
}
exit 0
  `.trim();
}

export function isIgnorableTaskKillError(error: unknown) {
  const message = getCommandErrorText(error);
  return IGNORABLE_TASKKILL_PATTERNS.some((pattern) => pattern.test(message));
}

export function parseTasklistCsv(output: string) {
  const trimmed = output.trim();
  if (!trimmed || trimmed.startsWith("INFO:")) {
    return [] as ProcessSummary[];
  }

  return trimmed
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const columns = line
        .replace(/^"|"$/gu, "")
        .split('","');
      return {
        imageName: columns[0] ?? "",
        pid: Number(columns[1] ?? 0),
      } satisfies ProcessSummary;
    })
    .filter((entry) => entry.imageName.length > 0 && Number.isFinite(entry.pid));
}

function getCommandErrorText(error: unknown) {
  if (error instanceof Error) {
    const commandError = error as Error & {
      stdout?: unknown;
      stderr?: unknown;
    };
    return [commandError.message, readCommandOutput(commandError.stdout), readCommandOutput(commandError.stderr)]
      .filter(Boolean)
      .join("\n");
  }

  if (typeof error === "string") {
    return error;
  }

  return "";
}

function normalizeCommandError(error: unknown) {
  if (error instanceof Error) {
    return error;
  }

  const message = getCommandErrorText(error);
  return new Error(message || "Unknown command error");
}

function readCommandOutput(value: unknown) {
  if (typeof value === "string") {
    return value;
  }

  if (Buffer.isBuffer(value)) {
    return value.toString("utf8");
  }

  return "";
}
