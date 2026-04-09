import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";

import type { AuthMode } from "@shared/contracts";

import type {
  AuthEnvelope,
  RuntimeConfigSummary,
  RuntimeMaterial,
} from "./models";

export function parseAuthEnvelope(authData: Buffer): AuthEnvelope | null {
  try {
    return JSON.parse(authData.toString("utf8")) as AuthEnvelope;
  } catch {
    return null;
  }
}

export function resolveAuthMode(authData: Buffer): AuthMode {
  const envelope = parseAuthEnvelope(authData);
  if (!envelope) {
    return "unknown";
  }

  const normalizedAuthMode = envelope.auth_mode?.trim().toLowerCase() ?? "";
  const apiKey = envelope.OPENAI_API_KEY?.trim() ?? "";

  if (normalizedAuthMode === "chatgpt") {
    return "chatgpt";
  }

  if (normalizedAuthMode === "apikey" || apiKey.length > 0) {
    return "apiKey";
  }

  return "unknown";
}

export function parseRuntimeConfig(
  configData: Buffer | null,
): RuntimeConfigSummary {
  if (!configData) {
    return emptyRuntimeConfigSummary();
  }

  const raw = configData.toString("utf8");
  const summary = emptyRuntimeConfigSummary();
  let currentSection: string | null = null;
  let rawProviderId: string | null = null;
  let rootBaseUrl: string | null = null;
  let sectionProviderName: string | null = null;
  let sectionBaseUrl: string | null = null;
  let sectionRequiresOpenAiAuth = false;

  for (const rawLine of raw.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) {
      continue;
    }

    if (line.startsWith("[") && line.endsWith("]")) {
      currentSection = line.slice(1, -1);
      continue;
    }

    const separatorIndex = line.indexOf("=");
    if (separatorIndex === -1) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = normalizedConfigValue(line.slice(separatorIndex + 1));

    if (!currentSection) {
      switch (key) {
        case "model":
          summary.model = value;
          break;
        case "model_provider":
          rawProviderId = value;
          break;
        case "base_url":
          rootBaseUrl = value;
          break;
        default:
          break;
      }
      continue;
    }

    if (
      rawProviderId &&
      currentSection === `model_providers.${rawProviderId}`
    ) {
      switch (key) {
        case "name":
          sectionProviderName = value;
          break;
        case "base_url":
          sectionBaseUrl = value;
          break;
        case "requires_openai_auth":
          sectionRequiresOpenAiAuth = normalizedConfigBoolean(value) ?? false;
          break;
        default:
          break;
      }
    }
  }

  summary.providerId = rawProviderId;
  summary.threadProviderId = rawProviderId;
  summary.providerName = sectionProviderName;
  summary.baseUrl = sectionBaseUrl ?? rootBaseUrl;

  if (rawProviderId === "custom" && sectionRequiresOpenAiAuth) {
    summary.providerId = "openai";
    summary.threadProviderId = "openai";
    summary.providerName = "openai";
    summary.baseUrl = sectionBaseUrl ?? rootBaseUrl;
    summary.usesOpenAICompatibilityProvider = true;
  }

  return summary;
}

export function canonicalRuntimeMaterialForStorage(
  runtimeMaterial: RuntimeMaterial,
): RuntimeMaterial {
  const authMode = resolveAuthMode(runtimeMaterial.authData);
  const summary = parseRuntimeConfig(runtimeMaterial.configData);

  if (authMode === "chatgpt") {
    return {
      authData: runtimeMaterial.authData,
      configData: synthesizedStoredChatGptConfig(summary),
    };
  }

  if (shouldCanonicalizeOpenAiCompatibleApiConfig(authMode, summary)) {
    return {
      authData: runtimeMaterial.authData,
      configData: synthesizedOpenAiCompatibleConfig(
        summary.baseUrl,
        summary.model,
      ),
    };
  }

  return runtimeMaterial;
}

