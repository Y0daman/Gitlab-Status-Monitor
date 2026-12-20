const path = require("node:path");

function panelBounds(anchor, workArea) {
  const margin = 8;
  const width = Math.min(560, workArea.width - margin * 2);
  const height = Math.min(640, workArea.height - margin * 2);
  const clamp = (value, min, max) => Math.max(min, Math.min(value, max));
  const below = anchor.y + anchor.height + 4;
  const y = below + height <= workArea.y + workArea.height - margin ? below : anchor.y - height - 4;
  return {
    x: Math.round(clamp(anchor.x + anchor.width / 2 - width / 2, workArea.x + margin, workArea.x + workArea.width - width - margin)),
    y: Math.round(clamp(y, workArea.y + margin, workArea.y + workArea.height - height - margin)),
    width, height
  };
}

function trayPanelState(state) {
  return {
    aggregate: state.aggregate,
    appVersion: state.appVersion,
    ui: { expandedTray: state.config.ui.expandedTray, showFullPath: state.config.ui.showFullPath, jobDisplay: state.config.ui.jobDisplay },
    entries: state.entries,
    update: { available: Boolean(state.updateOffer?.available), latestVersion: state.updateOffer?.latestVersion || "" }
  };
}

function createTrayPanel({ BrowserWindow, screen, getTrayBounds, getState }) {
  let window;
  let loading;
  let opening = false;
  function hide() {
    opening = false;
    if (window && !window.isDestroyed()) window.hide();
  }
  function create() {
    window = new BrowserWindow({
      width: 560, height: 640, show: false, frame: false, type: "panel",
      resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, backgroundColor: "#f4f7fb",
      webPreferences: {
        preload: path.join(__dirname, "..", "tray-preload.js"),
        contextIsolation: true, nodeIntegration: false, sandbox: true
      }
    });
    window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", (event) => event.preventDefault());
    window.webContents.on("before-input-event", (event, input) => {
      if (input.type === "keyDown" && input.key === "Escape") { event.preventDefault(); hide(); }
    });
    window.on("blur", () => {
      // A click on the tray blurs the panel before the tray click arrives.
      // Leave that case to toggle(), otherwise a second click would reopen it.
      const cursor = screen.getCursorScreenPoint();
      const anchor = getTrayBounds();
      if (cursor.x >= anchor.x && cursor.x < anchor.x + anchor.width && cursor.y >= anchor.y && cursor.y < anchor.y + anchor.height) return;
      hide();
    });
    window.on("close", (event) => { event.preventDefault(); hide(); });
    loading = window.loadFile(path.join(__dirname, "..", "renderer", "tray.html"));
  }
  function publish() {
    if (window && !window.isDestroyed() && !window.webContents.isLoading()) {
      window.webContents.send("tray:state", getState());
    }
  }
  return {
    get window() { return window; },
    hide, publish,
    async toggle() {
      if (opening || (window && !window.isDestroyed() && window.isVisible())) { hide(); return; }
      if (!window || window.isDestroyed()) create();
      opening = true;
      await loading;
      if (!opening || window.isDestroyed()) return;
      const anchor = getTrayBounds();
      window.setBounds(panelBounds(anchor, screen.getDisplayMatching(anchor).workArea));
      publish();
      window.show();
      window.focus();
      opening = false;
    },
    destroy() {
      opening = false;
      if (window && !window.isDestroyed()) window.destroy();
    }
  };
}

module.exports = { createTrayPanel, panelBounds, trayPanelState };
