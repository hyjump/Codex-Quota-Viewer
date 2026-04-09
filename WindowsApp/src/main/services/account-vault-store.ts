import path from "node:path";
import {
  mkdir,
  readFile,
  readdir,
  rm,
} from "node:fs/promises";
import { existsSync } from "node:fs";

import type { AccountSource } from "@shared/contracts";

import type {
  RuntimeMaterial,
  VaultAccountMetadata,
  VaultAccountRecord,
} from "./models";
import type { ViewerPaths } from "./paths";
import {
  DirectFileMutationWriter,
  type FileMutationWriter,
} from "./backup-manager";
import {
  canonicalRuntimeMaterialForStorage,
  makeApiKeyAuthData,
  parseRuntimeConfig,
  resolveAuthMode,
  stableAccountIdentityKey,
  stableAccountRecordId,
  synthesizedOpenAiCompatibleConfig,
} from "./runtime-support";
import { displayNameScore } from "./account-display-name";

export class VaultAccountStore {
  constructor(private readonly paths: ViewerPaths) {}

  async loadSnapshot() {
    await mkdir(this.paths.accountsDir, { recursive: true });

    const indexedMetadata = await this.loadIndex();
    const indexedIds = indexedMetadata.map((entry) => entry.id);

    const directories = await readdir(this.paths.accountsDir, {
      withFileTypes: true,
    });
    const recordsById = new Map<string, VaultAccountRecord>();

    for (const directory of directories) {
      if (!directory.isDirectory()) {
        continue;
      }

      const record = await this.loadRecord(
        path.join(this.paths.accountsDir, directory.name),
      );
      if (record) {
        recordsById.set(record.metadata.id, record);
      }
    }

    const ordered: VaultAccountRecord[] = [];
    for (const id of indexedIds) {
      const record = recordsById.get(id);
      if (record) {
        ordered.push(record);
        recordsById.delete(id);
      }
    }

    ordered.push(
      ...Array.from(recordsById.values()).sort((left, right) =>
        left.metadata.displayName.localeCompare(right.metadata.displayName),
      ),
    );

    return { accounts: ordered };
  }

  async createApiAccount(input: {
    displayName: string;
    apiKey: string;
    baseUrl: string;
    model: string;
    writer?: FileMutationWriter;
  }) {
    const runtimeMaterial: RuntimeMaterial = {
      authData: makeApiKeyAuthData(input.apiKey),
      configData: synthesizedOpenAiCompatibleConfig(
        input.baseUrl,
        input.model,
      ),
    };

    const result = await this.upsertAccount({
      fallbackDisplayName: input.displayName,
      source: "manualAPI",
      runtimeMaterial,
      writer: input.writer,
    });

    return result.record;
  }

  async upsertAccount(input: {
    fallbackDisplayName: string;
    source: AccountSource;
    runtimeMaterial: RuntimeMaterial;
    writer?: FileMutationWriter;
  }) {
    await mkdir(this.paths.accountsDir, { recursive: true });

    const writer = input.writer ?? new DirectFileMutationWriter();
    const canonicalRuntime = canonicalRuntimeMaterialForStorage(
      input.runtimeMaterial,
    );
    const accountId = stableAccountRecordId(canonicalRuntime);
    const snapshot = await this.loadSnapshot();
    const existing = snapshot.accounts.find((entry) => entry.metadata.id === accountId);

    if (existing) {
      const merged = this.mergeRecord(
        existing,
        input.fallbackDisplayName,
        input.source,
        canonicalRuntime,
      );

      if (recordsEqual(existing, merged)) {
        return {
          record: existing,
          inserted: false,
          updated: false,
        };
      }

      await this.writeRecord(merged, writer);
      await this.syncIndex(
        snapshot.accounts.map((entry) =>
          entry.metadata.id === existing.metadata.id ? merged : entry,
        ),
        writer,
      );
      return {
        record: merged,
        inserted: false,
        updated: true,
      };
    }

    const summary = parseRuntimeConfig(canonicalRuntime.configData);
    const now = new Date().toISOString();
    const trimmedDisplayName = input.fallbackDisplayName.trim();
    const metadata: VaultAccountMetadata = {
      id: accountId,
      displayName:
        trimmedDisplayName ||
        defaultDisplayName(input.source, resolveAuthMode(canonicalRuntime.authData)),
      authMode: resolvedStoredAuthMode(canonicalRuntime),
      providerId: summary.providerId,
      baseUrl: summary.baseUrl,
      model: summary.model,
      createdAt: now,
      lastUsedAt: null,
      source: input.source,
      runtimeKey: stableAccountIdentityKey(canonicalRuntime),
    };
    const record = this.makeRecord(metadata, canonicalRuntime);
    await this.writeRecord(record, writer);
    await this.syncIndex([...snapshot.accounts, record], writer);
    return {
      record,
      inserted: true,
      updated: false,
    };
  }

