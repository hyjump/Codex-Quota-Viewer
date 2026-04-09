import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  mkdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { existsSync } from "node:fs";

import {
  DEFAULT_SETTINGS,
  IDLE_OPERATION_STATE,
  SESSION_MANAGER_PORT,
  type AccountSummary,
  type BootstrapPayload,
  type ChatGPTLoginMode,
  type OperationKind,
  type OperationState,
  type ProfileHealthStatus,
  type RestorePointSummary,
  type SessionManagerStatus,
  type ViewerSettings,
} from "@shared/contracts";
import {
  localized,
  refreshIntervalMs,
  resolveLanguage,
} from "@shared/localization";

import {
  BackupManager,
  DirectFileMutationWriter,
  ProtectedFileMutationContext,
  type FileMutationWriter,
} from "./backup-manager";
import { VaultAccountStore } from "./account-vault-store";
import { mergeRuntimeConfig } from "./config-merge";
import {
  deriveDesktopExecutablePath,
  resolveCodexDesktopExecutable,
  resolveCodexLaunchConfiguration,
} from "./codex-cli";
import { CodexRpcClient } from "./codex-rpc-client";
import { buildApiAccountDraft } from "./api-account";
import { resolveAccountSummaryDisplayName } from "./account-display-name";
import { LaunchAtLoginManager } from "./launch-at-login";
import type {
  CodexSnapshot,
  LaunchConfiguration,
  RestorePointManifest,
  RuntimeMaterial,
  VaultAccountRecord,
  VaultQuotaSnapshotRecord,
} from "./models";
import type { ViewerPaths } from "./paths";
import { ensureViewerDirectories } from "./paths";
import { QuotaCacheStore } from "./quota-cache-store";
import {
  classifyProfileHealth,
  quotaOverviewFromSnapshot,
} from "./quota-utils";
import { RolloutProviderSynchronizer } from "./rollout-provider-sync";
import { SessionManagerController } from "./session-manager-controller";
import { SettingsStore } from "./settings-store";
import { ThreadRepairClient } from "./thread-repair-client";
import { WindowsDesktopController } from "./windows-desktop-controller";
import {
  canonicalRuntimeMaterialForStorage,
  displayHost,
  parseRuntimeConfig,
  resolveAuthMode,
  stableAccountRecordId,
  stableRuntimeIdentityMatches,
  synthesizedOpenAiCompatibleConfig,
} from "./runtime-support";

export interface AppServiceOptions {
  paths: ViewerPaths;
  bundleRootDir: string;
  currentExecutablePath: string;
  preferredLanguagesProvider: () => readonly string[];
}

export class AppService {
  private readonly settingsStore: SettingsStore;
  private readonly quotaCacheStore: QuotaCacheStore;
  private readonly vaultStore: VaultAccountStore;
  private readonly backupManager: BackupManager;
  private readonly rpcClient = new CodexRpcClient();
  private readonly rolloutSynchronizer = new RolloutProviderSynchronizer();
  private readonly launchAtLoginManager = new LaunchAtLoginManager();
  private readonly desktopController = new WindowsDesktopController();
  private readonly listeners = new Set<() => void>();
  private readonly sessionManagerController: SessionManagerController;
  private readonly threadRepairClient: ThreadRepairClient;

  private initialized = false;
  private settings: ViewerSettings = { ...DEFAULT_SETTINGS };
  private currentRuntimeMaterial: RuntimeMaterial | null = null;
  private currentSnapshot: CodexSnapshot | null = null;
  private currentHealthStatus: ProfileHealthStatus = "readFailure";
  private currentError: string | null = null;
  private quotaRecords = new Map<string, VaultQuotaSnapshotRecord>();
  private latestRestorePoint: RestorePointManifest | null = null;
  private operationState: OperationState = { ...IDLE_OPERATION_STATE };
  private accountSummaries: AccountSummary[] = [];
  private currentAccountId: string | null = null;
  private resolvedCliLaunchConfiguration: LaunchConfiguration | null = null;
  private resolvedDesktopExecutablePath: string | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private sessionManagerStatus: SessionManagerStatus = {
    running: false,
    baseUrl: `http://127.0.0.1:${SESSION_MANAGER_PORT}`,
    lastLaunchResult: null,
    lastError: null,
  };

  constructor(private readonly options: AppServiceOptions) {
    this.settingsStore = new SettingsStore(options.paths);
    this.quotaCacheStore = new QuotaCacheStore(options.paths);
    this.vaultStore = new VaultAccountStore(options.paths);
    this.backupManager = new BackupManager(options.paths.backupsDir);
    this.sessionManagerController = new SessionManagerController(
      options.bundleRootDir,
      options.paths.sessionManagerUiConfigFile,
      () => this.resolvedLanguage(),
    );
    this.threadRepairClient = new ThreadRepairClient(
      `http://127.0.0.1:${SESSION_MANAGER_PORT}`,
    );
  }

