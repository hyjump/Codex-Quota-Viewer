import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE_NAME = "CodexQuotaViewer";

export interface RegistryAccessor {
  read(name: string): Promise<string | null>;
  write(name: string, value: string): Promise<void>;
  remove(name: string): Promise<void>;
}

export class WindowsRegistryAccessor implements RegistryAccessor {
  async read(name: string) {
    try {
      const { stdout } = await execFileAsync(
        "reg.exe",
        ["query", RUN_KEY, "/v", name],
        { windowsHide: true },
      );
      const match = stdout.match(/\sREG_\w+\s+(.*)$/mu);
      return match?.[1]?.trim() ?? null;
    } catch {
      return null;
    }
  }

  async write(name: string, value: string) {
    await execFileAsync(
      "reg.exe",
      ["add", RUN_KEY, "/v", name, "/t", "REG_SZ", "/d", value, "/f"],
      { windowsHide: true },
    );
  }

  async remove(name: string) {
    try {
      await execFileAsync(
        "reg.exe",
        ["delete", RUN_KEY, "/v", name, "/f"],
        { windowsHide: true },
      );
    } catch {
      return;
    }
  }
}

export class LaunchAtLoginManager {
  constructor(private readonly registry: RegistryAccessor = new WindowsRegistryAccessor()) {}

  async sync(enabled: boolean, executablePath: string) {
    if (!enabled) {
      await this.registry.remove(RUN_VALUE_NAME);
      return;
    }

    const desired = buildLaunchAtLoginCommand(executablePath);
    const current = await this.registry.read(RUN_VALUE_NAME);
    if (current !== desired) {
      await this.registry.write(RUN_VALUE_NAME, desired);
    }
  }

  async refreshIfNeeded(enabled: boolean, executablePath: string) {
    if (!enabled) {
      return;
    }

    const desired = buildLaunchAtLoginCommand(executablePath);
    const current = await this.registry.read(RUN_VALUE_NAME);
    if (current !== desired) {
      await this.registry.write(RUN_VALUE_NAME, desired);
    }
  }

  async readCurrentValue() {
    return this.registry.read(RUN_VALUE_NAME);
  }
}

export function buildLaunchAtLoginCommand(executablePath: string) {
  return `"${executablePath}" --minimized`;
}
