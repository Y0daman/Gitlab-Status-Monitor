const path = require("node:path");
const { watch } = require("node:fs");
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, Notification, screen } = require("electron");
const { loadConfig, saveConfig, resolveConnectionTokenInfo, sanitizeConfigForRenderer } = require("./lib/config");
const { saveConnection, removeConnection, changeProject } = require("./lib/config-actions");
const { repositoryContext, connectionContext } = require("./lib/providers");
const { collectStatuses } = require("./lib/monitor");
const { monitorEntryKey, trayLabel, safeHttpUrl } = require("./lib/presentation");
const { createTrayPanel, trayPanelState } = require("./lib/tray-panel");
const { createFallbackIcon, resolveRepositoryIcon } = require("./lib/repository-icons");
const { UpdateManager } = require("./lib/updater");
const { aggregateLight, mapPipelineStatusToLight, lightEmoji, parseBranchesInput } = require("./lib/status");

let tray;
let mainWindow;
let trayPanel;
let nativeTrayMenu;
let appConfig;
let updater;
let statusEntries = [];
let updateOffer = {
  available: false,
  currentVersion: "",
  latestVersion: "",
  filePath: "",
  fileName: "",
  checkedPath: "",
  error: ""
};
let pollingTimer;
let isQuitting = false;
let trayReady = false;
let updatePathWatcher;
let updatePathWatchTimer;
let lastNotifiedUpdateKey = "";
let refreshGeneration = 0;
const repositoryIconCache = new Map();
let fallbackRepositoryIcons;
let refreshTask;
let refreshConfig;

function setDockVisible(visible) {
  if (process.platform !== "darwin" || !app.dock) {
    return;
  }

  if (visible) {
    app.dock.show();
    return;
  }

  app.dock.hide();
}

function supportsAutoLaunch() {
  return process.platform === "darwin" || process.platform === "win32";
}

function isAutoLaunchAvailable() {
  return supportsAutoLaunch() && app.isPackaged;
}

function applyAutoLaunchSetting() {
  if (!isAutoLaunchAvailable()) {
    return false;
  }

  const openAtLogin = Boolean(appConfig && appConfig.ui && appConfig.ui.launchOnStartup);
  const current = app.getLoginItemSettings();
  if (current.openAtLogin === openAtLogin) {
    return true;
  }

  app.setLoginItemSettings({
    openAtLogin,
    openAsHidden: true
  });
  return true;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 760,
    minWidth: 720,
    minHeight: 680,
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, "renderer", "index.html"));

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  mainWindow.webContents.on("will-navigate", (event, url) => {
    const currentUrl = mainWindow.webContents.getURL();
    if (url === currentUrl) {
      return;
    }

    event.preventDefault();
    shell.openExternal(url);
  });

  mainWindow.on("close", (event) => {
    if (isQuitting) {
      return;
    }

    if (!trayReady) {
      return;
    }

    event.preventDefault();
    mainWindow.hide();
    setDockVisible(false);
  });
}

function createCircleIcon(light) {
  const color = light === "green"
    ? "#2fa84f"
    : light === "yellow"
      ? "#e7af00"
      : light === "red"
        ? "#db4638"
        : "#9096a2";

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32"><circle cx="16" cy="16" r="10" fill="${color}"/></svg>`;
  const image = nativeImage.createFromDataURL(`data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`);
  return image.resize({ width: 18, height: 18 });
}

function openDashboard() {
  trayPanel?.hide();
  if (!mainWindow) {
    return;
  }
  setDockVisible(true);
  mainWindow.show();
  mainWindow.focus();
}

function currentAppVersion() {
  return app.isPackaged ? app.getVersion() : require("../package.json").version;
}

function notifyUpdateAvailable(offer) {
  if (!Notification.isSupported() || !offer || !offer.available) {
    return;
  }

  const notification = new Notification({
    title: "GitLab Status Monitor Update",
    body: `Version ${offer.latestVersion} is available ${offer.source === "github" ? "on GitHub" : `in ${offer.checkedPath}`}`
  });
  notification.show();
}

