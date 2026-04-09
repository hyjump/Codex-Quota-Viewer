import path from "node:path";
import { writeFile } from "node:fs/promises";

import { describe, expect, test } from "vitest";

import {
  deriveDesktopExecutablePath,
  resolveCodexLaunchConfiguration,
} from "@main/services/codex-cli";

import { withTempDir } from "./support";

describe("codex-cli resolution", () => {
  test("prefers explicit CLI overrides", async () => {
    await withTempDir("codex-cli-", async (directoryPath) => {
      const cliPath = path.join(directoryPath, "codex.exe");
      await writeFile(cliPath, "binary");

      const launch = resolveCodexLaunchConfiguration({
        cliOverridePath: cliPath,
      });

      expect(launch?.executablePath).toBe(cliPath);
    });
  });

  test("derives desktop path from WindowsApps CLI layout", () => {
    expect(
      deriveDesktopExecutablePath(
        "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0_x64__app\\app\\resources\\codex.exe",
      ),
    ).toBe(
      "C:\\Program Files\\WindowsApps\\OpenAI.Codex_1.0.0_x64__app\\app\\Codex.exe",
    );
  });
});
