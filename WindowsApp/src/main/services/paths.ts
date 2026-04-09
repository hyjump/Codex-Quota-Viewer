import os from "node:os";
import path from "node:path";
import { mkdir } from "node:fs/promises";

export interface ViewerPaths {
  homeDir: string;
  appDataDir: string;
  settingsFile: string;
  accountsDir: string;
  accountsIndexFile: string;
  quotaCacheFile: string;
  sessionManagerUiConfigFile: string;
  backupsDir: string;
  codexHomeDir: string;
  currentAuthFile: string;
  currentConfigFile: string;
  sessionsDir: string;
  archivedSessionsDir: string;
  stateDbFile: string;
  stateDbWalFile: string;
  stateDbShmFile: string;
  sessionIndexFile: string;
  sessionManagerHomeDir: string;
  sessionManagerDbFile: string;
  sessionManagerDbWalFile: string;
  sessionManagerDbShmFile: string;
}

export interface ViewerPathOverrides {
  homeDir?: string;
  localAppDataDir?: string;
  codexHomeDir?: string;
}

export function resolveViewerPaths(
  env: NodeJS.ProcessEnv = process.env,
  overrides: ViewerPathOverrides = {},
): ViewerPaths {
  const homeDir =
    overrides.homeDir ??
    env.USERPROFILE ??
    env.HOME ??
    os.homedir();
  const localAppDataBase =
    overrides.localAppDataDir ??
    env.LOCALAPPDATA ??
    path.join(homeDir, "AppData", "Local");
  const appDataDir = path.join(localAppDataBase, "CodexQuotaViewer");
  const codexHomeDir =
    overrides.codexHomeDir ?? path.join(homeDir, ".codex");
  const sessionManagerHomeDir = path.join(homeDir, ".codex-session-manager");
  const accountsDir = path.join(appDataDir, "Accounts");

  return {
    homeDir,
    appDataDir,
    settingsFile: path.join(appDataDir, "settings.json"),
    accountsDir,
    accountsIndexFile: path.join(accountsDir, "accounts.json"),
    quotaCacheFile: path.join(appDataDir, "quota-cache.json"),
    sessionManagerUiConfigFile: path.join(
      appDataDir,
      "session-manager-ui.json",
    ),
    backupsDir: path.join(appDataDir, "SwitchBackups"),
    codexHomeDir,
    currentAuthFile: path.join(codexHomeDir, "auth.json"),
    currentConfigFile: path.join(codexHomeDir, "config.toml"),
    sessionsDir: path.join(codexHomeDir, "sessions"),
    archivedSessionsDir: path.join(codexHomeDir, "archived_sessions"),
    stateDbFile: path.join(codexHomeDir, "state_5.sqlite"),
    stateDbWalFile: path.join(codexHomeDir, "state_5.sqlite-wal"),
    stateDbShmFile: path.join(codexHomeDir, "state_5.sqlite-shm"),
    sessionIndexFile: path.join(codexHomeDir, "session_index.jsonl"),
    sessionManagerHomeDir,
    sessionManagerDbFile: path.join(sessionManagerHomeDir, "index.db"),
    sessionManagerDbWalFile: path.join(sessionManagerHomeDir, "index.db-wal"),
    sessionManagerDbShmFile: path.join(sessionManagerHomeDir, "index.db-shm"),
  };
}

export async function ensureViewerDirectories(paths: ViewerPaths) {
  await mkdir(paths.appDataDir, { recursive: true });
  await mkdir(paths.accountsDir, { recursive: true });
}
