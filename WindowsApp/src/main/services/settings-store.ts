import { readFile, writeFile } from "node:fs/promises";

import {
  DEFAULT_SETTINGS,
  type ViewerSettings,
} from "@shared/contracts";

import type { ViewerPaths } from "./paths";
import { ensureViewerDirectories } from "./paths";

export class SettingsStore {
  constructor(private readonly paths: ViewerPaths) {}

  async load() {
    await ensureViewerDirectories(this.paths);

    try {
      const raw = await readFile(this.paths.settingsFile, "utf8");
      const parsed = JSON.parse(raw) as Partial<ViewerSettings>;
      return sanitizeSettings(parsed);
    } catch {
      return { ...DEFAULT_SETTINGS };
    }
  }

  async save(settings: ViewerSettings) {
    await ensureViewerDirectories(this.paths);
    await writeFile(
      this.paths.settingsFile,
      JSON.stringify(settings, null, 2),
      "utf8",
    );
  }

  async patch(patch: Partial<ViewerSettings>) {
    const current = await this.load();
    const next = sanitizeSettings({
      ...current,
      ...patch,
    });
    await this.save(next);
    return next;
  }
}

export function sanitizeSettings(
  candidate: Partial<ViewerSettings> | null | undefined,
): ViewerSettings {
  return {
    refreshIntervalPreset:
      candidate?.refreshIntervalPreset ?? DEFAULT_SETTINGS.refreshIntervalPreset,
    language: candidate?.language ?? DEFAULT_SETTINGS.language,
    launchAtLoginEnabled:
      candidate?.launchAtLoginEnabled ??
      DEFAULT_SETTINGS.launchAtLoginEnabled,
    codexExecutablePathOverride:
      candidate?.codexExecutablePathOverride?.trim() || null,
    codexDesktopExecutablePathOverride:
      candidate?.codexDesktopExecutablePathOverride?.trim() || null,
    preferredAccountId: candidate?.preferredAccountId ?? null,
    lastResolvedLanguage: candidate?.lastResolvedLanguage ?? null,
  };
}