  onDidChange(listener: () => void) {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  async bootstrap() {
    await this.initialize();
    if (!this.accountSummaries.length) {
      await this.refreshAllInternal(false);
    }
    return this.buildBootstrapPayload();
  }

  async getSettings() {
    await this.initialize();
    return this.settings;
  }

  async updateSettings(patch: Partial<ViewerSettings>) {
    await this.initialize();
    this.settings = {
      ...this.settings,
      ...patch,
    };
    await this.persistSettings();
    await this.applySettingsSideEffects();
    this.emitChange();
    return this.buildBootstrapPayload();
  }

  async refreshAll() {
    await this.initialize();
    await this.runExclusiveOperation("refreshAll", async () => {
      await this.refreshAllInternal(true);
      return {
        message: localized(
          this.resolvedLanguage(),
          "Refreshed all accounts.",
          "已刷新全部账号。",
        ),
      };
    });
    return this.buildBootstrapPayload();
  }

  async listAccounts() {
    await this.initialize();
    if (!this.accountSummaries.length) {
      await this.refreshAllInternal(false);
    }
    return this.accountSummaries;
  }

  async beginChatGPTLogin(mode: ChatGPTLoginMode) {
    await this.initialize();
    this.startBackgroundOperation("chatgptLogin", async () => {
      const launchConfiguration = await this.refreshExecutableResolutions();
      if (!launchConfiguration) {
        throw new Error(
          localized(
            this.resolvedLanguage(),
            "Codex executable was not found in PATH or the configured override.",
            "未在 PATH 或配置的覆盖路径中找到 Codex 可执行文件。",
          ),
        );
      }

      const runtimeMaterial = await this.runChatGptLogin(mode, launchConfiguration);
      const accountId = stableAccountRecordId(
        canonicalRuntimeMaterialForStorage(runtimeMaterial),
      );
      const restorePoint = await this.createAccountRestorePoint(
        localized(
          this.resolvedLanguage(),
          "Add ChatGPT account",
          "添加 ChatGPT 账号",
        ),
        [accountId],
      );
      const writer = new ProtectedFileMutationContext(restorePoint);
      const result = await this.vaultStore.upsertAccount({
        fallbackDisplayName: "ChatGPT Account",
        source: "manualChatGPT",
        runtimeMaterial,
        writer,
      });

      this.latestRestorePoint = restorePoint;
      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          `Added ${result.record.metadata.displayName}.`,
          `已添加 ${result.record.metadata.displayName}。`,
        ),
        restorePoint,
      };
    });

