import type {
  AccountSource,
  AuthMode,
  ProfileHealthStatus,
} from "@shared/contracts";

export interface RuntimeMaterial {
  authData: Buffer;
  configData: Buffer | null;
}

export interface RuntimeConfigSummary {
  providerId: string | null;
  threadProviderId: string | null;
  providerName: string | null;
  baseUrl: string | null;
  model: string | null;
  usesOpenAICompatibilityProvider: boolean;
}

export interface AuthEnvelope {
  auth_mode?: string;
  OPENAI_API_KEY?: string;
  last_refresh?: string;
  tokens?: {
    access_token?: string;
    id_token?: string;
    account_id?: string;
  };
}

export interface CodexAccount {
  type: string;
  email: string | null;
  planType: string | null;
}

export interface RateLimitWindow {
  usedPercent: number;
  windowDurationMins: number | null;
  resetsAt: number | null;
}

export interface RateLimitSnapshot {
  limitId: string | null;
  limitName: string | null;
  primary: RateLimitWindow | null;
  secondary: RateLimitWindow | null;
  planType: string | null;
}

export interface CodexSnapshot {
  account: CodexAccount;
  rateLimits: RateLimitSnapshot;
  fetchedAt: Date;
}

export interface VaultAccountMetadata {
  id: string;
  displayName: string;
  authMode: AuthMode;
  providerId: string | null;
  baseUrl: string | null;
  model: string | null;
  createdAt: string;
  lastUsedAt: string | null;
  source: AccountSource;
  runtimeKey: string;
}

export interface VaultAccountRecord {
  metadata: VaultAccountMetadata;
  runtimeMaterial: RuntimeMaterial;
  directoryPath: string;
  metadataPath: string;
  authPath: string;
  configPath: string;
}

export interface VaultQuotaSnapshotRecord {
  accountId: string;
  snapshot: CodexSnapshot | null;
  healthStatus: ProfileHealthStatus;
  errorSummary: string | null;
  fetchedAt: string;
  authMode: AuthMode;
  isCurrent: boolean;
}

export interface RestorePointFileRecord {
  originalPath: string;
  backupRelativePath: string | null;
  exists: boolean;
  sha256: string | null;
  fileSize: number | null;
  modifiedAt: string | null;
}

export interface RestorePointManifest {
  id: string;
  createdAt: string;
  reason: string;
  summary: string;
  codexWasRunning: boolean;
  files: RestorePointFileRecord[];
}

export interface LaunchConfiguration {
  executablePath: string;
  argumentPrefix: string[];
}

export interface DesktopResolution {
  executablePath: string | null;
  source: "override" | "derived" | "discovered" | "missing";
}

export interface OperationDeviceAuthDetails {
  verificationUri: string | null;
  userCode: string | null;
}
