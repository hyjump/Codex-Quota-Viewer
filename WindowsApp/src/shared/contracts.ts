export type RefreshIntervalPreset =
  | "manual"
  | "oneMinute"
  | "fiveMinutes"
  | "fifteenMinutes";

export type AppLanguage = "system" | "en" | "zh";
export type ResolvedAppLanguage = "en" | "zh";
export type AuthMode = "chatgpt" | "apiKey" | "unknown";
export type ProfileHealthStatus =
  | "healthy"
  | "readFailure"
  | "needsLogin"
  | "expired";
export type AccountSource = "currentRuntime" | "manualChatGPT" | "manualAPI";
export type OperationKind =
  | "refreshAll"
  | "chatgptLogin"
  | "apiAccountCreate"
  | "renameAccount"
  | "forgetAccount"
  | "switchAccount"
  | "repair"
  | "rollback";
export type OperationStatus = "idle" | "running" | "succeeded" | "failed";
export type ChatGPTLoginMode = "browser" | "deviceAuth";
export type SessionManagerLaunchResult =
  | "reusedExistingService"
  | "startedBundledService";

export interface ViewerSettings {
  refreshIntervalPreset: RefreshIntervalPreset;
  language: AppLanguage;
  launchAtLoginEnabled: boolean;
  codexExecutablePathOverride: string | null;
  codexDesktopExecutablePathOverride: string | null;
  preferredAccountId: string | null;
  lastResolvedLanguage: ResolvedAppLanguage | null;
}

export interface QuotaWindowOverview {
  label: string;
  usedPercent: number;
  remainingPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface QuotaOverview {
  summary: string;
  windows: QuotaWindowOverview[];
  fetchedAt: string | null;
}

export interface AccountSummary {
  id: string;
  displayName: string;
  source: AccountSource;
  authMode: AuthMode;
  providerId: string | null;
  threadProviderId: string | null;
  providerDisplayName: string | null;
  baseUrl: string | null;
  baseUrlHost: string | null;
  model: string | null;
  current: boolean;
  lastUsedAt: string | null;
  healthStatus: ProfileHealthStatus;
  errorMessage: string | null;
  quota: QuotaOverview | null;
}

export interface SafeSwitchPreview {
  targetAccountId: string;
  targetDisplayName: string;
  targetProviderId: string;
  filesToBackup: string[];
  rolloutFilesToUpdate: string[];
  codexWasRunning: boolean;
}

export interface RestorePointSummary {
  id: string;
  createdAt: string;
  reason: string;
  summary: string;
  codexWasRunning: boolean;
  files: number;
}

export interface OperationState {
  status: OperationStatus;
  kind: OperationKind | null;
  message: string | null;
  error: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  deviceAuthVerificationUri: string | null;
  deviceAuthUserCode: string | null;
  lastRestorePoint: RestorePointSummary | null;
}

export interface SessionManagerStatus {
  running: boolean;
  baseUrl: string;
  lastLaunchResult: SessionManagerLaunchResult | null;
  lastError: string | null;
}

export interface BootstrapPayload {
  settings: ViewerSettings;
  accounts: AccountSummary[];
  currentAccountId: string | null;
  sessionManagerStatus: SessionManagerStatus;
  operationState: OperationState;
  latestRestorePoint: RestorePointSummary | null;
  runtimePaths: {
    appDataDir: string;
    codexHomeDir: string;
    codexExecutable: string | null;
    codexDesktopExecutable: string | null;
  };
}

export interface CreateApiAccountInput {
  displayName?: string | null;
  apiKey: string;
  baseUrl: string;
  model?: string | null;
}

export interface ViewerApi {
  bootstrap(): Promise<BootstrapPayload>;
  getSettings(): Promise<ViewerSettings>;
  updateSettings(patch: Partial<ViewerSettings>): Promise<BootstrapPayload>;
  refreshAll(): Promise<BootstrapPayload>;
  listAccounts(): Promise<AccountSummary[]>;
  beginChatGPTLogin(mode: ChatGPTLoginMode): Promise<OperationState>;
  createApiAccount(input: CreateApiAccountInput): Promise<BootstrapPayload>;
  renameAccount(id: string, name: string): Promise<BootstrapPayload>;
  forgetAccount(id: string): Promise<BootstrapPayload>;
  switchAccount(id: string): Promise<BootstrapPayload>;
  openSessionManager(): Promise<SessionManagerStatus>;
  repairNow(): Promise<BootstrapPayload>;
  rollbackLastChange(): Promise<BootstrapPayload>;
  openAppDataFolder(): Promise<void>;
  getOperationState(): Promise<OperationState>;
}

export const DEFAULT_SETTINGS: ViewerSettings = {
  refreshIntervalPreset: "fiveMinutes",
  language: "system",
  launchAtLoginEnabled: false,
  codexExecutablePathOverride: null,
  codexDesktopExecutablePathOverride: null,
  preferredAccountId: null,
  lastResolvedLanguage: null,
};

export const IDLE_OPERATION_STATE: OperationState = {
  status: "idle",
  kind: null,
  message: null,
  error: null,
  startedAt: null,
  finishedAt: null,
  deviceAuthVerificationUri: null,
  deviceAuthUserCode: null,
  lastRestorePoint: null,
};

export const SESSION_MANAGER_PORT = 4318;

declare global {
  interface Window {
    codexQuotaViewer: ViewerApi;
  }
}