async function refreshUpdateOffer(notifyOnNew = false, force = false) {
  const previous = updateOffer;
  updateOffer = await updater.check(force);

  const currentKey = updateOffer.available ? `${updateOffer.source}|${updateOffer.latestVersion}|${updateOffer.fileName}` : "";
  const previousKey = previous && previous.available ? `${previous.source}|${previous.latestVersion}|${previous.fileName}` : "";

  if (!updateOffer.available) {
    lastNotifiedUpdateKey = "";
    return updateOffer;
  }

  if (!notifyOnNew) {
    return updateOffer;
  }

  if (currentKey !== previousKey && currentKey !== lastNotifiedUpdateKey) {
    notifyUpdateAvailable(updateOffer);
    lastNotifiedUpdateKey = currentKey;
  }

  return updateOffer;
}

function currentState() {
  return {
    config: sanitizeConfigForRenderer(appConfig),
    entries: statusEntries,
    aggregate: aggregateLight(statusEntries),
    generatedAt: new Date().toISOString(),
    autoLaunchSupported: isAutoLaunchAvailable(),
    appVersion: currentAppVersion(),
    isPackaged: app.isPackaged,
    macInstallation: process.platform === "darwin" ? {
      runningPath: app.isPackaged ? path.dirname(path.dirname(path.dirname(app.getPath("exe")))) : "",
      targetPath: "/Applications/GitLab Status Monitor.app"
    } : null,
    updateOffer
  };
}

function sendStatusUpdate() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send("monitor:status-update", currentState());
  }
  trayPanel?.publish();
}

function stopUpdatePathWatcher() {
  if (updatePathWatchTimer) {
    clearTimeout(updatePathWatchTimer);
    updatePathWatchTimer = undefined;
  }

  if (updatePathWatcher) {
    updatePathWatcher.close();
    updatePathWatcher = undefined;
  }
}

function scheduleUpdatePathRescan() {
  if (updatePathWatchTimer) {
    clearTimeout(updatePathWatchTimer);
  }

  updatePathWatchTimer = setTimeout(async () => {
    updatePathWatchTimer = undefined;
    await refreshUpdateOffer(true);
    if (trayReady) {
      rebuildTrayMenu();
    }
    sendStatusUpdate();
  }, 450);
}

function startUpdatePathWatcher() {
  stopUpdatePathWatcher();

  const checkedPath = String((appConfig && appConfig.ui && appConfig.ui.updatePath) || "").trim();
  if (appConfig.ui.updateSource !== "local" || !checkedPath) {
    return;
  }

  const tryWatch = (targetPath) => {
    const watcher = watch(targetPath, () => {
      scheduleUpdatePathRescan();
    });
    watcher.on("error", () => {
      scheduleUpdatePathRescan();
    });
    return watcher;
  };

  try {
    updatePathWatcher = tryWatch(checkedPath);
    return;
  } catch {
    try {
      updatePathWatcher = tryWatch(path.dirname(checkedPath));
    } catch {
      updatePathWatcher = undefined;
    }
  }
}

