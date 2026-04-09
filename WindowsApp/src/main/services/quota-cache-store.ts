import { readFile, writeFile } from "node:fs/promises";

import type { VaultQuotaSnapshotRecord } from "./models";
import type { ViewerPaths } from "./paths";
import { ensureViewerDirectories } from "./paths";

export class QuotaCacheStore {
  constructor(private readonly paths: ViewerPaths) {}

  async load() {
    await ensureViewerDirectories(this.paths);

    try {
      const raw = await readFile(this.paths.quotaCacheFile, "utf8");
      return JSON.parse(raw) as VaultQuotaSnapshotRecord[];
    } catch {
      return [] as VaultQuotaSnapshotRecord[];
    }
  }

  async save(records: readonly VaultQuotaSnapshotRecord[]) {
    await ensureViewerDirectories(this.paths);
    await writeFile(
      this.paths.quotaCacheFile,
      JSON.stringify(records, null, 2),
      "utf8",
    );
  }
}
