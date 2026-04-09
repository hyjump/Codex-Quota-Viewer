import { describe, expect, test } from "vitest";

import { resolveViewerPaths } from "@main/services/paths";
import { SettingsStore } from "@main/services/settings-store";

import { withTempDir } from "./support";

describe("SettingsStore", () => {
  test("loads defaults and persists updates", async () => {
    await withTempDir("settings-store-", async (directoryPath) => {
      const paths = resolveViewerPaths(
        {
          USERPROFILE: directoryPath,
          LOCALAPPDATA: directoryPath,
        },
        {
          homeDir: directoryPath,
          localAppDataDir: directoryPath,
        },
      );
      const store = new SettingsStore(paths);

      const defaults = await store.load();
      expect(defaults.refreshIntervalPreset).toBe("fiveMinutes");

      await store.patch({
        launchAtLoginEnabled: true,
        language: "zh",
      });

      const reloaded = await store.load();
      expect(reloaded.launchAtLoginEnabled).toBe(true);
      expect(reloaded.language).toBe("zh");
    });
  });
});