export function synthesizedOpenAiCompatibleConfig(
  baseUrl: string | null,
  model: string | null,
) {
  const normalizedBaseUrl =
    normalizedOpenAiCompatibleStorageBaseUrl(baseUrl);
  const normalizedModel = model?.trim() || null;
  const lines = ['model_provider = "custom"'];

  if (normalizedModel) {
    lines.push(`model = "${escapeTomlString(normalizedModel)}"`);
  }

  lines.push("");
  lines.push("[model_providers.custom]");
  lines.push('name = "custom"');
  lines.push('wire_api = "responses"');
  lines.push("requires_openai_auth = true");
  if (normalizedBaseUrl) {
    lines.push(`base_url = "${escapeTomlString(normalizedBaseUrl)}"`);
  }

  return Buffer.from(`${lines.join("\n")}\n`, "utf8");
}

export function synthesizedStoredChatGptConfig(summary: RuntimeConfigSummary) {
  const lines = ['model_provider = "openai"'];
  const trimmedModel = summary.model?.trim() || null;

  if (trimmedModel) {
    lines.push(`model = "${escapeTomlString(trimmedModel)}"`);
  }

  return Buffer.from(`${lines.join("\n")}\n`, "utf8");
}

export function makeApiKeyAuthData(apiKey: string) {
  return Buffer.from(
    JSON.stringify(
      {
        OPENAI_API_KEY: apiKey,
        auth_mode: "apikey",
      },
      null,
      2,
    ),
    "utf8",
  );
}

export function stableAccountRecordId(runtimeMaterial: RuntimeMaterial) {
  const digest = createHash("sha256")
    .update(stableAccountIdentityKey(runtimeMaterial))
    .digest("hex");
  return `acct-${digest.slice(0, 16)}`;
}

export function stableRuntimeIdentityMatches(
  left: RuntimeMaterial,
  right: RuntimeMaterial | null | undefined,
) {
  if (!right) {
    return false;
  }

  return stableAccountIdentityKey(left) === stableAccountIdentityKey(right);
}

export function stableAccountIdentityKey(runtimeMaterial: RuntimeMaterial) {
  const canonicalRuntime = canonicalRuntimeMaterialForStorage(runtimeMaterial);
  const authMode = resolveAuthMode(canonicalRuntime.authData);

  switch (authMode) {
    case "chatgpt": {
      const identity = chatGptAccountIdentity(canonicalRuntime.authData);
      if (identity) {
        return `chatgpt:${identity}`;
      }
      break;
    }
    case "apiKey": {
      const keyDigest = apiKeyIdentityDigest(canonicalRuntime.authData);
      const baseUrl =
        normalizedStableBaseUrl(
          parseRuntimeConfig(canonicalRuntime.configData).baseUrl,
        ) ?? "";
      if (keyDigest) {
        return `apikey:${keyDigest}|${baseUrl}`;
      }
      break;
    }
    case "unknown":
      break;
  }

  return runtimeIdentityKey(canonicalRuntime);
}

export function runtimeIdentityKey(runtimeMaterial: RuntimeMaterial) {
  return [
    runtimeIdentityKeyFromAuth(runtimeMaterial.authData),
    canonicalConfigIdentityKey(runtimeMaterial.configData),
  ].join("|");
}

export function displayHost(rawUrl: string | null) {
  if (!rawUrl) {
    return null;
  }

  try {
    const candidate = new URL(rawUrl);
    return candidate.host || null;
  } catch {
    return null;
  }
}

export function normalizedLooseBaseUrl(rawBaseUrl: string) {
  const trimmed = rawBaseUrl.trim();
  if (!trimmed) {
    return null;
  }

  const withScheme = trimmed.includes("://")
    ? trimmed
    : `https://${trimmed}`;

  try {
    const url = new URL(withScheme);
    url.search = "";
    url.hash = "";
    if (url.pathname.length > 1 && url.pathname.endsWith("/")) {
      url.pathname = url.pathname.slice(0, -1);
    }
    return url.toString().replace(/\/$/u, "");
  } catch {
    return null;
  }
}