function rebuildTrayMenu() {
  const aggregate = aggregateLight(statusEntries);
  const aggregateEmoji = lightEmoji(aggregate);
  const menuItems = [
    {
      label: `${aggregateEmoji} Overall: ${aggregate.toUpperCase()}`,
      enabled: false
    }
  ];

  if (updateOffer && updateOffer.available) {
    menuItems.push({
      label: `Update available: ${updateOffer.latestVersion}`,
      click: openDashboard
    });
  }

  menuItems.push(
    {
      label: "Open Dashboard",
      click: () => openDashboard()
    },
    {
      label: "Refresh Now",
      click: () => refreshStatuses()
    },
    {
      type: "checkbox",
      label: "Expand per project/branch",
      checked: Boolean(appConfig.ui.expandedTray),
      click: async (item) => {
        await persistConfig({ ...appConfig, ui: { ...appConfig.ui, expandedTray: item.checked } }, false);
      }
    },
    {
      type: "checkbox",
      label: "Show full repository path",
      checked: appConfig.ui.showFullPath,
      click: async (item) => {
        await persistConfig({ ...appConfig, ui: { ...appConfig.ui, showFullPath: item.checked } }, false);
      }
    }
  );

  if (appConfig.ui.expandedTray && statusEntries.length > 0) {
    menuItems.push({ type: "separator" });
    statusEntries
      .slice()
      .sort((a, b) => `${a.connectionName}:${a.projectId}:${a.branch}`.localeCompare(`${b.connectionName}:${b.projectId}:${b.branch}`))
      .forEach((entry) => {
        const light = mapPipelineStatusToLight(entry.pipelineStatus);
        const pipelineUrl = String(entry.pipelineWebUrl || "").trim();
        menuItems.push({
          icon: entry.iconDataUrl ? nativeImage.createFromDataURL(entry.iconDataUrl).resize({ width: 18, height: 18 }) : fallbackRepositoryIcons[entry.provider],
          label: `${trayLabel(entry, appConfig.ui.showFullPath, lightEmoji(light))} — ${entry.connectionName}`,
          enabled: Boolean(pipelineUrl),
          click: () => {
            if (!pipelineUrl) {
              return;
            }
            shell.openExternal(pipelineUrl);
          }
        });
      });
  }

  menuItems.push({ type: "separator" });
  menuItems.push({
    label: "Quit",
    click: () => {
      app.quit();
    }
  });

  tray.setImage(createCircleIcon(aggregate));
  if (process.platform === "darwin") {
    tray.setTitle(` ${aggregateEmoji}`);
  } else {
    tray.setTitle("");
  }
  const updateHint = updateOffer && updateOffer.available ? ` | Update ${updateOffer.latestVersion}` : "";
  tray.setToolTip(`GitLab Status Monitor - ${aggregate.toUpperCase()}${updateHint}`);
  nativeTrayMenu = Menu.buildFromTemplate(menuItems);
  // macOS left-click opens our HTML panel; right-click retains the system menu.
  if (process.platform !== "darwin") tray.setContextMenu(nativeTrayMenu);
}

function refreshStatuses() {
  if (refreshTask && refreshConfig === appConfig) return refreshTask;
  refreshConfig = appConfig;
  const task = collectAndPublishStatuses();
  refreshTask = task;
  task.finally(() => {
    if (refreshTask === task) refreshTask = undefined;
  }).catch((error) => console.error("Status refresh failed:", error.message));
  return task;
}

async function collectAndPublishStatuses() {
  const generation = ++refreshGeneration;
  const config = appConfig;
  const entries = await collectStatuses(config);
  if (generation !== refreshGeneration || config !== appConfig) return;
  await Promise.all(entries.map(async (entry) => {
    const connection = config.connections.find((item) => item.id === entry.connectionId);
    const key = JSON.stringify([connection.id, connection.apiBaseUrl, entry.projectId, entry.avatarUrl, entry.defaultBranch]);
    if (!repositoryIconCache.has(key) || Date.now() - repositoryIconCache.get(key).at > 15 * 60 * 1000) {
      if (repositoryIconCache.size >= 256) repositoryIconCache.delete(repositoryIconCache.keys().next().value);
      const { provider } = connectionContext(config, connection.id);
      repositoryIconCache.set(key, { at: Date.now(), promise: resolveRepositoryIcon({
        connection, provider, projectId: entry.projectId, avatarUrl: entry.avatarUrl, defaultBranch: entry.defaultBranch,
        token: resolveConnectionTokenInfo(connection).token,
        decodeImage: async (data) => {
          const image = data ? nativeImage.createFromDataURL(data) : null;
          return image && !image.isEmpty() ? image.resize({ width: 24, height: 24 }).toDataURL() : "";
        }
      }) });
    }
    const icon = await repositoryIconCache.get(key).promise;
    entry.iconDataUrl = icon.dataUrl;
    entry.iconSource = icon.source;
    entry.iconPath = icon.path;
  }));
  if (generation !== refreshGeneration || config !== appConfig) return;
  statusEntries = entries;
  if (trayReady) {
    rebuildTrayMenu();
  }
  sendStatusUpdate();
}

