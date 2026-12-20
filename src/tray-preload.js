const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("trayApi", {
  getState: () => ipcRenderer.invoke("tray:get-state"),
  action: (action, value) => ipcRenderer.invoke("tray:action", action, value),
  onState: (handler) => {
    const listener = (_, state) => handler(state);
    ipcRenderer.on("tray:state", listener);
    return () => ipcRenderer.removeListener("tray:state", listener);
  }
});
