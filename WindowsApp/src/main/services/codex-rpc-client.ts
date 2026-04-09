import { once } from "node:events";
import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import {
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";

import type { LaunchConfiguration } from "./models";
import type {
  CodexAccount,
  CodexSnapshot,
  RateLimitSnapshot,
  RuntimeMaterial,
} from "./models";

export class CodexRpcError extends Error {
  constructor(
    public readonly code:
      | "missingExecutable"
      | "timeout"
      | "notLoggedIn"
      | "invalidResponse"
      | "rpc",
    message: string,
  ) {
    super(message);
    this.name = "CodexRpcError";
  }
}

export class CodexRpcClient {
  async fetchSnapshotFromCodexHome(
    codexHomeDir: string,
    launchConfiguration: LaunchConfiguration | null,
  ) {
    if (!launchConfiguration) {
      throw new CodexRpcError(
        "missingExecutable",
        "Could not find the codex executable.",
      );
    }

    const homeDir = path.dirname(codexHomeDir);
    return this.fetchSnapshotInternal({
      launchConfiguration,
      homeDir,
      codexHomeDir,
    });
  }

  async fetchSnapshotFromRuntime(
    runtimeMaterial: RuntimeMaterial,
    launchConfiguration: LaunchConfiguration | null,
  ) {
    if (!launchConfiguration) {
      throw new CodexRpcError(
        "missingExecutable",
        "Could not find the codex executable.",
      );
    }

    const tempHome = path.join(
      os.tmpdir(),
      `CodexQuotaViewer-${randomUUID()}`,
    );
    const tempCodexHome = path.join(tempHome, ".codex");

    await mkdir(tempCodexHome, { recursive: true });
    await writeFile(path.join(tempCodexHome, "auth.json"), runtimeMaterial.authData);
    if (runtimeMaterial.configData) {
      await writeFile(
        path.join(tempCodexHome, "config.toml"),
        runtimeMaterial.configData,
      );
    }

    try {
      return await this.fetchSnapshotInternal({
        launchConfiguration,
        homeDir: tempHome,
        codexHomeDir: tempCodexHome,
      });
    } finally {
      await cleanupTempHome(tempHome);
    }
  }

  private async fetchSnapshotInternal(input: {
    launchConfiguration: LaunchConfiguration;
    homeDir: string;
    codexHomeDir: string;
  }) {
    const childProcess: ChildProcessWithoutNullStreams = spawn(
      input.launchConfiguration.executablePath,
      [
        ...input.launchConfiguration.argumentPrefix,
        "-s",
        "read-only",
        "-a",
        "untrusted",
        "app-server",
      ],
      {
        env: {
          ...globalThis.process.env,
          HOME: input.homeDir,
          USERPROFILE: input.homeDir,
          CODEX_HOME: input.codexHomeDir,
        },
        windowsHide: true,
        stdio: ["pipe", "pipe", "pipe"],
      },
    );

    const stderrChunks: Buffer[] = [];
    childProcess.stderr.on("data", (chunk: Buffer) => {
      stderrChunks.push(chunk);
    });

    const stdout = createInterface({
      input: childProcess.stdout,
      crlfDelay: Infinity,
    });

    const timeout = setTimeout(() => {
      childProcess.kill();
    }, 10_000);

    try {
      await sendRequest(childProcess.stdin, "1", "initialize", {
        clientInfo: {
          name: "codex-quota-viewer-windows",
          version: "0.1.0",
        },
        protocolVersion: 2,
      });

      let account: CodexAccount | null = null;
      let rateLimits: RateLimitSnapshot | null = null;

      for await (const line of stdout) {
        if (!line.trim()) {
          continue;
        }

        const message = decodeMessage(line);
        const requestId =
          typeof message.id === "string" ? message.id : null;

        if (message.error && typeof message.error === "object") {
          const errorPayload = message.error as {
            code?: number;
            message?: string;
          };
          const errorCode = errorPayload.code ?? 0;
          const errorMessage = errorPayload.message ?? "Unknown error";
          const fallbackRateLimits = fallbackRateLimitsSnapshot(
            requestId,
            errorCode,
            errorMessage,
          );

          if (fallbackRateLimits) {
            rateLimits = fallbackRateLimits;
            if (account) {
              return {
                account,
                rateLimits,
                fetchedAt: new Date(),
              } satisfies CodexSnapshot;
            }
            continue;
          }

          if (errorCode === -32600) {
            throw new CodexRpcError(
              "notLoggedIn",
              "The current account is not signed in, or auth.json is invalid.",
            );
          }

          throw new CodexRpcError("rpc", errorMessage);
        }

        if (!requestId) {
          continue;
        }

        switch (requestId) {
          case "1":
            await sendRequest(childProcess.stdin, "2", "account/read", {});
            break;
          case "2": {
            const nextAccount = parseAccountResponse(message.result);
            if (!nextAccount) {
              throw new CodexRpcError(
                "notLoggedIn",
                "The current account is not signed in, or auth.json is invalid.",
              );
            }
            account = nextAccount;
            if (nextAccount.type === "apiKey") {
              rateLimits = quotaUnavailableRateLimitsSnapshot();
            } else {
              await sendRequest(
                childProcess.stdin,
                "3",
                "account/rateLimits/read",
                {},
              );
            }
            break;
          }
          case "3":
            rateLimits = parseRateLimitsResponse(message.result);
            break;
          default:
            break;
        }

        if (account && rateLimits) {
          return {
            account,
            rateLimits,
            fetchedAt: new Date(),
          } satisfies CodexSnapshot;
        }
      }

      await once(childProcess, "close");
      throw mapProcessFailure(
        childProcess.exitCode ?? 0,
        Buffer.concat(stderrChunks).toString("utf8").trim(),
      );
    } catch (error) {
      if (error instanceof CodexRpcError) {
        throw error;
      }

      throw mapProcessFailure(
        childProcess.exitCode ?? 0,
        Buffer.concat(stderrChunks).toString("utf8").trim(),
      );
    } finally {
      clearTimeout(timeout);
      stdout.close();
      await stopChildProcess(childProcess);
    }
  }
}

async function sendRequest(
  stdin: NodeJS.WritableStream,
  id: string,
  method: string,
  params: Record<string, unknown>,
) {
  const body = JSON.stringify({
    jsonrpc: "2.0",
    id,
    method,
    params,
  });

  stdin.write(`${body}\n`);
}

function decodeMessage(line: string) {
  try {
    return JSON.parse(line) as Record<string, unknown>;
  } catch {
    throw new CodexRpcError("invalidResponse", line);
  }
}

function parseAccountResponse(result: unknown) {
  if (!result || typeof result !== "object") {
    throw new CodexRpcError(
      "invalidResponse",
      "account/read is missing result.",
    );
  }

  const account = (result as { account?: unknown }).account;
  if (!account || typeof account !== "object") {
    return null;
  }

  return {
    type: String((account as { type?: string }).type ?? ""),
    email:
      typeof (account as { email?: unknown }).email === "string"
        ? ((account as { email: string }).email as string)
        : null,
    planType:
      typeof (account as { planType?: unknown }).planType === "string"
        ? ((account as { planType: string }).planType as string)
        : null,
  } satisfies CodexAccount;
}

function parseRateLimitsResponse(result: unknown) {
  if (!result || typeof result !== "object") {
    throw new CodexRpcError(
      "invalidResponse",
      "account/rateLimits/read is missing result.",
    );
  }

  const rateLimits = (result as { rateLimits?: unknown }).rateLimits;
  if (!rateLimits || typeof rateLimits !== "object") {
    throw new CodexRpcError(
      "invalidResponse",
      "account/rateLimits/read is missing result.",
    );
  }

  return normalizeRateLimits(rateLimits as Record<string, unknown>);
}

function normalizeRateLimits(rateLimits: Record<string, unknown>) {
  return {
    limitId:
      typeof rateLimits.limitId === "string" ? rateLimits.limitId : null,
    limitName:
      typeof rateLimits.limitName === "string" ? rateLimits.limitName : null,
    primary: normalizeRateLimitWindow(rateLimits.primary),
    secondary: normalizeRateLimitWindow(rateLimits.secondary),
    planType:
      typeof rateLimits.planType === "string" ? rateLimits.planType : null,
  } satisfies RateLimitSnapshot;
}

function normalizeRateLimitWindow(value: unknown) {
  if (!value || typeof value !== "object") {
    return null;
  }

  const entry = value as Record<string, unknown>;
  return {
    usedPercent:
      typeof entry.usedPercent === "number" ? entry.usedPercent : 0,
    windowDurationMins:
      typeof entry.windowDurationMins === "number"
        ? entry.windowDurationMins
        : null,
    resetsAt:
      typeof entry.resetsAt === "number" ? entry.resetsAt : null,
  };
}

function fallbackRateLimitsSnapshot(
  requestId: string | null,
  errorCode: number,
  message: string,
) {
  const normalized = message.trim().toLowerCase();
  if (
    requestId === "3" &&
    errorCode === -32600 &&
    normalized.includes("chatgpt authentication required to read rate limits")
  ) {
    return quotaUnavailableRateLimitsSnapshot();
  }

  return null;
}

function quotaUnavailableRateLimitsSnapshot() {
  return {
    limitId: null,
    limitName: null,
    primary: null,
    secondary: null,
    planType: null,
  } satisfies RateLimitSnapshot;
}

function mapProcessFailure(exitCode: number, stderrText: string) {
  const normalizedStderr = stderrText.toLowerCase();
  if (
    normalizedStderr.includes("codex") &&
    normalizedStderr.includes("no such file")
  ) {
    return new CodexRpcError(
      "missingExecutable",
      "Could not find the codex executable.",
    );
  }

  if (exitCode === 0 && !stderrText) {
    return new CodexRpcError("invalidResponse", "app-server exited early.");
  }

  if (stderrText) {
    return new CodexRpcError(
      "rpc",
      exitCode !== 0
        ? `app-server failed to start (exit ${exitCode}): ${stderrText}`
        : stderrText,
    );
  }

  if (exitCode !== 0) {
    return new CodexRpcError(
      "rpc",
      `app-server exited early with status ${exitCode}.`,
    );
  }

  return new CodexRpcError("timeout", "Timed out while reading quota.");
}

async function stopChildProcess(childProcess: ChildProcessWithoutNullStreams) {
  try {
    if (!childProcess.stdin.destroyed) {
      childProcess.stdin.end();
    }
  } catch {
    // Ignore stdin teardown failures during cleanup.
  }

  if (childProcess.exitCode !== null || childProcess.killed) {
    await waitForChildExit(childProcess);
    return;
  }

  childProcess.kill();
  await waitForChildExit(childProcess);
}

async function waitForChildExit(childProcess: ChildProcessWithoutNullStreams) {
  if (childProcess.exitCode !== null) {
    return;
  }

  try {
    await once(childProcess, "close");
  } catch {
    // Ignore close-wait failures during cleanup.
  }
}

async function cleanupTempHome(tempHome: string) {
  try {
    await rm(tempHome, {
      recursive: true,
      force: true,
      maxRetries: 12,
      retryDelay: 100,
    });
  } catch (error) {
    if (isRetriableCleanupError(error)) {
      return;
    }
    throw error;
  }
}

function isRetriableCleanupError(error: unknown) {
  if (!error || typeof error !== "object") {
    return false;
  }

  const code = "code" in error ? String(error.code) : "";
  return (
    code === "EBUSY" ||
    code === "EPERM" ||
    code === "ENOTEMPTY" ||
    code === "ENOENT"
  );
}
