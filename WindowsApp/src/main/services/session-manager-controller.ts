import path from "node:path";
import { spawn, type ChildProcess } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { SESSION_MANAGER_PORT, type SessionManagerStatus } from "@shared/contracts";

export class SessionManagerController {
  private process: ChildProcess | null = null;
  private lastLaunchResult: SessionManagerStatus["lastLaunchResult"] = null;
  private lastError: string | null = null;
  private readonly baseUrl = `http://127.0.0.1:${SESSION_MANAGER_PORT}`;
  private stdoutLog = "";
  private stderrLog = "";

  constructor(
    private readonly bundleRootDir: string,
    private readonly uiConfigPath: string,
    private readonly defaultLanguageProvider: () => "en" | "zh",
  ) {}

  async getStatus(): Promise<SessionManagerStatus> {
    return {
      running: await this.isHealthy(),
      baseUrl: this.baseUrl,
      lastLaunchResult: this.lastLaunchResult,
      lastError: this.lastError,
    };
  }

  async ensureServiceRunning() {
    if (await this.isHealthy()) {
      this.lastLaunchResult = "reusedExistingService";
      this.lastError = null;
      return "reusedExistingService" as const;
    }

    if (!this.process || this.process.killed || this.process.exitCode !== null) {
      this.startManagedProcess();
    }

    await this.waitUntilHealthy();
    this.lastLaunchResult = "startedBundledService";
    this.lastError = null;
    return "startedBundledService" as const;
  }

  stopManagedProcess() {
    if (!this.process) {
      return;
    }

    if (!this.process.killed) {
      this.process.kill();
    }
    this.process = null;
  }

  private startManagedProcess() {
    this.stopManagedProcess();

    const appDir = path.join(this.bundleRootDir, "App");
    const runtimeNodePath = path.join(this.bundleRootDir, "Runtime", "node.exe");
    const serverEntryPath = path.join(appDir, "dist", "server", "index.js");

    this.stdoutLog = "";
    this.stderrLog = "";

    const childProcess = spawn(runtimeNodePath, [serverEntryPath], {
      cwd: appDir,
      env: {
        ...process.env,
        NODE_ENV: "production",
        PORT: String(SESSION_MANAGER_PORT),
        CODEX_VIEWER_UI_CONFIG_PATH: this.uiConfigPath,
        CODEX_VIEWER_DEFAULT_LANGUAGE: this.defaultLanguageProvider(),
      },
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    childProcess.stdout?.on("data", (chunk: Buffer) => {
      this.stdoutLog += chunk.toString("utf8");
    });
    childProcess.stderr?.on("data", (chunk: Buffer) => {
      this.stderrLog += chunk.toString("utf8");
    });
    childProcess.once("exit", () => {
      this.process = null;
    });
    this.process = childProcess;
  }

  private async waitUntilHealthy() {
    const deadline = Date.now() + 10_000;

    while (Date.now() < deadline) {
      if (await this.isHealthy()) {
        return;
      }

      if (this.process && this.process.exitCode !== null) {
        break;
      }

      await delay(250);
    }

    const diagnostics = [this.stderrLog, this.stdoutLog]
      .join("\n")
      .trim();
    this.lastError = diagnostics || "Session manager could not start.";
    throw new Error(this.lastError);
  }

  private async isHealthy() {
    try {
      const response = await fetch(`${this.baseUrl}/api/health`);
      return response.ok;
    } catch {
      return false;
    }
  }
}