function setupPolling() {
  if (pollingTimer) {
    clearInterval(pollingTimer);
  }

  const intervalMs = Math.max(15, Number(appConfig.pollIntervalSec) || 60) * 1000;
  pollingTimer = setInterval(() => {
    refreshStatuses();
    // Release checks are independently cached and must never delay pipelines.
    refreshUpdateOffer(true).catch(() => console.error("Background update check failed"));
  }, intervalMs);
}

async function persistConfig(config, refresh = true) {
  ++refreshGeneration;
  appConfig = await saveConfig(app.getPath("userData"), config);
  const valid = new Set(appConfig.projects.flatMap((project) => project.branches.map((branch) => monitorEntryKey(project, branch))));
  statusEntries = statusEntries.filter((entry) => valid.has(monitorEntryKey(entry, entry.branch)));
  if (trayReady) rebuildTrayMenu();
  sendStatusUpdate();
  if (refresh || refreshTask) await refreshStatuses();
  return sanitizeConfigForRenderer(appConfig);
}

function setupIpc() {
  const requireTraySender = (event) => {
    if (!trayPanel?.window || event.sender !== trayPanel.window.webContents) throw new Error("Invalid tray sender");
  };
  ipcMain.handle("tray:get-state", async (event) => {
    requireTraySender(event);
    return trayPanelState(currentState());
  });
  ipcMain.handle("tray:action", async (event, action, value) => {
    requireTraySender(event);
    switch (action) {
      case "close": trayPanel.hide(); return null;
      case "dashboard": openDashboard(); return null;
      case "quit": app.quit(); return null;
      case "system-menu": trayPanel.hide(); tray.popUpContextMenu(nativeTrayMenu); return null;
      case "refresh":
        repositoryIconCache.clear();
        await refreshStatuses();
        break;
      case "set-expanded":
      case "set-full-path":
        if (typeof value !== "boolean") throw new Error("Invalid tray preference");
        await persistConfig({ ...appConfig, ui: { ...appConfig.ui, [action === "set-expanded" ? "expandedTray" : "showFullPath"]: value } }, false);
        break;
      case "set-job-display":
        if (!["off", "bubbles", "circles", "count"].includes(value)) throw new Error("Invalid job display mode");
        await persistConfig({ ...appConfig, ui: { ...appConfig.ui, jobDisplay: value } });
        break;
      case "open-link": {
        const url = typeof value === "string" && safeHttpUrl(value);
        const known = url && statusEntries.some((entry) => safeHttpUrl(entry.pipelineWebUrl) === url
          || entry.jobs?.some((job) => safeHttpUrl(job.webUrl) === url));
        if (!known) throw new Error("Invalid pipeline or job link");
        await shell.openExternal(url);
        trayPanel.hide();
        return null;
      }
      default: throw new Error("Invalid tray action");
    }
    return trayPanelState(currentState());
  });
  ipcMain.handle("monitor:get-state", async () => currentState());

  ipcMain.handle("monitor:refresh", async () => {
    repositoryIconCache.clear();
    await refreshStatuses();
    return { ok: true };
  });

  ipcMain.handle("monitor:list-branches", async (_, reference) => {
    const { provider, options } = repositoryContext(appConfig, reference);
    return { branches: await provider.fetchProjectBranches(options) };
  });

  ipcMain.handle("monitor:list-repositories", async (_, connectionId) => {
    const { provider, connection, options } = connectionContext(appConfig, connectionId);
    if (!provider.fetchRepositoryListing) throw new Error("Repository browsing is currently available for GitHub connections");
    const listing = await provider.fetchRepositoryListing({ ...options, owner: connection.owner });
    return { ...listing, tokenSource: resolveConnectionTokenInfo(connection).source };
  });

  ipcMain.handle("monitor:get-commit-graph", async (_, payload) => {
    const branch = String((payload && payload.branch) || "").trim();
    const limit = Math.max(20, Math.min(300, Number((payload && payload.limit) || 200)));
    const { provider, options } = repositoryContext(appConfig, payload);
    return provider.fetchCommitGraph({ ...options, limit, branch });
  });

  ipcMain.handle("config:save-connection", async (_, payload) => {
    const next = saveConnection(appConfig, payload);
    repositoryIconCache.clear();
    statusEntries = [];
    return persistConfig(next);
  });

  ipcMain.handle("config:remove-connection", async (_, id) => persistConfig(removeConnection(appConfig, id)));

  ipcMain.handle("config:set-poll-interval", async (_, intervalSec) => {
    const result = await persistConfig({ ...appConfig, pollIntervalSec: intervalSec }, false);
    setupPolling();
    return result;
  });

  ipcMain.handle("config:set-launch-on-startup", async (_, enabled) => {
    const result = await persistConfig({ ...appConfig, ui: { ...appConfig.ui, launchOnStartup: Boolean(enabled) } }, false);
    applyAutoLaunchSetting();
    return result;
  });

  ipcMain.handle("config:set-show-full-path", async (_, enabled) =>
    persistConfig({ ...appConfig, ui: { ...appConfig.ui, showFullPath: Boolean(enabled) } }, false));

  ipcMain.handle("config:set-job-display", async (_, mode) => {
    if (!["off", "bubbles", "circles", "count"].includes(mode)) throw new Error("Invalid job display mode");
    return persistConfig({ ...appConfig, ui: { ...appConfig.ui, jobDisplay: mode } });
  });

  ipcMain.handle("config:set-update-path", async (_, updatePath) => {
    if (updater.installTask) throw new Error("Wait for the installer download to finish");
    const result = await persistConfig({ ...appConfig, ui: { ...appConfig.ui, updatePath: String(updatePath || "").trim() } }, false);
    updater.configure({ source: appConfig.ui.updateSource, updatePath: appConfig.ui.updatePath });
    updateOffer = updater.state;
    startUpdatePathWatcher();
    await refreshUpdateOffer(false, true);
    return result;
  });

  ipcMain.handle("config:set-update-source", async (_, source) => {
    if (!["github", "local"].includes(source)) throw new Error("Invalid update source");
    if (updater.installTask) throw new Error("Wait for the installer download to finish");
    const result = await persistConfig({ ...appConfig, ui: { ...appConfig.ui, updateSource: source } }, false);
    updater.configure({ source, updatePath: appConfig.ui.updatePath });
    updateOffer = updater.state;
    startUpdatePathWatcher();
    await refreshUpdateOffer(false, true);
    return result;
  });

  ipcMain.handle("config:add-project", async (_, payload) => {
    const id = String(payload.id || "").trim();
    if (!id) {
      throw new Error("Project id/path is required");
    }

    const branches = Array.isArray(payload.branches)
      ? payload.branches.map((branch) => String(branch).trim()).filter(Boolean)
      : parseBranchesInput(payload.branchesInput || "main");

    const { provider, options, connection } = repositoryContext(appConfig, payload);
    // Validate before saving so invalid repositories/credentials are shown to the user.
    const details = await provider.fetchProjectDetails(options);
    return persistConfig(changeProject(appConfig, "add", { ...details, id, connectionId: connection.id, branches }));
  });

  ipcMain.handle("config:remove-project", async (_, reference) => persistConfig(changeProject(appConfig, "remove", reference)));

  ipcMain.handle("config:set-project-branches", async (_, payload) => {
    const id = String(payload.id || "").trim();
    if (!id) {
      throw new Error("Project id/path is required");
    }

    const branches = Array.isArray(payload.branches)
      ? payload.branches.map((branch) => String(branch).trim()).filter(Boolean)
      : parseBranchesInput(payload.branchesInput || "main");

    return persistConfig(changeProject(appConfig, "branches", { ...payload, id, branches }));
  });

  ipcMain.handle("config:set-branch-paused", async (_, payload) => {
    const id = String((payload && payload.id) || "").trim();
    const branch = String((payload && payload.branch) || "").trim();
    const paused = Boolean(payload && payload.paused);

    if (!id || !branch) {
      throw new Error("Project id/path and branch are required");
    }

    return persistConfig(changeProject(appConfig, "pause", { ...payload, id, branch, paused }));
  });

  ipcMain.handle("updater:check", async () => {
    await refreshUpdateOffer(false, true);
    if (trayReady) {
      rebuildTrayMenu();
    }
    sendStatusUpdate();
    return updateOffer;
  });

  ipcMain.handle("updater:install", async () => updater.install());

  ipcMain.handle("window:show", async () => {
    openDashboard();
    return { ok: true };
  });
}