  async renameAccount(
    id: string,
    newDisplayName: string,
    writer: FileMutationWriter = new DirectFileMutationWriter(),
  ) {
    const snapshot = await this.loadSnapshot();
    const existing = snapshot.accounts.find((entry) => entry.metadata.id === id);
    if (!existing) {
      throw new Error(`Saved account not found: ${id}`);
    }

    const updated = this.makeRecord(
      {
        ...existing.metadata,
        displayName: newDisplayName.trim() || existing.metadata.displayName,
      },
      existing.runtimeMaterial,
    );
    await this.writeRecord(updated, writer);
    await this.syncIndex(
      snapshot.accounts.map((entry) => (entry.metadata.id === id ? updated : entry)),
      writer,
    );
    return updated;
  }

  async noteAccountUsed(
    id: string,
    writer: FileMutationWriter = new DirectFileMutationWriter(),
  ) {
    const snapshot = await this.loadSnapshot();
    const existing = snapshot.accounts.find((entry) => entry.metadata.id === id);
    if (!existing) {
      throw new Error(`Saved account not found: ${id}`);
    }

    const updated = this.makeRecord(
      {
        ...existing.metadata,
        lastUsedAt: new Date().toISOString(),
      },
      existing.runtimeMaterial,
    );
    await this.writeRecord(updated, writer);
    await this.syncIndex(
      snapshot.accounts.map((entry) => (entry.metadata.id === id ? updated : entry)),
      writer,
    );
    return updated;
  }

  async forgetAccount(id: string, writer: FileMutationWriter) {
    const snapshot = await this.loadSnapshot();
    const existing = snapshot.accounts.find((entry) => entry.metadata.id === id);
    if (!existing) {
      throw new Error(`Saved account not found: ${id}`);
    }

    await writer.removeFileIfExists(existing.metadataPath);
    await writer.removeFileIfExists(existing.authPath);
    await writer.removeFileIfExists(existing.configPath);
    await this.syncIndex(
      snapshot.accounts.filter((entry) => entry.metadata.id !== id),
      writer,
    );
    await rm(existing.directoryPath, {
      recursive: true,
      force: true,
    });
  }

  protectedMutationFilePathsForIds(ids: readonly string[]) {
    return [
      this.paths.accountsIndexFile,
      ...ids.flatMap((id) => this.protectedMutationFilePathsForId(id)),
    ];
  }

  protectedMutationFilePathsForId(id: string) {
    const directoryPath = this.accountDirectoryPath(id);
    return [
      path.join(directoryPath, "metadata.json"),
      path.join(directoryPath, "auth.json"),
      path.join(directoryPath, "config.toml"),
    ];
  }

  async allProtectedFilePaths() {
    const snapshot = await this.loadSnapshot();
    return [
      this.paths.accountsIndexFile,
      ...snapshot.accounts.flatMap((entry) => [
        entry.metadataPath,
        entry.authPath,
        entry.configPath,
      ]),
    ];
  }

  accountIdForRuntime(runtimeMaterial: RuntimeMaterial) {
    return stableAccountRecordId(runtimeMaterial);
  }

  private async loadIndex() {
    if (!existsSync(this.paths.accountsIndexFile)) {
      return [] as VaultAccountMetadata[];
    }

    try {
      const raw = await readFile(this.paths.accountsIndexFile, "utf8");
      return JSON.parse(raw) as VaultAccountMetadata[];
    } catch {
      return [] as VaultAccountMetadata[];
    }
  }

  private async loadRecord(directoryPath: string) {
    const metadataPath = path.join(directoryPath, "metadata.json");
    const authPath = path.join(directoryPath, "auth.json");
    const configPath = path.join(directoryPath, "config.toml");

    if (!existsSync(metadataPath) || !existsSync(authPath)) {
      return null;
    }

    try {
      const metadata = JSON.parse(
        await readFile(metadataPath, "utf8"),
      ) as VaultAccountMetadata;
      const authData = await readFile(authPath);
      const configData = existsSync(configPath)
        ? await readFile(configPath)
        : null;

      return {
        metadata,
        runtimeMaterial: {
          authData,
          configData,
        },
        directoryPath,
        metadataPath,
        authPath,
        configPath,
      } satisfies VaultAccountRecord;
    } catch {
      return null;
    }
  }

