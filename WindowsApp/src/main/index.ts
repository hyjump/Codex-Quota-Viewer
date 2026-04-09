import path from "node:path";

import {
  BrowserWindow,
  Menu,
  Tray,
  app,
  dialog,
  ipcMain,
  nativeImage,
  shell,
} from "electron";

import type { BootstrapPayload } from "@shared/contracts";
import { localized } from "@shared/localization";

import { AppService } from "./services/app-service";
import { resolveViewerPaths } from "./services/paths";

const viewerPaths = resolveViewerPaths();
app.setPath("userData", viewerPaths.appDataDir);

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

const service = new AppService({
  paths: viewerPaths,
  bundleRootDir: resolveSessionManagerBundleRoot(),
  currentExecutablePath: app.getPath("exe"),
  preferredLanguagesProvider: () => {
    const preferred = app.getPreferredSystemLanguages?.();
    return preferred && preferred.length > 0 ? preferred : [app.getLocale()];
  },
});

service.onDidChange(() => {
  void refreshShellState();
});

void app.whenReady().then(async () => {
  const payload = await service.bootstrap();
  createTray(payload);
  registerIpcHandlers();
});

app.on("before-quit", () => {
  isQuitting = true;
  service.stop();
});

function registerIpcHandlers() {
  ipcMain.handle("viewer:bootstrap", () => service.bootstrap());
  ipcMain.handle("viewer:getSettings", () => service.getSettings());
  ipcMain.handle("viewer:updateSettings", (_event, patch) =>
    service.updateSettings(patch),
  );
  ipcMain.handle("viewer:refreshAll", () => service.refreshAll());
  ipcMain.handle("viewer:listAccounts", () => service.listAccounts());
  ipcMain.handle("viewer:beginChatGPTLogin", (_event, mode) =>
    service.beginChatGPTLogin(mode),
  );
  ipcMain.handle("viewer:createApiAccount", (_event, input) =>
    service.createApiAccount(input),
  );
  ipcMain.handle("viewer:renameAccount", (_event, id, name) =>
    service.renameAccount(id, name),
  );
  ipcMain.handle("viewer:forgetAccount", (_event, id) =>
    service.forgetAccount(id),
  );
  ipcMain.handle("viewer:switchAccount", (_event, id) =>
    service.switchAccount(id),
  );
  ipcMain.handle("viewer:openSessionManager", async () => {
    const status = await service.ensureSessionManagerRunning();
    await shell.openExternal(status.baseUrl);
    return status;
  });
  ipcMain.handle("viewer:repairNow", () => service.repairNow());
  ipcMain.handle("viewer:rollbackLastChange", () =>
    service.rollbackLastChange(),
  );
  ipcMain.handle("viewer:openAppDataFolder", async () => {
    await shell.openPath(service.getAppDataDir());
  });
  ipcMain.handle("viewer:getOperationState", () => service.getOperationState());
}

async function refreshShellState() {
  const payload = await service.bootstrap();
  rebuildTray(payload);
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("viewer:stateChanged");
  }
}

function createTray(payload: BootstrapPayload) {
  tray = new Tray(createTrayIcon());
  tray.setToolTip(buildTrayToolTip(payload));
  tray.on("double-click", () => {
    showSettingsWindow();
  });
  rebuildTray(payload);
}

