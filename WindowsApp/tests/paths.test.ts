import path from "node:path";

import { describe, expect, test } from "vitest";

import { resolveViewerPaths } from "@main/services/paths";

describe("resolveViewerPaths", () => {
  test("uses Windows-local app data and native Codex home", () => {
    const paths = resolveViewerPaths({
      USERPROFILE: "C:\\Users\\tester",
      LOCALAPPDATA: "C:\\Users\\tester\\AppData\\Local",
    });

    expect(paths.appDataDir).toBe(
      path.join("C:\\Users\\tester\\AppData\\Local", "CodexQuotaViewer"),
    );
    expect(paths.codexHomeDir).toBe(path.join("C:\\Users\\tester", ".codex"));
    expect(paths.currentAuthFile).toBe(
      path.join("C:\\Users\\tester", ".codex", "auth.json"),
    );
  });
});