  private makeRecord(
    metadata: VaultAccountMetadata,
    runtimeMaterial: RuntimeMaterial,
  ) {
    const directoryPath = this.accountDirectoryPath(metadata.id);

    return {
      metadata,
      runtimeMaterial,
      directoryPath,
      metadataPath: path.join(directoryPath, "metadata.json"),
      authPath: path.join(directoryPath, "auth.json"),
      configPath: path.join(directoryPath, "config.toml"),
    } satisfies VaultAccountRecord;
  }

  private async writeRecord(
    record: VaultAccountRecord,
    writer: FileMutationWriter,
  ) {
    await mkdir(record.directoryPath, { recursive: true });
    await writer.writeFile(
      record.metadataPath,
      Buffer.from(JSON.stringify(record.metadata, null, 2), "utf8"),
    );
    await writer.writeFile(record.authPath, record.runtimeMaterial.authData);
    if (record.runtimeMaterial.configData) {
      await writer.writeFile(record.configPath, record.runtimeMaterial.configData);
    } else {
      await writer.removeFileIfExists(record.configPath);
    }
  }

  private async syncIndex(
    records: readonly VaultAccountRecord[],
    writer: FileMutationWriter,
  ) {
    const orderedMetadata = [...records]
      .map((entry) => entry.metadata)
      .sort((left, right) => {
        const leftLastUsed = left.lastUsedAt ?? left.createdAt;
        const rightLastUsed = right.lastUsedAt ?? right.createdAt;
        if (leftLastUsed !== rightLastUsed) {
          return rightLastUsed.localeCompare(leftLastUsed);
        }
        return left.displayName.localeCompare(right.displayName);
      });

    await writer.writeFile(
      this.paths.accountsIndexFile,
      Buffer.from(JSON.stringify(orderedMetadata, null, 2), "utf8"),
    );
  }

  private accountDirectoryPath(id: string) {
    return path.join(this.paths.accountsDir, id);
  }

  private mergeRecord(
    existing: VaultAccountRecord,
    fallbackDisplayName: string,
    source: AccountSource,
    runtimeMaterial: RuntimeMaterial,
  ) {
    const summary = parseRuntimeConfig(runtimeMaterial.configData);
    const trimmedFallback = fallbackDisplayName.trim();
    const existingScore = displayNameScore(
      existing.metadata.displayName,
      existing.metadata.source,
    );
    const nextScore = displayNameScore(trimmedFallback, source);

    const metadata: VaultAccountMetadata = {
      id: existing.metadata.id,
      displayName:
        trimmedFallback && nextScore > existingScore
          ? trimmedFallback
          : existing.metadata.displayName,
      authMode: resolvedStoredAuthMode(runtimeMaterial),
      providerId: summary.providerId,
      baseUrl: summary.baseUrl,
      model: summary.model,
      createdAt: existing.metadata.createdAt,
      lastUsedAt: existing.metadata.lastUsedAt,
      source:
        sourcePriority(existing.metadata.source) <= sourcePriority(source)
          ? existing.metadata.source
          : source,
      runtimeKey: stableAccountIdentityKey(runtimeMaterial),
    };

    return this.makeRecord(metadata, runtimeMaterial);
  }
}

function resolvedStoredAuthMode(runtimeMaterial: RuntimeMaterial) {
  const authMode = resolveAuthMode(runtimeMaterial.authData);
  return authMode === "unknown" ? "chatgpt" : authMode;
}

function defaultDisplayName(source: AccountSource, authMode: string) {
  if (source === "manualAPI" || authMode === "apiKey") {
    return "API Account";
  }
  if (source === "manualChatGPT") {
    return "ChatGPT Account";
  }
  return "Current Account";
}

function sourcePriority(source: AccountSource) {
  switch (source) {
    case "manualChatGPT":
    case "manualAPI":
      return 0;
    case "currentRuntime":
      return 1;
  }
}

function recordsEqual(left: VaultAccountRecord, right: VaultAccountRecord) {
  return (
    JSON.stringify(left.metadata) === JSON.stringify(right.metadata) &&
    left.runtimeMaterial.authData.equals(right.runtimeMaterial.authData) &&
    bufferEquals(left.runtimeMaterial.configData, right.runtimeMaterial.configData)
  );
}

function bufferEquals(left: Buffer | null, right: Buffer | null) {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.equals(right);
}
