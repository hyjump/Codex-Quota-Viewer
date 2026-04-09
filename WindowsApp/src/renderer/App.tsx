import { useEffect, useMemo, useState } from "react";

import type {
  BootstrapPayload,
  ChatGPTLoginMode,
  ViewerSettings,
} from "@shared/contracts";
import { localized, refreshIntervalLabel, resolveLanguage } from "@shared/localization";

const REFRESH_PRESETS = [
  "manual",
  "oneMinute",
  "fiveMinutes",
  "fifteenMinutes",
] as const;

export function App() {
  const [data, setData] = useState<BootstrapPayload | null>(null);
  const [settingsDraft, setSettingsDraft] = useState<ViewerSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [apiForm, setApiForm] = useState({
    displayName: "",
    apiKey: "",
    baseUrl: "",
    model: "",
  });

  useEffect(() => {
    void reload();
  }, []);

  useEffect(() => {
    const handleStateChanged = () => {
      void reload();
    };

    window.addEventListener("viewer:stateChanged", handleStateChanged);
    return () => {
      window.removeEventListener("viewer:stateChanged", handleStateChanged);
    };
  }, []);

  useEffect(() => {
    if (data) {
      setSettingsDraft(data.settings);
    }
  }, [data]);

  useEffect(() => {
    if (data?.operationState.status !== "running") {
      return;
    }

    const interval = window.setInterval(() => {
      void reload();
    }, 1500);

    return () => {
      window.clearInterval(interval);
    };
  }, [data?.operationState.status]);

  const language = useMemo(() => {
    const configured = settingsDraft?.language ?? data?.settings.language ?? "system";
    return resolveLanguage(configured, [navigator.language]);
  }, [data?.settings.language, settingsDraft?.language]);

  async function reload() {
    setLoading(true);
    try {
      const next = await window.codexQuotaViewer.bootstrap();
      setData(next);
      setSettingsDraft(next.settings);
    } finally {
      setLoading(false);
    }
  }

  async function runAction<T>(action: () => Promise<T>, after?: () => Promise<void>) {
    setSubmitting(true);
    try {
      await action();
      if (after) {
        await after();
      } else {
        await reload();
      }
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && !data) {
    return <main className="shell"><section className="panel hero"><h1>Codex Quota Viewer</h1><p>Loading Windows workspace...</p></section></main>;
  }

  if (!data) {
    return null;
  }

  const currentAccount = data.accounts.find((entry) => entry.current) ?? null;
  const operationState = data.operationState;

  return (
    <main className="shell">
      <section className="panel hero">
        <div>
          <p className="eyebrow">{localized(language, "Windows Tray Client", "Windows 托盘客户端")}</p>
          <h1>Codex Quota Viewer</h1>
          <p className="lede">
            {currentAccount
              ? localized(
                  language,
                  `Current account: ${currentAccount.displayName} | ${currentAccount.quota?.summary ?? currentAccount.errorMessage ?? "Quota unavailable"}`,
                  `当前账号：${currentAccount.displayName} | ${currentAccount.quota?.summary ?? currentAccount.errorMessage ?? "额度不可用"}`,
                )
              : localized(language, "No active Codex account detected.", "未检测到当前 Codex 账号。")}
          </p>
        </div>
        <div className="hero-actions">
          <button onClick={() => void runAction(() => window.codexQuotaViewer.refreshAll())} disabled={submitting}>
            {localized(language, "Refresh All", "刷新全部")}
          </button>
          <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.openSessionManager(), reload)} disabled={submitting}>
            {localized(language, "Open Session Manager", "打开 Session Manager")}
          </button>
          <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.openAppDataFolder(), reload)} disabled={submitting}>
            {localized(language, "Open App Data", "打开应用数据目录")}
          </button>
        </div>
      </section>

      <section className="grid">
        <section className="panel">
          <h2>{localized(language, "Settings", "设置")}</h2>
          {settingsDraft ? (
            <div className="form-grid">
              <label>
                <span>{localized(language, "Refresh cadence", "刷新频率")}</span>
                <select
                  value={settingsDraft.refreshIntervalPreset}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      refreshIntervalPreset: event.target.value as ViewerSettings["refreshIntervalPreset"],
                    })
                  }
                >
                  {REFRESH_PRESETS.map((preset) => (
                    <option key={preset} value={preset}>
                      {refreshIntervalLabel(preset, language)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <span>{localized(language, "Language", "语言")}</span>
                <select
                  value={settingsDraft.language}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      language: event.target.value as ViewerSettings["language"],
                    })
                  }
                >
                  <option value="system">{localized(language, "Follow system", "跟随系统")}</option>
                  <option value="en">English</option>
                  <option value="zh">中文</option>
                </select>
              </label>
              <label className="checkbox">
                <input
                  type="checkbox"
                  checked={settingsDraft.launchAtLoginEnabled}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      launchAtLoginEnabled: event.target.checked,
                    })
                  }
                />
                <span>{localized(language, "Launch at login", "开机启动")}</span>
              </label>
              <label>
                <span>{localized(language, "Codex CLI override", "Codex CLI 覆盖路径")}</span>
                <input
                  value={settingsDraft.codexExecutablePathOverride ?? ""}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      codexExecutablePathOverride: event.target.value || null,
                    })
                  }
                  placeholder="C:\\Path\\To\\codex.exe"
                />
              </label>
              <label>
                <span>{localized(language, "Codex Desktop override", "Codex Desktop 覆盖路径")}</span>
                <input
                  value={settingsDraft.codexDesktopExecutablePathOverride ?? ""}
                  onChange={(event) =>
                    setSettingsDraft({
                      ...settingsDraft,
                      codexDesktopExecutablePathOverride: event.target.value || null,
                    })
                  }
                  placeholder="C:\\Path\\To\\Codex.exe"
                />
              </label>
              <div className="stack-actions">
                <button onClick={() => settingsDraft && void runAction(() => window.codexQuotaViewer.updateSettings(settingsDraft))} disabled={submitting}>
                  {localized(language, "Save Settings", "保存设置")}
                </button>
                <p className="meta">
                  {localized(
                    language,
                    `Detected runtime: ${data.runtimePaths.codexHomeDir}`,
                    `检测到的运行时目录：${data.runtimePaths.codexHomeDir}`,
                  )}
                </p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="panel">
          <h2>{localized(language, "Maintenance", "维护")}</h2>
          <div className="stack-actions">
            <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.repairNow())} disabled={submitting}>
              {localized(language, "Repair local threads", "修复本地线程")}
            </button>
            <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.rollbackLastChange())} disabled={submitting}>
              {localized(language, "Rollback latest change", "回滚最近变更")}
            </button>
          </div>
          <p className="meta">
            {localized(
              language,
              `Session Manager: ${data.sessionManagerStatus.running ? "running" : "stopped"} | ${data.sessionManagerStatus.baseUrl}`,
              `Session Manager：${data.sessionManagerStatus.running ? "运行中" : "未运行"} | ${data.sessionManagerStatus.baseUrl}`,
            )}
          </p>
          {data?.latestRestorePoint ? (
            <p className="meta">
              {localized(
                language,
                `Latest restore point: ${data.latestRestorePoint.id}`,
                `最近的恢复点：${data.latestRestorePoint.id}`,
              )}
            </p>
          ) : null}
        </section>

        <section className="panel">
          <h2>{localized(language, "Add ChatGPT Account", "添加 ChatGPT 账号")}</h2>
          <div className="stack-actions">
            <button onClick={() => void runAction(() => window.codexQuotaViewer.beginChatGPTLogin("browser" satisfies ChatGPTLoginMode), reload)} disabled={submitting}>
              {localized(language, "Browser Login", "浏览器登录")}
            </button>
            <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.beginChatGPTLogin("deviceAuth" satisfies ChatGPTLoginMode), reload)} disabled={submitting}>
              {localized(language, "Device Code Login", "设备码登录")}
            </button>
          </div>
        </section>

        <section className="panel">
          <h2>{localized(language, "Add API Account", "添加 API 账号")}</h2>
          <div className="form-grid">
            <label>
              <span>{localized(language, "Display name", "显示名称")}</span>
              <input value={apiForm.displayName} onChange={(event) => setApiForm({ ...apiForm, displayName: event.target.value })} />
            </label>
            <label>
              <span>API Key</span>
              <input value={apiForm.apiKey} onChange={(event) => setApiForm({ ...apiForm, apiKey: event.target.value })} />
            </label>
            <label>
              <span>Base URL</span>
              <input value={apiForm.baseUrl} onChange={(event) => setApiForm({ ...apiForm, baseUrl: event.target.value })} placeholder="https://example.com/v1" />
            </label>
            <label>
              <span>{localized(language, "Preferred model", "首选模型")}</span>
              <input value={apiForm.model} onChange={(event) => setApiForm({ ...apiForm, model: event.target.value })} placeholder="gpt-5.4" />
            </label>
            <button
              onClick={() =>
                void runAction(
                  () =>
                    window.codexQuotaViewer.createApiAccount({
                      displayName: apiForm.displayName || null,
                      apiKey: apiForm.apiKey,
                      baseUrl: apiForm.baseUrl,
                      model: apiForm.model || null,
                    }),
                  async () => {
                    setApiForm({
                      displayName: "",
                      apiKey: "",
                      baseUrl: "",
                      model: "",
                    });
                    await reload();
                  },
                )
              }
              disabled={submitting}
            >
              {localized(language, "Create API Account", "创建 API 账号")}
            </button>
          </div>
        </section>
      </section>

      <section className="panel">
        <h2>{localized(language, "Accounts", "账号")}</h2>
        <div className="account-list">
          {data.accounts.map((account) => (
            <article key={account.id} className={`account-card ${account.current ? "current" : ""}`}>
              <div className="account-head">
                <div>
                  <h3>{account.displayName}</h3>
                  <p className="meta">
                    {account.authMode} | {account.providerDisplayName ?? account.providerId ?? "default"} | {account.baseUrlHost ?? "native"}
                  </p>
                </div>
                {account.current ? <span className="pill">{localized(language, "Current", "当前")}</span> : null}
              </div>
              <p className="quota-line">{account.quota?.summary ?? account.errorMessage ?? localized(language, "Quota unavailable", "额度不可用")}</p>
              <div className="card-actions">
                {!account.current && account.id !== "current-runtime" ? (
                  <button className="secondary" onClick={() => void runAction(() => window.codexQuotaViewer.switchAccount(account.id))} disabled={submitting}>
                    {localized(language, "Switch", "切换")}
                  </button>
                ) : null}
                {account.id !== "current-runtime" ? (
                  <button
                    className="secondary"
                    onClick={() => {
                      const nextName = window.prompt(localized(language, "Rename account", "重命名账号"), account.displayName);
                      if (nextName?.trim()) {
                        void runAction(() => window.codexQuotaViewer.renameAccount(account.id, nextName.trim()));
                      }
                    }}
                    disabled={submitting}
                  >
                    {localized(language, "Rename", "重命名")}
                  </button>
                ) : null}
                {account.id !== "current-runtime" ? (
                  <button className="secondary danger" onClick={() => void runAction(() => window.codexQuotaViewer.forgetAccount(account.id))} disabled={submitting}>
                    {localized(language, "Forget", "移除")}
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      </section>

      {operationState.status !== "idle" ? (
        <section className={`panel operation ${operationState.status}`}>
          <h2>{localized(language, "Operation Status", "操作状态")}</h2>
          <p>{operationState.message ?? operationState.error ?? localized(language, "Working...", "处理中...")}</p>
          {operationState.deviceAuthUserCode ? (
            <p className="device-code">
              {localized(language, "Device code", "设备码")}:
              <strong>{operationState.deviceAuthUserCode}</strong>
            </p>
          ) : null}
          {operationState.deviceAuthVerificationUri ? (
            <p className="meta">{operationState.deviceAuthVerificationUri}</p>
          ) : null}
        </section>
      ) : null}
    </main>
  );
}
