const path = require("node:path");
const fs = require("node:fs/promises");
const { watch } = require("node:fs");
const { app, BrowserWindow, Tray, Menu, nativeImage, ipcMain, shell, Notification } = require("electron");
const { loadConfig, saveConfig, resolveConnectionTokenInfo, sanitizeConfigForRenderer } = require("./lib/config");
const { saveConnection, removeConnection, changeProject } = require("./lib/config-actions");
const { repositoryContext, connectionContext } = require("./lib/providers");
const { collectStatuses } = require("./lib/monitor");
const { monitorEntryKey, trayLabel } = require("./lib/presentation");
const { createFallbackIcon, resolveRepositoryIcon } = require("./lib/repository-icons");
const { aggregateLight, mapPipelineStatusToLight, lightEmoji, parseBranchesInput } = require("./lib/status");

let tray;
let mainWindow;
let appConfig;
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
  if (!mainWindow) {
    return;
  }
  setDockVisible(true);
  mainWindow.show();
  mainWindow.focus();
}

function parseSemver(text) {
  const match = String(text || "").match(/(^|[^0-9])v?(\d+)\.(\d+)\.(\d+)([^0-9]|$)/);
  if (!match) {
    return null;
  }
  return {
    major: Number(match[2]),
    minor: Number(match[3]),
    patch: Number(match[4])
  };
}

function compareSemver(a, b) {
  if (a.major !== b.major) {
    return a.major - b.major;
  }
  if (a.minor !== b.minor) {
    return a.minor - b.minor;
  }
  return a.patch - b.patch;
}

function extensionPriority(fileName) {
  const lower = String(fileName || "").toLowerCase();
  if (process.platform === "darwin") {
    if (lower.endsWith(".dmg")) {
      return 0;
    }
    if (lower.endsWith(".pkg")) {
      return 1;
    }
  }
  if (process.platform === "win32") {
    if (lower.endsWith(".exe")) {
      return 0;
    }
    if (lower.endsWith(".msi")) {
      return 1;
    }
  }
  if (process.platform === "linux") {
    if (lower.endsWith(".appimage")) {
      return 0;
    }
    if (lower.endsWith(".deb")) {
      return 1;
    }
  }
  return 99;
}

function isInstallerForCurrentPlatform(fileName) {
  const lower = String(fileName || "").toLowerCase();
  if (process.platform === "darwin") {
    return lower.endsWith(".dmg") || lower.endsWith(".pkg");
  }
  if (process.platform === "win32") {
    return lower.endsWith(".exe") || lower.endsWith(".msi");
  }
  return lower.endsWith(".appimage") || lower.endsWith(".deb");
}

async function computeUpdateOffer() {
  const checkedPath = String((appConfig && appConfig.ui && appConfig.ui.updatePath) || "").trim();
  const currentVersionText = app.getVersion();
  const currentVersion = parseSemver(currentVersionText);

  const base = {
    available: false,
    currentVersion: currentVersionText,
    latestVersion: "",
    filePath: "",
    fileName: "",
    checkedPath,
    error: ""
  };

  if (!checkedPath) {
    return {
      ...base,
      error: "Update path is not configured"
    };
  }

  if (!currentVersion) {
    return {
      ...base,
      error: "Current app version is not semantic"
    };
  }

  let names;
  try {
    names = await fs.readdir(checkedPath);
  } catch (error) {
    return {
      ...base,
      error: `Cannot read update path: ${error.message || error}`
    };
  }

  const candidates = names
    .filter((name) => isInstallerForCurrentPlatform(name))
    .map((name) => {
      const version = parseSemver(name);
      if (!version) {
        return null;
      }
      return { name, version };
    })
    .filter(Boolean);

  if (candidates.length === 0) {
    return base;
  }

  candidates.sort((a, b) => {
    const versionCmp = compareSemver(b.version, a.version);
    if (versionCmp !== 0) {
      return versionCmp;
    }
    return extensionPriority(a.name) - extensionPriority(b.name);
  });

  const best = candidates[0];
  if (compareSemver(best.version, currentVersion) <= 0) {
    return base;
  }

  return {
    ...base,
    available: true,
    latestVersion: `${best.version.major}.${best.version.minor}.${best.version.patch}`,
    filePath: path.join(checkedPath, best.name),
    fileName: best.name
  };
}

function notifyUpdateAvailable(offer) {
  if (!Notification.isSupported() || !offer || !offer.available) {
    return;
  }

  const notification = new Notification({
    title: "GitLab Status Monitor Update",
    body: `Version ${offer.latestVersion} is available in ${offer.checkedPath}`
  });
  notification.show();
}

async function refreshUpdateOffer(notifyOnNew = false) {
  const previous = updateOffer;
  updateOffer = await computeUpdateOffer();

  const currentKey = updateOffer.available ? `${updateOffer.latestVersion}|${updateOffer.filePath}` : "";
  const previousKey = previous && previous.available ? `${previous.latestVersion}|${previous.filePath}` : "";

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
    updateOffer
  };
}

function sendStatusUpdate() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    return;
  }

  mainWindow.webContents.send("monitor:status-update", currentState());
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
  if (!checkedPath) {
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
      click: () => {
        if (updateOffer.filePath) {
          shell.openPath(updateOffer.filePath);
        }
      }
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
  tray.setContextMenu(Menu.buildFromTemplate(menuItems));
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
  await refreshUpdateOffer(true);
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
    if (!["off", "bubbles", "count"].includes(mode)) throw new Error("Invalid job display mode");
    return persistConfig({ ...appConfig, ui: { ...appConfig.ui, jobDisplay: mode } });
  });

  ipcMain.handle("config:set-update-path", async (_, updatePath) => {
    appConfig.ui.updatePath = String(updatePath || "").trim();
    appConfig = await saveConfig(app.getPath("userData"), appConfig);
    startUpdatePathWatcher();
    await refreshStatuses();
    return sanitizeConfigForRenderer(appConfig);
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
    await refreshUpdateOffer(false);
    if (trayReady) {
      rebuildTrayMenu();
    }
    sendStatusUpdate();
    return updateOffer;
  });

  ipcMain.handle("updater:install", async () => {
    await refreshUpdateOffer(false);
    if (!updateOffer.available || !updateOffer.filePath) {
      return { ok: false, message: "No update installer found" };
    }

    const result = await shell.openPath(updateOffer.filePath);
    if (result) {
      return { ok: false, message: result };
    }

    return { ok: true, filePath: updateOffer.filePath };
  });

  ipcMain.handle("window:show", async () => {
    openDashboard();
    return { ok: true };
  });
}

async function bootstrap() {
  appConfig = await loadConfig(app.getPath("userData"));
  fallbackRepositoryIcons = Object.fromEntries(["gitlab", "github"].map((provider) => [provider, createFallbackIcon(nativeImage, provider)]));
  applyAutoLaunchSetting();
  startUpdatePathWatcher();

  createWindow();

  try {
    tray = new Tray(createCircleIcon("gray"));
    tray.on("click", () => tray.popUpContextMenu());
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