function rebuildTray(payload: BootstrapPayload) {
  if (!tray) {
    return;
  }

  const language = payload.settings.lastResolvedLanguage ?? "en";
  const currentAccount =
    payload.accounts.find((entry) => entry.current) ?? null;
  tray.setToolTip(buildTrayToolTip(payload));

  const menu = Menu.buildFromTemplate([
    {
      label: currentAccount
        ? localized(
            language,
            `Current: ${currentAccount.displayName}`,
            `当前: ${currentAccount.displayName}`,
          )
        : localized(language, "Current: Not signed in", "当前: 未登录"),
      enabled: false,
    },
    {
      label: currentAccount
        ? quotaLabel(currentAccount)
        : localized(language, "Quota unavailable", "额度不可用"),
      enabled: false,
    },
    { type: "separator" },
    {
      label: localized(language, "Saved Accounts", "已保存账号"),
      submenu: payload.accounts
        .filter((entry) => entry.id !== "current-runtime")
        .map((entry) => ({
          label: entry.current
            ? localized(
                language,
                `${entry.displayName} (Current)`,
                `${entry.displayName}（当前）`,
              )
            : `${entry.displayName} | ${quotaLabel(entry)}`,
          type: "normal",
          enabled: !entry.current,
          click: () => {
            void runTrayAction(() => service.switchAccount(entry.id));
          },
        })),
    },
    { type: "separator" },
    {
      label: localized(language, "Refresh All", "刷新全部"),
      click: () => {
        void runTrayAction(() => service.refreshAll());
      },
    },
    {
      label: localized(language, "Open Session Manager", "打开 Session Manager"),
      click: () => {
        void runTrayAction(async () => {
          const status = await service.ensureSessionManagerRunning();
          await shell.openExternal(status.baseUrl);
          return service.bootstrap();
        });
      },
    },
    {
      label: localized(language, "Repair Now", "立即修复"),
      click: () => {
        void runTrayAction(() => service.repairNow());
      },
    },
    {
      label: localized(language, "Rollback Last Change", "回滚上一次变更"),
      click: () => {
        void runTrayAction(() => service.rollbackLastChange());
      },
    },
    { type: "separator" },
    {
      label: localized(language, "Settings", "设置"),
      click: () => {
        showSettingsWindow();
      },
    },
    {
      label: localized(language, "Quit", "退出"),
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(menu);
}

async function runTrayAction(action: () => Promise<BootstrapPayload>) {
  try {
    await action();
    await refreshShellState();
  } catch (error) {
    dialog.showErrorBox(
      "Codex Quota Viewer",
      error instanceof Error ? error.message : String(error),
    );
  }
}

function showSettingsWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return;
  }

  mainWindow = new BrowserWindow({
    width: 1160,
    height: 820,
    minWidth: 960,
    minHeight: 700,
    show: true,
    autoHideMenuBar: true,
    backgroundColor: "#efe3cb",
    webPreferences: {
      preload: path.join(__dirname, "..", "preload", "index.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
  mainWindow.on("closed", () => {
    mainWindow = null;
  });

  void mainWindow.loadFile(resolveRendererIndexPath());
}

function resolveRendererIndexPath() {
  if (app.isPackaged) {
    return path.join(app.getAppPath(), "dist", "renderer", "index.html");
  }

  return path.resolve(__dirname, "..", "..", "..", "dist", "renderer", "index.html");
}

function resolveSessionManagerBundleRoot() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "SessionManager");
  }

  return path.resolve(__dirname, "..", "..", "..", "bundle", "SessionManager");
}

function buildTrayToolTip(payload: BootstrapPayload) {
  const currentAccount =
    payload.accounts.find((entry) => entry.current) ?? null;
  if (!currentAccount) {
    return "Codex Quota Viewer | Not signed in";
  }

  return `Codex Quota Viewer | ${currentAccount.displayName} | ${quotaLabel(currentAccount)}`;
}

function quotaLabel(account: BootstrapPayload["accounts"][number]) {
  return account.quota?.summary ?? account.errorMessage ?? "Quota unavailable";
}

function createTrayIcon() {
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16">
      <rect x="1" y="1" width="14" height="14" rx="4" fill="#14342b"/>
      <path d="M5 4.5h6v1.5H6.7v1.5h3.8V9H6.7v1.5H11V12H5z" fill="#f3e7cb"/>
    </svg>
  `.trim();
  return nativeImage
    .createFromDataURL(`data:image/svg+xml;utf8,${encodeURIComponent(svg)}`)
    .resize({ width: 16, height: 16 });
}
