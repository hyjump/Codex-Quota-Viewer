import type {
  AppLanguage,
  RefreshIntervalPreset,
  ResolvedAppLanguage,
} from "./contracts";

export function resolveLanguage(
  configuredLanguage: AppLanguage,
  preferredLanguages: readonly string[] = [],
): ResolvedAppLanguage {
  switch (configuredLanguage) {
    case "en":
      return "en";
    case "zh":
      return "zh";
    case "system":
    default: {
      const preferred = preferredLanguages[0]?.toLowerCase() ?? "";
      return preferred.startsWith("zh") ? "zh" : "en";
    }
  }
}

export function localized(
  language: ResolvedAppLanguage,
  en: string,
  zh: string,
) {
  return language === "zh" ? zh : en;
}

export function refreshIntervalLabel(
  value: RefreshIntervalPreset,
  language: ResolvedAppLanguage,
) {
  switch (value) {
    case "manual":
      return localized(language, "Manual", "手动");
    case "oneMinute":
      return localized(language, "1 minute", "1 分钟");
    case "fiveMinutes":
      return localized(language, "5 minutes", "5 分钟");
    case "fifteenMinutes":
      return localized(language, "15 minutes", "15 分钟");
  }
}

export function refreshIntervalMs(value: RefreshIntervalPreset) {
  switch (value) {
    case "manual":
      return null;
    case "oneMinute":
      return 60_000;
    case "fiveMinutes":
      return 300_000;
    case "fifteenMinutes":
      return 900_000;
  }
}