    return this.operationState;
  }

  async createApiAccount(input: {
    displayName?: string | null;
    apiKey: string;
    baseUrl: string;
    model?: string | null;
  }) {
    await this.initialize();
    await this.runExclusiveOperation("apiAccountCreate", async () => {
      const draft = await buildApiAccountDraft({
        apiKey: input.apiKey,
        rawBaseUrl: input.baseUrl,
        displayName: input.displayName,
        model: input.model,
      });

      const runtimeMaterial: RuntimeMaterial = {
        authData: Buffer.from(
          JSON.stringify(
            {
              OPENAI_API_KEY: draft.apiKey,
              auth_mode: "apikey",
            },
            null,
            2,
          ),
          "utf8",
        ),
        configData: synthesizedOpenAiCompatibleConfig(
          draft.normalizedBaseUrl,
          draft.model,
        ),
      };

      const accountId = stableAccountRecordId(
        canonicalRuntimeMaterialForStorage(runtimeMaterial),
      );
      const restorePoint = await this.createAccountRestorePoint(
        localized(
          this.resolvedLanguage(),
          `Add API account ${draft.displayName}`,
          `添加 API 账号 ${draft.displayName}`,
        ),
        [accountId],
      );
      const writer = new ProtectedFileMutationContext(restorePoint);
      await this.vaultStore.createApiAccount({
        displayName: draft.displayName,
        apiKey: draft.apiKey,
        baseUrl: draft.normalizedBaseUrl,
        model: draft.model,
        writer,
      });
      this.latestRestorePoint = restorePoint;
      await this.refreshAllInternal(false);
      return {
        message: draft.warningMessage
          ? `${localized(
              this.resolvedLanguage(),
              "Added API account with fallback configuration.",
              "已使用兜底配置添加 API 账号。",
            )} ${draft.warningMessage}`
          : localized(
              this.resolvedLanguage(),
              "Added API account.",
              "已添加 API 账号。",
            ),
        restorePoint,
      };
    });

    return this.buildBootstrapPayload();
  }

  async renameAccount(id: string, name: string) {
    await this.initialize();
    await this.runExclusiveOperation("renameAccount", async () => {
      await this.vaultStore.renameAccount(id, name);
      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          "Account renamed.",
          "账号已重命名。",
        ),
      };
    });
    return this.buildBootstrapPayload();
  }

  async forgetAccount(id: string) {
    await this.initialize();
    await this.runExclusiveOperation("forgetAccount", async () => {
      const restorePoint = await this.createAccountRestorePoint(
        localized(
          this.resolvedLanguage(),
          "Forget saved account",
          "移除已保存账号",
        ),
        [id],
      );
      const writer = new ProtectedFileMutationContext(restorePoint);
      await this.vaultStore.forgetAccount(id, writer);
      this.latestRestorePoint = restorePoint;
      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          "Saved account removed.",
          "已移除保存的账号。",
        ),
        restorePoint,
      };
    });
    return this.buildBootstrapPayload();
  }

  async switchAccount(id: string) {
    await this.initialize();
    await this.runExclusiveOperation("switchAccount", async () => {
      const launchConfiguration = await this.refreshExecutableResolutions();
      const desktopExecutablePath =
        this.resolvedDesktopExecutablePath ??
        deriveDesktopExecutablePath(
          launchConfiguration?.executablePath ?? null,
        );

      const snapshot = await this.vaultStore.loadSnapshot();
      const target = snapshot.accounts.find((entry) => entry.metadata.id === id);
      if (!target) {
        throw new Error(
          localized(
            this.resolvedLanguage(),
            "Saved account not found.",
            "未找到已保存账号。",
          ),
        );
      }

      const effectiveConfig = effectiveTargetConfigData(target);
      const targetProviderId = resolveTargetProviderId(target, effectiveConfig);
      const rolloutFilesToUpdate = await this.rolloutSynchronizer.plannedUpdates(
        [this.options.paths.sessionsDir, this.options.paths.archivedSessionsDir],
        targetProviderId,
      );
      const filesToBackup = deduplicatePaths([
        ...this.baseProtectedMutationPaths(),
        ...this.vaultStore.protectedMutationFilePathsForId(target.metadata.id),
        ...rolloutFilesToUpdate,
      ]);

      const previouslyRunning = await this.desktopController.closeIfRunning();
      let restorePoint: RestorePointManifest | null = null;

      try {
        restorePoint = await this.backupManager.createRestorePoint({
          reason: "safe-switch",
          summary: `Switch to ${target.metadata.displayName}`,
          files: filesToBackup,
          codexWasRunning: previouslyRunning,
        });
        const writer = new ProtectedFileMutationContext(restorePoint);
        const currentConfigData = this.currentRuntimeMaterial?.configData ??
          (existsSync(this.options.paths.currentConfigFile)
            ? await readFile(this.options.paths.currentConfigFile)
            : null);
        const mergedConfig = mergeRuntimeConfig(currentConfigData, effectiveConfig);

        await writer.writeFile(
          this.options.paths.currentAuthFile,
          target.runtimeMaterial.authData,
        );
        await writer.writeFile(
          this.options.paths.currentConfigFile,
          mergedConfig,
        );
        await this.rolloutSynchronizer.syncProviders(
          [this.options.paths.sessionsDir, this.options.paths.archivedSessionsDir],
          targetProviderId,
          writer,
        );
        await this.ensureSessionManagerRunning();
        await this.threadRepairClient.rescanAndRepair();

        this.settings = {
          ...this.settings,
          preferredAccountId: target.metadata.id,
        };
        await this.saveSettingsWithWriter(writer, this.settings);
        await this.vaultStore.noteAccountUsed(target.metadata.id, writer);
        this.latestRestorePoint = restorePoint;

        await this.desktopController.reopenIfNeeded(
          previouslyRunning,
          desktopExecutablePath,
        );
      } catch (error) {
        if (restorePoint) {
          try {
            await this.backupManager.restoreRestorePoint(restorePoint);
          } catch {
            throw new Error(
              localized(
                this.resolvedLanguage(),
                "The switch failed and the automatic rollback could not be completed.",
                "切换失败，且自动回滚未能完成。",
              ),
            );
          }
        }
        await this.desktopController.reopenIfNeeded(
          previouslyRunning,
          desktopExecutablePath,
        );
        throw error;
      }

      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          `Switched to ${target.metadata.displayName}.`,
          `已切换到 ${target.metadata.displayName}。`,
        ),
        restorePoint,
      };
    });

    return this.buildBootstrapPayload();
  }

  async repairNow() {
    await this.initialize();
    await this.runExclusiveOperation("repair", async () => {
      const previouslyRunning = await this.desktopController.closeIfRunning();
      const restorePoint = await this.backupManager.createRestorePoint({
        reason: "repair-local-threads",
        summary: "Repair local thread metadata",
        files: this.baseProtectedMutationPaths(),
        codexWasRunning: previouslyRunning,
      });

      try {
        await this.ensureSessionManagerRunning();
        await this.threadRepairClient.rescanAndRepair();
        await this.desktopController.reopenIfNeeded(
          previouslyRunning,
          this.resolvedDesktopExecutablePath,
        );
      } catch (error) {
        await this.backupManager.restoreRestorePoint(restorePoint);
        await this.desktopController.reopenIfNeeded(
          previouslyRunning,
          this.resolvedDesktopExecutablePath,
        );
        throw error;
      }

      this.latestRestorePoint = restorePoint;
      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          "Repaired local thread metadata.",
          "已修复本地线程元数据。",
        ),
        restorePoint,
      };
    });
    return this.buildBootstrapPayload();
  }

  async rollbackLastChange() {
    await this.initialize();
    await this.runExclusiveOperation("rollback", async () => {
      const previouslyRunning = await this.desktopController.closeIfRunning();
      const manifest = await this.backupManager.restoreLatestRestorePoint();
      this.latestRestorePoint = manifest;
      await this.desktopController.reopenIfNeeded(
        previouslyRunning,
        this.resolvedDesktopExecutablePath,
      );
      await this.refreshAllInternal(false);
      return {
        message: localized(
          this.resolvedLanguage(),
          "Rolled back the latest change.",
          "已回滚最近一次变更。",
        ),
        restorePoint: manifest,
      };
    });
    return this.buildBootstrapPayload();
  }

  async getOperationState() {
    await this.initialize();
    return this.operationState;
  }

  async ensureSessionManagerRunning() {
    await this.initialize();
    const result = await this.sessionManagerController.ensureServiceRunning();
    this.sessionManagerStatus = await this.sessionManagerController.getStatus();
    this.sessionManagerStatus.lastLaunchResult = result;
    this.emitChange();
    return this.sessionManagerStatus;
  }

  getAppDataDir() {
    return this.options.paths.appDataDir;
  }

  stop() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }
    this.sessionManagerController.stopManagedProcess();
  }

  private async initialize() {
    if (this.initialized) {
      return;
    }

    await ensureViewerDirectories(this.options.paths);
    this.settings = await this.settingsStore.load();
    this.quotaRecords = new Map(
      (await this.quotaCacheStore.load()).map((entry) => [entry.accountId, entry]),
    );
    this.latestRestorePoint = await this.backupManager.latestRestorePoint();
    await this.refreshExecutableResolutions();
    await this.applySettingsSideEffects();
    this.sessionManagerStatus = await this.sessionManagerController.getStatus();
    this.initialized = true;
  }

  private async applySettingsSideEffects() {
    const resolvedLanguage = this.resolvedLanguage();
    if (this.settings.lastResolvedLanguage !== resolvedLanguage) {
      this.settings = {
        ...this.settings,
        lastResolvedLanguage: resolvedLanguage,
      };
      await this.persistSettings();
    }

    await writeFile(
      this.options.paths.sessionManagerUiConfigFile,
      JSON.stringify({ language: resolvedLanguage }, null, 2),
      "utf8",
    );

    await this.launchAtLoginManager.sync(
      this.settings.launchAtLoginEnabled,
      this.options.currentExecutablePath,
    );
    await this.launchAtLoginManager.refreshIfNeeded(
      this.settings.launchAtLoginEnabled,
      this.options.currentExecutablePath,
    );

    this.scheduleRefreshTimer();
  }

  private scheduleRefreshTimer() {
    if (this.refreshTimer) {
      clearInterval(this.refreshTimer);
      this.refreshTimer = null;
    }

    const intervalMs = refreshIntervalMs(this.settings.refreshIntervalPreset);
    if (!intervalMs) {
      return;
    }

    this.refreshTimer = setInterval(() => {
      if (this.operationState.status === "running") {
        return;
      }

      void this.refreshAllInternal(true).catch(() => {
        return;
      });
    }, intervalMs);
  }

  private async refreshExecutableResolutions() {
    this.resolvedCliLaunchConfiguration = resolveCodexLaunchConfiguration({
      cliOverridePath: this.settings.codexExecutablePathOverride,
    });
    this.resolvedDesktopExecutablePath = resolveCodexDesktopExecutable(
      {
        desktopOverridePath: this.settings.codexDesktopExecutablePathOverride,
      },
      this.resolvedCliLaunchConfiguration,
    ).executablePath;
    return this.resolvedCliLaunchConfiguration;
  }

  private async refreshAllInternal(emitChanges: boolean) {
    await this.refreshExecutableResolutions();
    this.currentRuntimeMaterial = await this.loadCurrentRuntimeMaterial();
    this.currentSnapshot = null;
    this.currentError = null;
    this.currentHealthStatus = "readFailure";

    if (this.currentRuntimeMaterial) {
      try {
        this.currentSnapshot = await this.rpcClient.fetchSnapshotFromRuntime(
          this.currentRuntimeMaterial,
          this.resolvedCliLaunchConfiguration,
        );
        this.currentHealthStatus = "healthy";
      } catch (error) {
        this.currentHealthStatus = classifyProfileHealth(error);
        this.currentError = error instanceof Error ? error.message : String(error);
      }

      await this.captureCurrentRuntimeIfNeeded();
    }

    const snapshot = await this.vaultStore.loadSnapshot();
    const nextQuotaRecords = new Map<string, VaultQuotaSnapshotRecord>();

    for (const record of snapshot.accounts) {
      const isCurrent =
        this.currentRuntimeMaterial !== null &&
        stableRuntimeIdentityMatches(
          record.runtimeMaterial,
          this.currentRuntimeMaterial,
        );

      if (isCurrent && this.currentSnapshot) {
        nextQuotaRecords.set(record.metadata.id, {
          accountId: record.metadata.id,
          snapshot: this.currentSnapshot,
          healthStatus: this.currentHealthStatus,
          errorSummary: this.currentError,
          fetchedAt: this.currentSnapshot.fetchedAt.toISOString(),
          authMode: record.metadata.authMode,
          isCurrent: true,
        });
        continue;
      }

      if (record.metadata.authMode === "apiKey") {
        nextQuotaRecords.set(record.metadata.id, {
          accountId: record.metadata.id,
          snapshot: null,
          healthStatus: "healthy",
          errorSummary: "Official quota unavailable",
          fetchedAt: new Date().toISOString(),
          authMode: "apiKey",
          isCurrent,
        });
        continue;
      }

      try {
        const snapshotValue = await this.rpcClient.fetchSnapshotFromRuntime(
          record.runtimeMaterial,
          this.resolvedCliLaunchConfiguration,
        );
        nextQuotaRecords.set(record.metadata.id, {
          accountId: record.metadata.id,
          snapshot: snapshotValue,
          healthStatus: "healthy",
          errorSummary: null,
          fetchedAt: snapshotValue.fetchedAt.toISOString(),
          authMode: record.metadata.authMode,
          isCurrent,
        });
      } catch (error) {
        nextQuotaRecords.set(record.metadata.id, {
          accountId: record.metadata.id,
          snapshot: null,
          healthStatus: classifyProfileHealth(error),
          errorSummary: error instanceof Error ? error.message : String(error),
          fetchedAt: new Date().toISOString(),
          authMode: record.metadata.authMode,
          isCurrent,
        });
      }
    }

    this.quotaRecords = nextQuotaRecords;
    await this.quotaCacheStore.save(Array.from(this.quotaRecords.values()));
    this.latestRestorePoint = await this.backupManager.latestRestorePoint();
    this.accountSummaries = this.buildAccountSummaries(snapshot.accounts);
    this.currentAccountId =
      this.accountSummaries.find((entry) => entry.current)?.id ?? null;
    this.sessionManagerStatus = await this.sessionManagerController.getStatus();

    if (emitChanges) {
      this.emitChange();
    }
  }

  private buildAccountSummaries(vaultRecords: readonly VaultAccountRecord[]) {
    const summaries: AccountSummary[] = vaultRecords.map((record) => {
      const quotaRecord = this.quotaRecords.get(record.metadata.id) ?? null;
      return this.accountSummaryFromVaultRecord(record, quotaRecord);
    });

    if (
      this.currentRuntimeMaterial &&
      !summaries.some((entry) => entry.current)
    ) {
      summaries.unshift(this.syntheticCurrentAccountSummary());
    }

    return summaries.sort((left, right) => {
      if (left.current !== right.current) {
        return left.current ? -1 : 1;
      }
      return left.displayName.localeCompare(right.displayName);
    });
  }

  private accountSummaryFromVaultRecord(
    record: VaultAccountRecord,
    quotaRecord: VaultQuotaSnapshotRecord | null,
  ) {
    const runtimeSummary = parseRuntimeConfig(record.runtimeMaterial.configData);
    const quota = quotaOverviewFromSnapshot(quotaRecord?.snapshot ?? null);
    const current =
      this.currentRuntimeMaterial !== null &&
      stableRuntimeIdentityMatches(record.runtimeMaterial, this.currentRuntimeMaterial);

    return {
      id: record.metadata.id,
      displayName: resolveAccountSummaryDisplayName(
        record.metadata.displayName,
        quotaRecord?.snapshot?.account.email ?? null,
      ),
      source: record.metadata.source,
      authMode: record.metadata.authMode,
      providerId: runtimeSummary.providerId,
      threadProviderId: runtimeSummary.threadProviderId,
      providerDisplayName: runtimeSummary.providerName,
      baseUrl: runtimeSummary.baseUrl,
      baseUrlHost: displayHost(runtimeSummary.baseUrl),
      model: runtimeSummary.model,
      current,
      lastUsedAt: record.metadata.lastUsedAt,
      healthStatus: quotaRecord?.healthStatus ?? "healthy",
      errorMessage: quotaRecord?.errorSummary ?? null,
      quota,
    } satisfies AccountSummary;
  }

  private syntheticCurrentAccountSummary() {
    const runtimeSummary = parseRuntimeConfig(this.currentRuntimeMaterial?.configData ?? null);
    const quota = quotaOverviewFromSnapshot(this.currentSnapshot);
    return {
      id: "current-runtime",
      displayName:
        this.currentSnapshot?.account.email ??
        localized(this.resolvedLanguage(), "Current Account", "当前账号"),
      source: "currentRuntime",
      authMode:
        this.currentSnapshot?.account.type === "apiKey"
          ? "apiKey"
          : resolveAuthMode(this.currentRuntimeMaterial?.authData ?? Buffer.alloc(0)),
      providerId: runtimeSummary.providerId,
      threadProviderId: runtimeSummary.threadProviderId,
      providerDisplayName: runtimeSummary.providerName,
      baseUrl: runtimeSummary.baseUrl,
      baseUrlHost: displayHost(runtimeSummary.baseUrl),
      model: runtimeSummary.model,
      current: true,
      lastUsedAt: null,
      healthStatus: this.currentHealthStatus,
      errorMessage: this.currentError,
      quota,
    } satisfies AccountSummary;
  }

  private buildBootstrapPayload(): BootstrapPayload {
    return {
      settings: this.settings,
      accounts: this.accountSummaries,
      currentAccountId: this.currentAccountId,
      sessionManagerStatus: this.sessionManagerStatus,
      operationState: this.operationState,
      latestRestorePoint: this.latestRestorePoint
        ? toRestorePointSummary(this.latestRestorePoint)
        : null,
      runtimePaths: {
        appDataDir: this.options.paths.appDataDir,
        codexHomeDir: this.options.paths.codexHomeDir,
        codexExecutable: this.resolvedCliLaunchConfiguration?.executablePath ?? null,
        codexDesktopExecutable: this.resolvedDesktopExecutablePath,
      },
    };
  }

  private async loadCurrentRuntimeMaterial() {
    if (!existsSync(this.options.paths.currentAuthFile)) {
      return null;
    }

    const authData = await readFile(this.options.paths.currentAuthFile);
    const configData = existsSync(this.options.paths.currentConfigFile)
      ? await readFile(this.options.paths.currentConfigFile)
      : null;

    return {
      authData,
      configData,
    } satisfies RuntimeMaterial;
  }

  private async captureCurrentRuntimeIfNeeded() {
    if (!this.currentRuntimeMaterial) {
      return;
    }

    const snapshot = await this.vaultStore.loadSnapshot();
    const canonicalRuntime = canonicalRuntimeMaterialForStorage(
      this.currentRuntimeMaterial,
    );
    const accountId = stableAccountRecordId(canonicalRuntime);
    const existing = snapshot.accounts.find((entry) => entry.metadata.id === accountId);
    const writer =
      existing &&
      !buffersEqual(existing.runtimeMaterial.authData, canonicalRuntime.authData)
        ? new ProtectedFileMutationContext(
            await this.createAccountRestorePoint(
              localized(
                this.resolvedLanguage(),
                "Capture current account",
                "保存当前账号",
              ),
              [accountId],
            ),
          )
        : new DirectFileMutationWriter();

    await this.vaultStore.upsertAccount({
      fallbackDisplayName:
        this.currentSnapshot?.account.email ??
        localized(this.resolvedLanguage(), "Current Account", "当前账号"),
      source: "currentRuntime",
      runtimeMaterial: this.currentRuntimeMaterial,
      writer,
    });
  }

  private async runExclusiveOperation(
    kind: OperationKind,
    task: () => Promise<{
      message: string;
      restorePoint?: RestorePointManifest | null;
    }>,
  ) {
    if (this.operationState.status === "running") {
      throw new Error(
        localized(
          this.resolvedLanguage(),
          "Another operation is already running.",
          "已有其他操作正在进行中。",
        ),
      );
    }

    this.operationState = {
      ...IDLE_OPERATION_STATE,
      status: "running",
      kind,
      message: null,
      error: null,
      startedAt: new Date().toISOString(),
      finishedAt: null,
    };
    this.emitChange();

    try {
      const result = await task();
      this.operationState = {
        ...IDLE_OPERATION_STATE,
        status: "succeeded",
        kind,
        message: result.message,
        error: null,
        startedAt: this.operationState.startedAt,
        finishedAt: new Date().toISOString(),
        lastRestorePoint: result.restorePoint
          ? toRestorePointSummary(result.restorePoint)
          : this.latestRestorePoint
            ? toRestorePointSummary(this.latestRestorePoint)
            : null,
      };
      this.emitChange();
    } catch (error) {
      this.operationState = {
        ...IDLE_OPERATION_STATE,
        status: "failed",
        kind,
        message: null,
        error: error instanceof Error ? error.message : String(error),
        startedAt: this.operationState.startedAt,
        finishedAt: new Date().toISOString(),
        lastRestorePoint: this.latestRestorePoint
          ? toRestorePointSummary(this.latestRestorePoint)
          : null,
      };
      this.emitChange();
      throw error;
    }
  }

  private startBackgroundOperation(
    kind: OperationKind,
    task: () => Promise<{
      message: string;
      restorePoint?: RestorePointManifest | null;
    }>,
  ) {
    if (this.operationState.status === "running") {
      throw new Error(
        localized(
          this.resolvedLanguage(),
          "Another operation is already running.",
          "已有其他操作正在进行中。",
        ),
      );
    }

    this.operationState = {
      ...IDLE_OPERATION_STATE,
      status: "running",
      kind,
      startedAt: new Date().toISOString(),
      finishedAt: null,
      message: localized(
        this.resolvedLanguage(),
        "Waiting for ChatGPT login to finish...",
        "正在等待 ChatGPT 登录完成...",
      ),
    };
    this.emitChange();

    void (async () => {
      try {
        const result = await task();
        this.operationState = {
          ...IDLE_OPERATION_STATE,
          status: "succeeded",
          kind,
          startedAt: this.operationState.startedAt,
          finishedAt: new Date().toISOString(),
          message: result.message,
          lastRestorePoint: result.restorePoint
            ? toRestorePointSummary(result.restorePoint)
            : null,
        };
        this.emitChange();
      } catch (error) {
        this.operationState = {
          ...IDLE_OPERATION_STATE,
          status: "failed",
          kind,
          startedAt: this.operationState.startedAt,
          finishedAt: new Date().toISOString(),
          message: null,
          error: error instanceof Error ? error.message : String(error),
          lastRestorePoint: this.latestRestorePoint
            ? toRestorePointSummary(this.latestRestorePoint)
            : null,
        };
        this.emitChange();
      }
    })();
  }

  private async runChatGptLogin(
    mode: ChatGPTLoginMode,
    launchConfiguration: LaunchConfiguration,
  ) {
    const tempHome = path.join(
      os.tmpdir(),
      `CodexQuotaViewer-login-${Date.now()}`,
    );
    const tempCodexHome = path.join(tempHome, ".codex");
    await mkdir(tempCodexHome, { recursive: true });

    try {
      const loginProcess = spawn(
        launchConfiguration.executablePath,
        [
          ...launchConfiguration.argumentPrefix,
          "login",
          ...(mode === "deviceAuth" ? ["--device-auth"] : []),
        ],
        {
          env: {
            ...process.env,
            HOME: tempHome,
            USERPROFILE: tempHome,
            CODEX_HOME: tempCodexHome,
          },
          windowsHide: true,
          stdio: ["ignore", "pipe", "pipe"],
        },
      );

      let stdout = "";
      let stderr = "";

      loginProcess.stdout.on("data", (chunk: Buffer) => {
        const text = chunk.toString("utf8");
        stdout += text;
        if (mode === "deviceAuth") {
          const instructions = parseDeviceAuthInstructions(stdout);
          if (instructions) {
            this.operationState = {
              ...this.operationState,
              deviceAuthVerificationUri: instructions.verificationUri,
              deviceAuthUserCode: instructions.userCode,
              message: localized(
                this.resolvedLanguage(),
                "Open the verification page and enter the device code.",
                "请打开验证页面并输入设备码。",
              ),
            };
            this.emitChange();
          }
        }
      });
      loginProcess.stderr.on("data", (chunk: Buffer) => {
        stderr += chunk.toString("utf8");
      });

      const exitCode = await new Promise<number>((resolve) => {
        loginProcess.once("close", (code) => {
          resolve(code ?? 1);
        });
      });

      if (exitCode !== 0) {
        const diagnostic = stderr.trim() || stdout.trim();
        throw new Error(
          diagnostic ||
            localized(
              this.resolvedLanguage(),
              "Codex login failed.",
              "Codex 登录失败。",
            ),
        );
      }

      const authPath = path.join(tempCodexHome, "auth.json");
      if (!existsSync(authPath)) {
        throw new Error(
          localized(
            this.resolvedLanguage(),
            "Codex login did not produce auth.json.",
            "Codex 登录后没有生成 auth.json。",
          ),
        );
      }

      const authData = await readFile(authPath);
      const configPath = path.join(tempCodexHome, "config.toml");
      const configData = existsSync(configPath)
        ? await readFile(configPath)
        : null;

      return {
        authData,
        configData,
      } satisfies RuntimeMaterial;
    } finally {
      await rm(tempHome, { recursive: true, force: true });
    }
  }

  private async createAccountRestorePoint(summary: string, accountIds: readonly string[]) {
    return this.backupManager.createRestorePoint({
      reason: "account-onboarding",
      summary,
      files: this.vaultStore.protectedMutationFilePathsForIds(accountIds),
      codexWasRunning: false,
    });
  }

  private baseProtectedMutationPaths() {
    return deduplicatePaths([
      this.options.paths.currentAuthFile,
      this.options.paths.currentConfigFile,
      this.options.paths.settingsFile,
      this.options.paths.sessionManagerUiConfigFile,
      this.options.paths.accountsIndexFile,
      this.options.paths.stateDbFile,
      this.options.paths.stateDbWalFile,
      this.options.paths.stateDbShmFile,
      this.options.paths.sessionIndexFile,
      this.options.paths.sessionManagerDbFile,
      this.options.paths.sessionManagerDbWalFile,
      this.options.paths.sessionManagerDbShmFile,
    ]);
  }

  private resolvedLanguage() {
    return resolveLanguage(
      this.settings.language,
      this.options.preferredLanguagesProvider(),
    );
  }

  private async persistSettings() {
    await this.settingsStore.save(this.settings);
  }

  private async saveSettingsWithWriter(
    writer: FileMutationWriter,
    settings: ViewerSettings,
  ) {
    await writer.writeFile(
      this.options.paths.settingsFile,
      Buffer.from(JSON.stringify(settings, null, 2), "utf8"),
    );
  }

  private emitChange() {
    for (const listener of this.listeners) {
      listener();
    }
  }
}

