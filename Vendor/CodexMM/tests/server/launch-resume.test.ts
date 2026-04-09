import { describe, expect, test } from "vitest";

import { buildWindowsResumeLaunchScript } from "../../src/server/services/launch-resume";

describe("buildWindowsResumeLaunchScript", () => {
  test("wraps commands with a PowerShell-safe single-quoted argument list", () => {
    expect(
      buildWindowsResumeLaunchScript(
        'codex resume session-1 -C "C:\\Program Files\\Codex Workspace"',
      ),
    ).toBe(
      `Start-Process powershell.exe -ArgumentList @('-NoExit', '-ExecutionPolicy', 'Bypass', '-Command', 'codex resume session-1 -C "C:\\Program Files\\Codex Workspace"')`,
    );
  });

  test("escapes embedded single quotes for PowerShell", () => {
    expect(
      buildWindowsResumeLaunchScript(
        "codex resume session-1 -C C:\\Users\\O'Brien\\workspace",
      ),
    ).toContain("O''Brien");
  });
});
