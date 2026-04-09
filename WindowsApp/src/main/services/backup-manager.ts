import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import {
  copyFile,
  mkdir,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";

import type {
  RestorePointFileRecord,
  RestorePointManifest,
} from "./models";

export interface FileMutationWriter {
  writeFile(filePath: string, data: Buffer): Promise<void>;
  removeFileIfExists(filePath: string): Promise<void>;
}

export class DirectFileMutationWriter implements FileMutationWriter {
  async writeFile(filePath: string, data: Buffer) {
    await mkdir(path.dirname(filePath), { recursive: true });
    await writeFile(filePath, data);
  }

  async removeFileIfExists(filePath: string) {
    await rm(filePath, { force: true });
  }
}

export class ProtectedFileMutationContext implements FileMutationWriter {
  private readonly allowedPaths: Set<string>;

  constructor(manifest: RestorePointManifest) {
    this.allowedPaths = new Set(
      manifest.files.map((entry) => normalizeCoveragePath(entry.originalPath)),
    );
  }

  async writeFile(filePath: string, data: Buffer) {
    this.assertCovered(filePath);
    await new DirectFileMutationWriter().writeFile(filePath, data);
  }

  async removeFileIfExists(filePath: string) {
    this.assertCovered(filePath);
    await new DirectFileMutationWriter().removeFileIfExists(filePath);
  }

  private assertCovered(filePath: string) {
    const normalized = normalizeCoveragePath(filePath);
    if (!this.allowedPaths.has(normalized)) {
      throw new Error(`Refusing to modify an unprotected file: ${filePath}`);
    }
  }
}

export class BackupManager {
  private readonly maxRestorePoints = 20;

  constructor(private readonly backupsDir: string) {}

  async createRestorePoint(input: {
    reason: string;
    summary: string;
    files: readonly string[];
    codexWasRunning: boolean;
  }) {
    await mkdir(this.backupsDir, { recursive: true });

    const createdAt = new Date();
    const id = `${formatTimestamp(createdAt)}-${randomUUID().slice(0, 8)}`;
    const restorePointDir = path.join(this.backupsDir, id);
    const filesDir = path.join(restorePointDir, "files");

    await mkdir(filesDir, { recursive: true });

    const protectedFiles = deduplicatePaths(input.files);
    const records: RestorePointFileRecord[] = [];

    for (const [index, filePath] of protectedFiles.entries()) {
      if (!existsSync(filePath)) {
        records.push({
          originalPath: filePath,
          backupRelativePath: null,
          exists: false,
          sha256: null,
          fileSize: null,
          modifiedAt: null,
        });
        continue;
      }

      const currentStats = await stat(filePath);
      const data = await readFile(filePath);
      const backupName = `${String(index).padStart(3, "0")}-${sanitizeFileName(
        filePath,
      )}`;
      const backupRelativePath = path.join("files", backupName);
      const backupPath = path.join(restorePointDir, backupRelativePath);

      await mkdir(path.dirname(backupPath), { recursive: true });
      await writeFile(backupPath, data);

      records.push({
        originalPath: filePath,
        backupRelativePath,
        exists: true,
        sha256: sha256(data),
        fileSize: currentStats.size,
        modifiedAt: currentStats.mtime.toISOString(),
      });
    }

    const manifest: RestorePointManifest = {
      id,
      createdAt: createdAt.toISOString(),
      reason: input.reason,
      summary: input.summary,
      codexWasRunning: input.codexWasRunning,
      files: records,
    };

    await writeFile(
      path.join(restorePointDir, "manifest.json"),
      JSON.stringify(manifest, null, 2),
      "utf8",
    );

    await this.pruneIfNeeded();
    return manifest;
  }

  async latestRestorePoint() {
    const manifestPath = await this.latestManifestPath();
    if (!manifestPath) {
      return null;
    }

    return this.loadManifest(manifestPath);
  }

  async restoreLatestRestorePoint() {
    const manifestPath = await this.latestManifestPath();
    if (!manifestPath) {
      throw new Error("No restore point is available.");
    }

    const manifest = await this.loadManifest(manifestPath);
    await this.restoreRestorePoint(manifest);
    return manifest;
  }

  async restoreRestorePoint(manifest: RestorePointManifest) {
    const restorePointDir = path.join(this.backupsDir, manifest.id);
    if (!existsSync(restorePointDir)) {
      throw new Error(`Restore point manifest is missing: ${restorePointDir}`);
    }

    const transactionDir = path.join(
      this.backupsDir,
      `.restore-${randomUUID()}`,
    );
    const stagedDir = path.join(transactionDir, "staged");
    const rollbackDir = path.join(transactionDir, "rollback");
    await mkdir(stagedDir, { recursive: true });
    await mkdir(rollbackDir, { recursive: true });

    const appliedOperations: RestoreOperation[] = [];

    try {
      const operations = await this.stagedRestoreOperations(
        manifest,
        restorePointDir,
        stagedDir,
        rollbackDir,
      );

      for (const operation of operations) {
        await applyRestoreOperation(operation);
        appliedOperations.push(operation);
      }
    } catch (error) {
      await rollbackRestoreOperations([...appliedOperations].reverse());
      throw error;
    } finally {
      await rm(transactionDir, { recursive: true, force: true });
    }

    return manifest;
  }

  private async latestManifestPath() {
    const manifests = await this.sortedRestorePointManifestPaths();
    return manifests[0] ?? null;
  }

  private async loadManifest(manifestPath: string) {
    const raw = await readFile(manifestPath, "utf8");
    return JSON.parse(raw) as RestorePointManifest;
  }

  private async pruneIfNeeded() {
    const manifests = await this.sortedRestorePointManifestPaths();
    if (manifests.length <= this.maxRestorePoints) {
      return;
    }

    for (const manifestPath of manifests.slice(this.maxRestorePoints)) {
      await rm(path.dirname(manifestPath), {
        recursive: true,
        force: true,
      });
    }
  }

  private async sortedRestorePointManifestPaths() {
    if (!existsSync(this.backupsDir)) {
      return [] as string[];
    }

    const entries = await readdir(this.backupsDir, { withFileTypes: true });
    const manifests: Array<{ manifestPath: string; createdAt: string }> = [];

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) {
        continue;
      }

      const manifestPath = path.join(
        this.backupsDir,
        entry.name,
        "manifest.json",
      );
      if (!existsSync(manifestPath)) {
        continue;
      }

      try {
        const manifest = await this.loadManifest(manifestPath);
        manifests.push({
          manifestPath,
          createdAt: manifest.createdAt,
        });
      } catch {
        continue;
      }
    }

    manifests.sort((left, right) => {
      if (left.createdAt === right.createdAt) {
        return right.manifestPath.localeCompare(left.manifestPath);
      }
      return right.createdAt.localeCompare(left.createdAt);
    });

    return manifests.map((entry) => entry.manifestPath);
  }

  private async stagedRestoreOperations(
    manifest: RestorePointManifest,
    restorePointDir: string,
    stagedDir: string,
    rollbackDir: string,
  ) {
    const operations: RestoreOperation[] = [];

    for (const [index, record] of manifest.files.entries()) {
      const destinationPath = record.originalPath;
      const fileLabel = `${String(index).padStart(3, "0")}-${sanitizeFileName(
        destinationPath,
      )}`;
      const rollbackPath = path.join(rollbackDir, fileLabel);
      const existedBefore = existsSync(destinationPath);

      if (existedBefore) {
        await mkdir(path.dirname(rollbackPath), { recursive: true });
        await copyFile(destinationPath, rollbackPath);
      }

      if (!record.exists) {
        operations.push({
          destinationPath,
          kind: "remove",
          existedBefore,
          rollbackPath: existedBefore ? rollbackPath : null,
        });
        continue;
      }

      if (!record.backupRelativePath) {
        throw new Error(`Restore point data is corrupted: ${restorePointDir}`);
      }

      const backupPath = path.join(restorePointDir, record.backupRelativePath);
      if (!existsSync(backupPath)) {
        throw new Error(`Restore point manifest is missing: ${backupPath}`);
      }

      const backupData = await readFile(backupPath);
      if (
        (record.sha256 && sha256(backupData) !== record.sha256) ||
        (record.fileSize !== null && backupData.length !== record.fileSize)
      ) {
        throw new Error(`Restore point data is corrupted: ${backupPath}`);
      }

      const stagedPath = path.join(stagedDir, fileLabel);
      await mkdir(path.dirname(stagedPath), { recursive: true });
      await writeFile(stagedPath, backupData);

      operations.push({
        destinationPath,
        kind: "write",
        stagedPath,
        existedBefore,
        rollbackPath: existedBefore ? rollbackPath : null,
      });
    }

    return operations;
  }
}

