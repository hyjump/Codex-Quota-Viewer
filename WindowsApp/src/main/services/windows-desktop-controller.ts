import path from "node:path";
import { spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { execFile } from "node:child_process";

const execFileAsync = promisify(execFile);

export interface ProcessSummary {
  imageName: string;
  pid: number;
}

export class WindowsDesktopController {
  constructor(
    private readonly processName = "Codex.exe",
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

    await execFileAsync(
      "powershell.exe",
      [
        "-NoProfile",
        "-Command",
        `
$apps = Get-Process -Name 'Codex' -ErrorAction SilentlyContinue
if ($apps) {
  foreach ($app in $apps) {
    if ($app.MainWindowHandle -ne 0) {
      $null = $app.CloseMainWindow()
    }
  }
  Start-Sleep -Seconds 4
  $remaining = Get-Process -Name 'Codex' -ErrorAction SilentlyContinue
  if ($remaining) {
    $remaining | Stop-Process -Force
  }
}
        `.trim(),
      ],
      { windowsHide: true },
    );

    for (let attempt = 0; attempt < 12; attempt += 1) {
      if (!(await this.isRunning())) {
        return true;
      }
      await delay(500);
    }

    throw new Error(
      "Codex.exe did not close in time. Safe switch was aborted.",
    );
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
    const { stdout } = await execFileAsync(
      "tasklist.exe",
      ["/FI", `IMAGENAME eq ${this.processName}`, "/FO", "CSV", "/NH"],
      { windowsHide: true },
    );
    return parseTasklistCsv(stdout);
  }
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