function effectiveTargetConfigData(target: VaultAccountRecord) {
  const configData = target.runtimeMaterial.configData;
  const summary = parseRuntimeConfig(configData);

  if (configData && configData.toString("utf8").trim()) {
    if (summary.usesOpenAICompatibilityProvider) {
      return synthesizedOpenAiCompatibleConfig(summary.baseUrl, summary.model);
    }
    return configData;
  }

  if (target.metadata.authMode === "chatgpt") {
    return Buffer.from('model_provider = "openai"\n', "utf8");
  }

  const providerId =
    summary.threadProviderId ??
    target.metadata.providerId;
  if (providerId?.trim()) {
    return Buffer.from(`model_provider = "${providerId.trim()}"\n`, "utf8");
  }

  throw new Error(
    `The target profile "${target.metadata.displayName}" does not have enough runtime config to switch safely.`,
  );
}

function resolveTargetProviderId(
  target: VaultAccountRecord,
  effectiveConfigData: Buffer,
) {
  const summary = parseRuntimeConfig(effectiveConfigData);
  if (summary.threadProviderId?.trim()) {
    return summary.threadProviderId.trim();
  }
  if (target.metadata.providerId?.trim()) {
    return target.metadata.providerId.trim();
  }
  if (target.metadata.authMode === "chatgpt") {
    return "openai";
  }
  throw new Error(
    `The target profile "${target.metadata.displayName}" is missing a model provider identifier.`,
  );
}

function deduplicatePaths(filePaths: readonly string[]) {
  return Array.from(new Set(filePaths.map((entry) => path.resolve(entry))));
}

function toRestorePointSummary(manifest: RestorePointManifest): RestorePointSummary {
  return {
    id: manifest.id,
    createdAt: manifest.createdAt,
    reason: manifest.reason,
    summary: manifest.summary,
    codexWasRunning: manifest.codexWasRunning,
    files: manifest.files.length,
  };
}

function buffersEqual(left: Buffer | null, right: Buffer | null) {
  if (left === right) {
    return true;
  }
  if (!left || !right) {
    return false;
  }
  return left.equals(right);
}

function parseDeviceAuthInstructions(output: string) {
  const verificationUriMatch = output.match(/https:\/\/\S+/u);
  const userCodeMatch = output.match(/[A-Z0-9]{4,}-[A-Z0-9]{4,}/u);
  if (!verificationUriMatch || !userCodeMatch) {
    return null;
  }
  return {
    verificationUri: verificationUriMatch[0],
    userCode: userCodeMatch[0],
  };
}
