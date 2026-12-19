const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("monitorApi", {
  getState: () => ipcRenderer.invoke("monitor:get-state"),
  refresh: () => ipcRenderer.invoke("monitor:refresh"),
  listBranches: (reference) => ipcRenderer.invoke("monitor:list-branches", reference),
  listRepositories: (connectionId) => ipcRenderer.invoke("monitor:list-repositories", connectionId),
  getCommitGraph: (payload) => ipcRenderer.invoke("monitor:get-commit-graph", payload),
  saveConnection: (payload) => ipcRenderer.invoke("config:save-connection", payload),
  removeConnection: (id) => ipcRenderer.invoke("config:remove-connection", id),
  setShowFullPath: (enabled) => ipcRenderer.invoke("config:set-show-full-path", enabled),
  setJobDisplay: (mode) => ipcRenderer.invoke("config:set-job-display", mode),
  setPollInterval: (intervalSec) => ipcRenderer.invoke("config:set-poll-interval", intervalSec),
  setLaunchOnStartup: (enabled) => ipcRenderer.invoke("config:set-launch-on-startup", enabled),
  setUpdatePath: (updatePath) => ipcRenderer.invoke("config:set-update-path", updatePath),
  setUpdateSource: (source) => ipcRenderer.invoke("config:set-update-source", source),
  addProject: (payload) => ipcRenderer.invoke("config:add-project", payload),
  setProjectBranches: (payload) => ipcRenderer.invoke("config:set-project-branches", payload),
  setBranchPaused: (payload) => ipcRenderer.invoke("config:set-branch-paused", payload),
  removeProject: (reference) => ipcRenderer.invoke("config:remove-project", reference),
  checkUpdate: () => ipcRenderer.invoke("updater:check"),
  installUpdate: () => ipcRenderer.invoke("updater:install"),
  onStatusUpdate: (handler) => {
    const listener = (_, payload) => handler(payload);
    ipcRenderer.on("monitor:status-update", listener);
    return () => ipcRenderer.removeListener("monitor:status-update", listener);
  }
});