export function normalizedOpenAiCompatibleBaseUrl(
  rawBaseUrl: string,
  ensureV1: boolean,
) {
  const loose = normalizedLooseBaseUrl(rawBaseUrl);
  if (!loose) {
    throw new Error("invalidBaseUrl");
  }

  const url = new URL(loose);
  const segments = url.pathname
    .split("/")
    .filter(Boolean);
  if (ensureV1) {
    if (segments.at(-1)?.toLowerCase() !== "v1") {
      segments.push("v1");
    }
  }

  url.pathname = segments.length > 0 ? `/${segments.join("/")}` : "";
  url.search = "";
  url.hash = "";
  return url.toString().replace(/\/$/u, "");
}

export function preferredModelId(modelIds: readonly string[]) {
  const normalized = modelIds
    .map((entry) => entry.trim())
    .filter(Boolean);

  if (normalized.length === 0) {
    return null;
  }

  const preferredPrefixes = [
    "gpt-5",
    "gpt-4.1",
    "gpt-4o",
    "o4",
    "o3",
    "gpt-4",
    "gpt-3.5",
  ];

  for (const prefix of preferredPrefixes) {
    const match = normalized.find((modelId) => {
      const normalizedId = modelId.toLowerCase();
      return normalizedId.startsWith(prefix) && !isNonChatModel(normalizedId);
    });
    if (match) {
      return match;
    }
  }

  return (
    normalized.find((modelId) => !isNonChatModel(modelId.toLowerCase())) ??
    normalized[0]
  );
}

function emptyRuntimeConfigSummary(): RuntimeConfigSummary {
  return {
    providerId: null,
    threadProviderId: null,
    providerName: null,
    baseUrl: null,
    model: null,
    usesOpenAICompatibilityProvider: false,
  };
}

function normalizedConfigValue(rawValue: string) {
  let value = stripInlineTomlComment(rawValue.trim());
  if (value.startsWith('"') && value.endsWith('"') && value.length >= 2) {
    value = value.slice(1, -1);
  }
  return value;
}

function stripInlineTomlComment(rawValue: string) {
  let result = "";
  let insideQuotes = false;
  let escaping = false;

  for (const character of rawValue) {
    if (character === "#" && !insideQuotes) {
      break;
    }

    result += character;

    if (escaping) {
      escaping = false;
      continue;
    }

    if (character === "\\") {
      escaping = true;
      continue;
    }

    if (character === '"') {
      insideQuotes = !insideQuotes;
    }
  }

  return result.trim();
}

function normalizedConfigBoolean(rawValue: string) {
  const normalized = rawValue.trim().toLowerCase();
  if (normalized === "true") {
    return true;
  }
  if (normalized === "false") {
    return false;
  }
  return null;
}

function normalizedOpenAiCompatibleStorageBaseUrl(rawBaseUrl: string | null) {
  if (!rawBaseUrl?.trim()) {
    return null;
  }

  try {
    return normalizedOpenAiCompatibleBaseUrl(rawBaseUrl, true);
  } catch {
    return normalizedLooseBaseUrl(rawBaseUrl);
  }
}

function shouldCanonicalizeOpenAiCompatibleApiConfig(
  authMode: AuthMode,
  summary: RuntimeConfigSummary,
) {
  if (authMode !== "apiKey") {
    return summary.usesOpenAICompatibilityProvider;
  }

  if (summary.usesOpenAICompatibilityProvider) {
    return true;
  }

  return (
    summary.providerId?.trim().toLowerCase() === "openai" &&
    Boolean(summary.baseUrl?.trim())
  );
}

function escapeTomlString(value: string) {
  return value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
}

function runtimeIdentityKeyFromAuth(authData: Buffer) {
  const canonicalJson = canonicalJsonBuffer(authData);
  if (!canonicalJson) {
    return authData.toString("base64");
  }

  return canonicalJson.toString("base64");
}

