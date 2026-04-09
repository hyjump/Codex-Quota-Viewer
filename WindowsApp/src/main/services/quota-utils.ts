import type {
  ProfileHealthStatus,
  QuotaOverview,
  QuotaWindowOverview,
} from "@shared/contracts";
import type { CodexSnapshot, RateLimitSnapshot, RateLimitWindow } from "./models";

export function quotaOverviewFromSnapshot(
  snapshot: CodexSnapshot | null,
): QuotaOverview | null {
  if (!snapshot) {
    return null;
  }

  const windows = quotaDisplayWindows(snapshot.rateLimits);
  const summary =
    windows.map((window) => compactQuotaWindowText(window)).join(" | ") ||
    "Quota --";

  return {
    summary,
    windows,
    fetchedAt: snapshot.fetchedAt.toISOString(),
  };
}

export function quotaDisplayWindows(rateLimits: RateLimitSnapshot) {
  const rawWindows = [
    { index: 0, window: rateLimits.primary },
    { index: 1, window: rateLimits.secondary },
  ]
    .filter((entry): entry is { index: number; window: RateLimitWindow } => Boolean(entry.window))
    .sort((left, right) => {
      const leftDuration = left.window.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
      const rightDuration = right.window.windowDurationMins ?? Number.MAX_SAFE_INTEGER;
      if (leftDuration !== rightDuration) {
        return leftDuration - rightDuration;
      }
      return left.index - right.index;
    });

  return rawWindows.map((entry, position) => ({
    label: quotaWindowLabel(entry.window.windowDurationMins, position, rawWindows.length),
    usedPercent: entry.window.usedPercent,
    remainingPercent: Math.min(100, Math.max(0, 100 - entry.window.usedPercent)),
    windowDurationMins: entry.window.windowDurationMins,
    resetsAt: entry.window.resetsAt,
  })) satisfies QuotaWindowOverview[];
}

export function classifyProfileHealth(error: unknown): ProfileHealthStatus {
  const message =
    error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase();

  if (
    message.includes("not signed in") ||
    message.includes("sign in") ||
    message.includes("login") ||
    message.includes("unauthorized") ||
    message.includes("forbidden")
  ) {
    return "needsLogin";
  }

  if (message.includes("expired")) {
    return "expired";
  }

  return "readFailure";
}

export function condensedQuotaErrorText(message: string | null) {
  if (!message) {
    return "Refresh failed";
  }

  const lowered = message.toLowerCase();
  if (
    lowered.includes("sign in") ||
    lowered.includes("not signed in") ||
    lowered.includes("unauthorized")
  ) {
    return "Sign in required";
  }
  if (lowered.includes("expired")) {
    return "Session expired";
  }
  if (lowered.includes("timed out") || lowered.includes("timeout")) {
    return "Request timed out";
  }
  return "Refresh failed";
}

export function quotaSummaryLabel(
  healthStatus: ProfileHealthStatus,
  quota: QuotaOverview | null,
  errorMessage: string | null,
  authMode: "chatgpt" | "apiKey" | "unknown",
) {
  if (authMode === "apiKey") {
    return "Official quota unavailable";
  }

  switch (healthStatus) {
    case "needsLogin":
      return "Sign in required";
    case "expired":
      return "Session expired";
    case "readFailure":
      return condensedQuotaErrorText(errorMessage);
    case "healthy":
      return quota?.summary ?? "Quota --";
  }
}

function compactQuotaWindowText(window: QuotaWindowOverview) {
  return `${window.label} ${Math.round(window.remainingPercent)}%`;
}

function quotaWindowLabel(
  durationMins: number | null,
  position: number,
  total: number,
) {
  if (!durationMins || durationMins <= 0) {
    return total === 1 ? "quota" : `quota ${position + 1}`;
  }

  if (durationMins % 10_080 === 0) {
    return `${durationMins / 10_080}w`;
  }
  if (durationMins % 1_440 === 0) {
    return `${durationMins / 1_440}d`;
  }
  if (durationMins % 60 === 0) {
    return `${durationMins / 60}h`;
  }
  return `${durationMins}m`;
}
