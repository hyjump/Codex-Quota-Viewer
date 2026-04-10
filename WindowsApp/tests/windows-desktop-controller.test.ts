import { describe, expect, test, vi } from "vitest";

import {
  WindowsDesktopController,
  buildGracefulCloseCommand,
  isIgnorableTaskKillError,
  parseTasklistCsv,
} from "@main/services/windows-desktop-controller";

describe("parseTasklistCsv", () => {
  test("parses running tasklist rows", () => {
    const output = `"Codex.exe","12000","Console","1","120,432 K"`;
    expect(parseTasklistCsv(output)).toEqual([
      {
        imageName: "Codex.exe",
        pid: 12000,
      },
    ]);
  });

  test("returns empty array when no process is running", () => {
    expect(parseTasklistCsv("INFO: No tasks are running which match the specified criteria.")).toEqual([]);
  });
});

describe("buildGracefulCloseCommand", () => {
  test("targets only the provided PIDs and exits successfully", () => {
    const command = buildGracefulCloseCommand([12000, 12000, 13000, -1, 0]);

    expect(command).toContain("@(12000, 13000)");
    expect(command).toContain("Get-Process -Id $targetPid");
    expect(command).not.toContain("Get-Process -Name");
    expect(command).not.toContain("Stop-Process -Force");
    expect(command).toContain("exit 0");
  });
});

describe("isIgnorableTaskKillError", () => {
  test("returns true for already-exited taskkill races", () => {
    const error = Object.assign(new Error("Command failed: taskkill.exe /PID 12000 /T /F"), {
      stderr: "ERROR: The process with PID 12000 could not be terminated. Reason: There is no running instance of the task.",
    });

    expect(isIgnorableTaskKillError(error)).toBe(true);
  });

  test("returns false for actionable taskkill failures", () => {
    const error = Object.assign(new Error("Command failed: taskkill.exe /PID 12000 /T /F"), {
      stderr: "ERROR: Access is denied.",
    });

    expect(isIgnorableTaskKillError(error)).toBe(false);
  });
});

describe("WindowsDesktopController.closeIfRunning", () => {
  test("returns false when no matching process is running", async () => {
    const execFileAsync = vi.fn();
    const sleep = vi.fn();
    const controller = new WindowsDesktopController("Codex.exe", {
      execFileAsync,
      sleep,
    });

    vi.spyOn(controller, "listProcesses").mockResolvedValueOnce([]);

    await expect(controller.closeIfRunning()).resolves.toBe(false);
    expect(execFileAsync).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  test("uses PID-scoped shutdown and tolerates already-exited taskkill races", async () => {
    const execFileAsync = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockRejectedValueOnce(Object.assign(
        new Error("Command failed: taskkill.exe /PID 12000 /T /F"),
        {
          stderr: "ERROR: The process with PID 12000 could not be terminated. Reason: There is no running instance of the task.",
        },
      ));
    const sleep = vi.fn().mockResolvedValue(undefined);
    const controller = new WindowsDesktopController("Codex.exe", {
      execFileAsync,
      sleep,
    });

    vi.spyOn(controller, "listProcesses")
      .mockResolvedValueOnce([
        { imageName: "Codex.exe", pid: 12000 },
        { imageName: "Codex.exe", pid: 13000 },
      ])
      .mockResolvedValueOnce([
        { imageName: "Codex.exe", pid: 12000 },
      ])
      .mockResolvedValueOnce([]);

    await expect(controller.closeIfRunning()).resolves.toBe(true);
    expect(execFileAsync).toHaveBeenNthCalledWith(
      1,
      "powershell.exe",
      [
        "-NoProfile",
        "-ExecutionPolicy",
        "Bypass",
        "-Command",
        buildGracefulCloseCommand([12000, 13000]),
      ],
      { windowsHide: true },
    );
    expect(execFileAsync).toHaveBeenNthCalledWith(
      2,
      "taskkill.exe",
      ["/PID", "12000", "/T", "/F"],
      { windowsHide: true },
    );
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenNthCalledWith(1, 4000);
  });

  test("surfaces the last non-ignorable taskkill error if Codex still does not exit", async () => {
    const accessDeniedError = Object.assign(
      new Error("Command failed: taskkill.exe /PID 12000 /T /F"),
      { stderr: "ERROR: Access is denied." },
    );
    const execFileAsync = vi
      .fn()
      .mockResolvedValueOnce({ stdout: "", stderr: "" })
      .mockRejectedValueOnce(accessDeniedError);
    const sleep = vi.fn().mockResolvedValue(undefined);
    const controller = new WindowsDesktopController("Codex.exe", {
      execFileAsync,
      sleep,
    });

    vi.spyOn(controller, "listProcesses").mockResolvedValue([
      { imageName: "Codex.exe", pid: 12000 },
    ]);

    await expect(controller.closeIfRunning()).rejects.toThrow(
      "Codex.exe did not close in time. Safe switch was aborted. Last taskkill error: Command failed: taskkill.exe /PID 12000 /T /F",
    );
    expect(execFileAsync).toHaveBeenNthCalledWith(
      2,
      "taskkill.exe",
      ["/PID", "12000", "/T", "/F"],
      { windowsHide: true },
    );
    expect(sleep).toHaveBeenCalledTimes(13);
  });
});