function canonicalJsonBuffer(data: Buffer) {
  try {
    const parsed = JSON.parse(data.toString("utf8")) as unknown;
    return Buffer.from(stableStringify(parsed), "utf8");
  } catch {
    return null;
  }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((entry) => stableStringify(entry)).join(",")}]`;
  }

  const entries = Object.entries(value as Record<string, unknown>).sort(
    ([left], [right]) => left.localeCompare(right),
  );

  return `{${entries
    .map(([key, entry]) => `${JSON.stringify(key)}:${stableStringify(entry)}`)
    .join(",")}}`;
}

function canonicalConfigIdentityKey(configData: Buffer | null) {
  if (!configData) {
    return "";
  }

  return configData
    .toString("utf8")
    .replaceAll("\r\n", "\n")
    .trim();
}

function chatGptAccountIdentity(authData: Buffer) {
  const envelope = parseAuthEnvelope(authData);
  if (!envelope) {
    return null;
  }

  const accountId =
    normalizedIdentityComponent(envelope.tokens?.account_id) ??
    normalizedIdentityComponent(
      decodeJwtClaims(envelope.tokens?.id_token)?.account_id,
    ) ??
    normalizedIdentityComponent(
      decodeJwtClaims(envelope.tokens?.access_token)?.account_id,
    );
  if (accountId) {
    return `account:${accountId}`;
  }

  const email =
    normalizedIdentityComponent(decodeJwtClaims(envelope.tokens?.id_token)?.email) ??
    normalizedIdentityComponent(
      decodeJwtClaims(envelope.tokens?.access_token)?.email,
    );
  if (email) {
    return `email:${email}`;
  }

  const subject =
    normalizedIdentityComponent(decodeJwtClaims(envelope.tokens?.id_token)?.sub) ??
    normalizedIdentityComponent(
      decodeJwtClaims(envelope.tokens?.access_token)?.sub,
    );
  if (subject) {
    return `sub:${subject}`;
  }

  return null;
}

function decodeJwtClaims(token: string | undefined) {
  if (!token?.trim()) {
    return null;
  }

  const segments = token.split(".");
  if (segments.length < 2) {
    return null;
  }

  try {
    const payload = Buffer.from(normalizeBase64Url(segments[1]), "base64");
    return JSON.parse(payload.toString("utf8")) as {
      account_id?: string;
      email?: string;
      sub?: string;
    };
  } catch {
    return null;
  }
}

function normalizeBase64Url(value: string) {
  const replaced = value.replaceAll("-", "+").replaceAll("_", "/");
  const remainder = replaced.length % 4;
  return remainder === 0
    ? replaced
    : `${replaced}${"=".repeat(4 - remainder)}`;
}

function apiKeyIdentityDigest(authData: Buffer) {
  const envelope = parseAuthEnvelope(authData);
  const apiKey = envelope?.OPENAI_API_KEY?.trim();
  if (!apiKey) {
    return null;
  }

  return createHash("sha256").update(apiKey).digest("hex");
}

function normalizedIdentityComponent(value: string | undefined) {
  const normalized = value?.trim().toLowerCase() ?? "";
  return normalized || null;
}

function normalizedStableBaseUrl(rawBaseUrl: string | null) {
  if (!rawBaseUrl?.trim()) {
    return null;
  }

  try {
    const candidate = new URL(
      rawBaseUrl.includes("://") ? rawBaseUrl : `https://${rawBaseUrl}`,
    );
    candidate.search = "";
    candidate.hash = "";
    candidate.hostname = candidate.hostname.toLowerCase();
    const segments = candidate.pathname
      .split("/")
      .filter(Boolean);
    if (segments.at(-1)?.toLowerCase() === "v1") {
      segments.pop();
    }
    candidate.pathname = segments.length > 0 ? `/${segments.join("/")}` : "";
    return candidate.toString().replace(/\/$/u, "");
  } catch {
    return null;
  }
}

function isNonChatModel(modelId: string) {
  const blockedTokens = [
    "embedding",
    "moderation",
    "rerank",
    "transcribe",
    "speech",
    "audio",
    "image",
    "whisper",
    "tts",
  ];

  return blockedTokens.some((token) => modelId.includes(token));
}
