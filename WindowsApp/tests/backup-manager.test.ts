import path from "node:path";
import { readFile, writeFile } from "node:fs/promises";

import { describe, expect, test } from "vitest";

import {
  BackupManager,
  ProtectedFileMutationContext,
} from "@main/services/backup-manager";

import { withTempDir } from "./support";

describe("BackupManager", () => {
  test("creates and restores restore points", async () => {
    await withTempDir("backup-manager-", async (directoryPath) => {
      const filePath = path.join(directoryPath, "target.txt");
      const backupsDir = path.join(directoryPath, "backups");
      await writeFile(filePath, "before", "utf8");

      const manager = new BackupManager(backupsDir);
      const restorePoint = await manager.createRestorePoint({
        reason: "test",
        summary: "Test restore",
        files: [filePath],
        codexWasRunning: false,
      });

      await writeFile(filePath, "after", "utf8");
      await manager.restoreRestorePoint(restorePoint);

      expect(await readFile(filePath, "utf8")).toBe("before");

      const writer = new ProtectedFileMutationContext(restorePoint);
      await expect(
        writer.writeFile(path.join(directoryPath, "other.txt"), Buffer.from("x")),
      ).rejects.toThrow(/unprotected/i);
    });
  });
});
