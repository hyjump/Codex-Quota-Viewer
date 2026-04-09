import { describe, expect, test } from "vitest";

import {
  LaunchAtLoginManager,
  buildLaunchAtLoginCommand,
  type RegistryAccessor,
} from "@main/services/launch-at-login";

class MemoryRegistry implements RegistryAccessor {
  private readonly values = new Map<string, string>();

  async read(name: string) {
    return this.values.get(name) ?? null;
  }

  async write(name: string, value: string) {
    this.values.set(name, value);
  }

  async remove(name: string) {
    this.values.delete(name);
  }
}

describe("LaunchAtLoginManager", () => {
  test("writes and refreshes run entries", async () => {
    const registry = new MemoryRegistry();
    const manager = new LaunchAtLoginManager(registry);

    await manager.sync(true, "C:\\Apps\\CodexQuotaViewer.exe");
    expect(await manager.readCurrentValue()).toBe(
      `"C:\\Apps\\CodexQuotaViewer.exe" --minimized`,
    );

    await manager.refreshIfNeeded(true, "D:\\Portable\\CodexQuotaViewer.exe");
    expect(await manager.readCurrentValue()).toBe(
      `"D:\\Portable\\CodexQuotaViewer.exe" --minimized`,
    );

    await manager.sync(false, "D:\\Portable\\CodexQuotaViewer.exe");
    expect(await manager.readCurrentValue()).toBeNull();
  });

  test("builds the launch command with minimized flag", () => {
    expect(buildLaunchAtLoginCommand("C:\\Apps\\Viewer.exe")).toBe(
      `"C:\\Apps\\Viewer.exe" --minimized`,
    );
  });
});
