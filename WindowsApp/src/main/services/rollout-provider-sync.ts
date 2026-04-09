import {
  readFile,
  readdir,
} from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

import {
  DirectFileMutationWriter,
  type FileMutationWriter,
} from "./backup-manager";

export class RolloutProviderSynchronizer {
  async plannedUpdates(roots: readonly string[], targetProvider: string) {
    const updates: string[] = [];

    for (const filePath of await this.rolloutFiles(roots)) {
      if (await this.updatedContentIfNeeded(filePath, targetProvider)) {
        updates.push(filePath);
      }
    }

    return updates.sort((left, right) => left.localeCompare(right));
  }

  async syncProviders(
    roots: readonly string[],
    targetProvider: string,
    writer: FileMutationWriter = new DirectFileMutationWriter(),
  ) {
    const updatedFiles: string[] = [];

    for (const filePath of await this.rolloutFiles(roots)) {
      const updatedContent = await this.updatedContentIfNeeded(
        filePath,
        targetProvider,
      );
      if (!updatedContent) {
        continue;
      }

      await writer.writeFile(filePath, Buffer.from(updatedContent, "utf8"));
      updatedFiles.push(filePath);
    }

    return {
      updatedFiles: updatedFiles.sort((left, right) => left.localeCompare(right)),
    };
  }

  private async rolloutFiles(roots: readonly string[]) {
    const files: string[] = [];

    for (const root of roots) {
      if (!existsSync(root)) {
        continue;
      }

      await collectJsonlFiles(root, files);
    }

    return files;
  }

  private async updatedContentIfNeeded(
    filePath: string,
    targetProvider: string,
  ) {
    const content = await readFile(filePath, "utf8");
    const lines = content.split(/\r?\n/u);
    const firstLine = lines[0]?.trim();
    if (!firstLine) {
      return null;
    }

    let object: Record<string, unknown>;
    try {
      object = JSON.parse(firstLine) as Record<string, unknown>;
    } catch {
      return null;
    }

    if (object.type !== "session_meta") {
      return null;
    }

    const payload =
      typeof object.payload === "object" && object.payload !== null
        ? { ...(object.payload as Record<string, unknown>) }
        : null;
    if (!payload) {
      return null;
    }

    const currentProvider = String(payload.model_provider ?? "");
    if (currentProvider === targetProvider) {
      return null;
    }

    payload.model_provider = targetProvider;
    const updatedFirstLine = JSON.stringify(
      {
        ...object,
        payload,
      },
      null,
      0,
    );
    lines[0] = updatedFirstLine;
    return lines.join("\n");
  }
}

async function collectJsonlFiles(root: string, files: string[]) {
  const entries = await readdir(root, { withFileTypes: true });

  for (const entry of entries) {
    const fullPath = path.join(root, entry.name);
    if (entry.isDirectory()) {
      await collectJsonlFiles(fullPath, files);
      continue;
    }

    if (entry.isFile() && fullPath.endsWith(".jsonl")) {
      files.push(fullPath);
    }
  }
}