async function bootstrap() {
  appConfig = await loadConfig(app.getPath("userData"));
  updater = new UpdateManager({
    currentVersion: currentAppVersion(), directory: path.join(app.getPath("userData"), "updates"),
    openPath: (filePath) => shell.openPath(filePath),
    showItemInFolder: (filePath) => shell.showItemInFolder(filePath),
    onChange: (state) => {
      updateOffer = state;
      if (trayReady) rebuildTrayMenu();
      sendStatusUpdate();
    }
  });
  updater.configure({ source: appConfig.ui.updateSource, updatePath: appConfig.ui.updatePath });
  updateOffer = updater.state;
  fallbackRepositoryIcons = Object.fromEntries(["gitlab", "github"].map((provider) => [provider, createFallbackIcon(nativeImage, provider)]));
  applyAutoLaunchSetting();
  startUpdatePathWatcher();

  createWindow();

  try {
    tray = new Tray(createCircleIcon("gray"));
    if (process.platform === "darwin") {
      trayPanel = createTrayPanel({
        BrowserWindow, screen, getTrayBounds: () => tray.getBounds(),
        getState: () => trayPanelState(currentState())
      });
      tray.on("click", () => trayPanel.toggle().catch((error) => {
        if (isQuitting) return;
        console.error("Tray panel failed:", error.message);
        trayPanel.destroy();
        tray.popUpContextMenu(nativeTrayMenu);
      }));
      tray.on("right-click", () => { trayPanel.hide(); tray.popUpContextMenu(nativeTrayMenu); });
    } else {
      tray.on("click", () => tray.popUpContextMenu(nativeTrayMenu));
    }
    trayReady = true;
  } catch (error) {
    trayReady = false;
    console.error("Tray initialization failed, keeping window visible:", error.message);
  }

  setupIpc();
  if (trayReady) {
    rebuildTrayMenu();
  }
  setupPolling();
  refreshUpdateOffer(true).catch(() => console.error("Initial update check failed"));
  await refreshStatuses();

  openDashboard();
}

app.whenReady().then(bootstrap);

app.on("web-contents-created", (_event, contents) => {
  contents.session.setPermissionRequestHandler((_webContents, _permission, callback) => {
    callback(false);
  });
});

app.on("before-quit", () => {
  isQuitting = true;
  trayPanel?.destroy();
  stopUpdatePathWatcher();
  if (pollingTimer) {
    clearInterval(pollingTimer);
  }
});

app.on("activate", () => {
  openDashboard();
});

app.on("window-all-closed", (event) => {
  if (!isQuitting) {
    event.preventDefault();
  }
});