type RestoreOperation =
  | {
      destinationPath: string;
      kind: "write";
      stagedPath: string;
      existedBefore: boolean;
      rollbackPath: string | null;
    }
  | {
      destinationPath: string;
      kind: "remove";
      existedBefore: boolean;
      rollbackPath: string | null;
    };

async function applyRestoreOperation(operation: RestoreOperation) {
  if (operation.kind === "write") {
    await mkdir(path.dirname(operation.destinationPath), { recursive: true });
    const stagedData = await readFile(operation.stagedPath);
    await writeFile(operation.destinationPath, stagedData);
    return;
  }

  if (existsSync(operation.destinationPath)) {
    await rm(operation.destinationPath, { force: true });
  }
}

async function rollbackRestoreOperations(
  operations: readonly RestoreOperation[],
) {
  for (const operation of operations) {
    if (operation.rollbackPath && existsSync(operation.rollbackPath)) {
      await mkdir(path.dirname(operation.destinationPath), {
        recursive: true,
      });
      await copyFile(operation.rollbackPath, operation.destinationPath);
      continue;
    }

    if (!operation.existedBefore && existsSync(operation.destinationPath)) {
      await rm(operation.destinationPath, { force: true });
    }
  }
}

function deduplicatePaths(filePaths: readonly string[]) {
  return Array.from(
    new Set(filePaths.map((filePath) => path.resolve(filePath))),
  ).sort((left, right) => left.localeCompare(right));
}

function sanitizeFileName(filePath: string) {
  const baseName = path.basename(filePath) || "file";
  return baseName.replace(/[/:\\]/gu, "_");
}

function sha256(data: Buffer) {
  return createHash("sha256").update(data).digest("hex");
}

function formatTimestamp(date: Date) {
  const year = String(date.getFullYear());
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  const milliseconds = String(date.getMilliseconds()).padStart(3, "0");
  return `${year}${month}${day}-${hours}${minutes}${seconds}-${milliseconds}`;
}

function normalizeCoveragePath(filePath: string) {
  return path.resolve(filePath).toLowerCase();
}
