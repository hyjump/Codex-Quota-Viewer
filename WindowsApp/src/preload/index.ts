import { contextBridge, ipcRenderer } from "electron";

import type { ViewerApi } from "@shared/contracts";

ipcRenderer.on("viewer:stateChanged", () => {
  window.dispatchEvent(new Event("viewer:stateChanged"));
});

const api: ViewerApi = {
  bootstrap: () => ipcRenderer.invoke("viewer:bootstrap"),
  getSettings: () => ipcRenderer.invoke("viewer:getSettings"),
  updateSettings: (patch) => ipcRenderer.invoke("viewer:updateSettings", patch),
  refreshAll: () => ipcRenderer.invoke("viewer:refreshAll"),
  listAccounts: () => ipcRenderer.invoke("viewer:listAccounts"),
  beginChatGPTLogin: (mode) =>
    ipcRenderer.invoke("viewer:beginChatGPTLogin", mode),
  createApiAccount: (input) =>
    ipcRenderer.invoke("viewer:createApiAccount", input),
  renameAccount: (id, name) =>
    ipcRenderer.invoke("viewer:renameAccount", id, name),
  forgetAccount: (id) => ipcRenderer.invoke("viewer:forgetAccount", id),
  switchAccount: (id) => ipcRenderer.invoke("viewer:switchAccount", id),
  openSessionManager: () => ipcRenderer.invoke("viewer:openSessionManager"),
  repairNow: () => ipcRenderer.invoke("viewer:repairNow"),
  rollbackLastChange: () => ipcRenderer.invoke("viewer:rollbackLastChange"),
  openAppDataFolder: () => ipcRenderer.invoke("viewer:openAppDataFolder"),
  getOperationState: () => ipcRenderer.invoke("viewer:getOperationState"),
};

contextBridge.exposeInMainWorld("codexQuotaViewer", api);
