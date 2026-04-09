import type { AccountSource } from "@shared/contracts";

const GENERIC_ACCOUNT_DISPLAY_NAMES = new Set([
  "chatgpt account",
  "api account",
  "current account",
  "openai",
]);

export function resolveAccountSummaryDisplayName(
  metadataDisplayName: string,
  snapshotEmail: string | null,
) {
  const trimmedMetadataDisplayName = metadataDisplayName.trim();
  const trimmedSnapshotEmail = snapshotEmail?.trim() ?? "";

  if (!trimmedSnapshotEmail) {
    return trimmedMetadataDisplayName;
  }

  if (!trimmedMetadataDisplayName) {
    return trimmedSnapshotEmail;
  }

  return isGenericAccountDisplayName(trimmedMetadataDisplayName)
    ? trimmedSnapshotEmail
    : trimmedMetadataDisplayName;
}

export function displayNameScore(
  displayName: string,
  source: AccountSource,
) {
  const trimmedDisplayName = displayName.trim();
  if (!trimmedDisplayName) {
    return 0;
  }

  let score = 0;
  if (trimmedDisplayName.includes("@")) {
    score += 100;
  }
  if (!isGenericAccountDisplayName(trimmedDisplayName)) {
    score += 20;
  }
  score += Math.max(0, 10 - displayNameSourcePriority(source));
  return score;
}

export function isGenericAccountDisplayName(displayName: string) {
  return GENERIC_ACCOUNT_DISPLAY_NAMES.has(displayName.trim().toLowerCase());
}

function displayNameSourcePriority(source: AccountSource) {
  switch (source) {
    case "manualChatGPT":
    case "manualAPI":
      return 0;
    case "currentRuntime":
      return 1;
  }
}
