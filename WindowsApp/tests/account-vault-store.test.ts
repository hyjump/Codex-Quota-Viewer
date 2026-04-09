import { describe, expect, test } from "vitest";

import { VaultAccountStore } from "@main/services/account-vault-store";
import { resolveViewerPaths } from "@main/services/paths";

import { withTempDir } from "./support";

describe("VaultAccountStore", () => {
  test("creates, renames, and removes accounts", async () => {
    await withTempDir("vault-store-", async (directoryPath) => {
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
      const store = new VaultAccountStore(paths);

      const record = await store.createApiAccount({
        displayName: "Primary API",
        apiKey: "sk-test",
        baseUrl: "https://api.example.com/v1",
        model: "gpt-5.4",
      });

      expect(record.metadata.displayName).toBe("Primary API");
      expect((await store.loadSnapshot()).accounts).toHaveLength(1);

      await store.renameAccount(record.metadata.id, "Renamed API");
      const renamed = (await store.loadSnapshot()).accounts[0];
      expect(renamed.metadata.displayName).toBe("Renamed API");

      await store.noteAccountUsed(record.metadata.id);
      const withUsage = (await store.loadSnapshot()).accounts[0];
      expect(withUsage.metadata.lastUsedAt).not.toBeNull();
    });
  });
});
