import {
  normalizedLooseBaseUrl,
  normalizedOpenAiCompatibleBaseUrl,
  preferredModelId,
} from "./runtime-support";

export class ApiModelsProbeError extends Error {
  constructor(
    public readonly code:
      | "invalidBaseUrl"
      | "authenticationFailed"
      | "transportFailure",
    message: string,
  ) {
    super(message);
    this.name = "ApiModelsProbeError";
  }
}

export interface ApiAccountDraft {
  displayName: string;
  apiKey: string;
  normalizedBaseUrl: string;
  model: string;
  usedFallback: boolean;
  warningMessage: string | null;
}

export async function probeApiModels(apiKey: string, rawBaseUrl: string) {
  const candidates = buildModelProbeCandidates(rawBaseUrl);
  let lastError: Error | null = null;

  for (const candidate of candidates) {
    try {
      const response = await fetch(candidate.modelsUrl, {
        headers: {
          Authorization: `Bearer ${apiKey}`,
          Accept: "application/json",
        },
      });

      if (response.status === 401 || response.status === 403) {
        throw new ApiModelsProbeError(
          "authenticationFailed",
          "API authentication failed. Check the API key and endpoint permissions.",
        );
      }

      if (!response.ok) {
        throw new ApiModelsProbeError(
          "transportFailure",
          `Model probe failed with HTTP ${response.status}.`,
        );
      }

      const payload = (await response.json()) as {
        data?: Array<{ id?: string }>;
      };
      const modelIds = (payload.data ?? [])
        .map((entry) => entry.id?.trim() ?? "")
        .filter(Boolean);

      if (modelIds.length === 0) {
        throw new ApiModelsProbeError(
          "transportFailure",
          "Model probe returned no usable models.",
        );
      }

      return {
        modelIds,
        normalizedBaseUrl: candidate.normalizedBaseUrl,
      };
    } catch (error) {
      if (
        error instanceof ApiModelsProbeError &&
        (error.code === "authenticationFailed" ||
          error.code === "invalidBaseUrl")
      ) {
        throw error;
      }
      lastError =
        error instanceof Error
          ? error
          : new ApiModelsProbeError(
              "transportFailure",
              "Unknown transport error.",
            );
    }
  }

  throw (
    lastError ??
    new ApiModelsProbeError(
      "transportFailure",
      "Unknown transport error.",
    )
  );
}

export function buildFallbackApiAccountDraft(input: {
  apiKey: string;
  rawBaseUrl: string;
  displayName?: string | null;
  model?: string | null;
}): ApiAccountDraft {
  const normalizedBaseUrl = fallbackNormalizedBaseUrl(input.rawBaseUrl);
  return {
    displayName:
      normalizeDisplayName(input.displayName, normalizedBaseUrl) ??
      normalizedBaseUrl,
    apiKey: input.apiKey.trim(),
    normalizedBaseUrl,
    model: input.model?.trim() || "gpt-5.4",
    usedFallback: true,
    warningMessage: "Auto-detect failed, fallback applied.",
  };
}

export async function buildApiAccountDraft(input: {
  apiKey: string;
  rawBaseUrl: string;
  displayName?: string | null;
  model?: string | null;
}) {
  const trimmedApiKey = input.apiKey.trim();
  const trimmedBaseUrl = input.rawBaseUrl.trim();

  if (!trimmedApiKey) {
    throw new Error("API key is required.");
  }
  if (!trimmedBaseUrl) {
    throw new Error("Base URL is required.");
  }

  try {
    const probeResult = await probeApiModels(trimmedApiKey, trimmedBaseUrl);
    return {
      displayName:
        normalizeDisplayName(input.displayName, probeResult.normalizedBaseUrl) ??
        probeResult.normalizedBaseUrl,
      apiKey: trimmedApiKey,
      normalizedBaseUrl: probeResult.normalizedBaseUrl,
      model:
        input.model?.trim() ||
        preferredModelId(probeResult.modelIds) ||
        "gpt-5.4",
      usedFallback: false,
      warningMessage: null,
    } satisfies ApiAccountDraft;
  } catch (error) {
    if (
      error instanceof ApiModelsProbeError &&
      (error.code === "invalidBaseUrl" ||
        error.code === "authenticationFailed")
    ) {
      throw error;
    }

    return buildFallbackApiAccountDraft(input);
  }
}

function buildModelProbeCandidates(rawBaseUrl: string) {
  try {
    const withoutV1 = normalizedOpenAiCompatibleBaseUrl(rawBaseUrl, false);
    const withV1 = normalizedOpenAiCompatibleBaseUrl(rawBaseUrl, true);
    return Array.from(
      new Set([withV1, withoutV1]),
    ).map((normalizedBaseUrl) => ({
      normalizedBaseUrl,
      modelsUrl: new URL(`${normalizedBaseUrl}/models`),
    }));
  } catch {
    throw new ApiModelsProbeError(
      "invalidBaseUrl",
      "Base URL is not a valid OpenAI-compatible endpoint.",
    );
  }
}

function fallbackNormalizedBaseUrl(rawBaseUrl: string) {
  try {
    return normalizedOpenAiCompatibleBaseUrl(rawBaseUrl, true);
  } catch {
    const loose = normalizedLooseBaseUrl(rawBaseUrl);
    if (!loose) {
      throw new ApiModelsProbeError(
        "invalidBaseUrl",
        "Base URL is not a valid OpenAI-compatible endpoint.",
      );
    }
    return loose;
  }
}

function normalizeDisplayName(
  displayName: string | null | undefined,
  normalizedBaseUrl: string,
) {
  const trimmedDisplayName = displayName?.trim();
  if (trimmedDisplayName) {
    return trimmedDisplayName;
  }

  try {
    return new URL(normalizedBaseUrl).host;
  } catch {
    return normalizedBaseUrl;
  }
}
