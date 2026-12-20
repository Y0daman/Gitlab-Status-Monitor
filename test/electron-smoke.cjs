// Isolated end-to-end UI/IPC test. Never loads the user's real config or credentials.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { app, Menu, nativeImage, shell, Notification, Tray, BrowserWindow, ipcMain } = require("electron");
const { createHash } = require("node:crypto");
const { normalizeConfig } = require("../src/lib/config");
const { projectKey, monitorEntryKey } = require("../src/lib/presentation");
const { createFallbackIcon } = require("../src/lib/repository-icons");
const { installerNames, LATEST_RELEASE_API, RELEASES_URL } = require("../src/lib/updater");

// Never let a developer's real exported credentials enter mocked API assertions.
process.env.TOKEN = "fake-env-gl-token";
process.env.GITHUB_TOKEN = "fake-gh-token";
delete process.env.GITLAB_TOKEN;

app.disableHardwareAcceleration();
Notification.isSupported = () => false;
let stage = "startup";
const watchdog = setTimeout(() => {
  console.error(`Electron smoke timed out during ${stage}`);
  app.exit(1);
}, 30000);
let menuTemplate = [];
let clickTray;
let rightClickTray;
const systemMenus = [];
Tray.prototype.popUpContextMenu = function (menu) { systemMenus.push(menu); };
const trayHandlers = new Map();
const handleIpc = ipcMain.handle;
ipcMain.handle = function (channel, handler) {
  if (channel.startsWith("tray:")) trayHandlers.set(channel, handler);
  return handleIpc.call(this, channel, handler);
};
const trayOn = Tray.prototype.on;
Tray.prototype.on = function (name, listener) {
  if (name === "click") clickTray = listener;
  if (name === "right-click") rightClickTray = listener;
  return trayOn.call(this, name, listener);
};
const buildMenu = Menu.buildFromTemplate;
Menu.buildFromTemplate = function (template) {
  menuTemplate = template;
  return buildMenu.call(this, template);
};

async function run() {
  const scratch = process.env.PANE_SCRATCH_DIR || path.join(os.tmpdir(), "opencode");
  await fs.mkdir(scratch, { recursive: true });
  const userData = await fs.mkdtemp(path.join(scratch, "monitor-ui-"));
  app.setPath("userData", userData);
  const config = normalizeConfig({
    connections: [
      { id: "work", name: "Work GitLab", provider: "gitlab", apiBaseUrl: "https://gitlab.test", token: "fake-work-token" },
      { id: "other", name: "Other GitLab", provider: "gitlab", apiBaseUrl: "https://other.test", token: "fake-other-token" },
      { id: "github", name: "Personal GitHub", provider: "github", owner: "Y0daman", apiBaseUrl: "https://api.github.com", token: "fake-gh-token" }
    ],
    projects: [
      { id: "42", connectionId: "work", branches: ["main", "running", "failed", "error", "empty", "latest"] },
      { id: "42", connectionId: "other", branches: ["main"] },
      { id: "org/repo", connectionId: "github", branches: ["main"] }
    ],
    ui: { expandedTray: true, updatePath: userData }
  });
  await fs.writeFile(path.join(userData, "config.json"), JSON.stringify(config));
  let repositoryListError = false;
  let discoveryGate;
  let discoveryStarted;
  let jobRequests = 0;
  const installerBytes = Buffer.from("fake UI test installer; never execute");
  const openedInstallers = [];
  const openedLinks = [];
  shell.openExternal = async (url) => { openedLinks.push(url); };
  shell.openPath = async (file) => { openedInstallers.push(file); return ""; };
  shell.showItemInFolder = (file) => { openedInstallers.push(file); };
  let latestVersion = "99.0.0";
  let updateCheckError = 0;
  let updateAssetsMissing = false;
  let releaseGate;
  let releaseStarted;
  global.fetch = async (input, options) => {
    const url = new URL(input);
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.href === LATEST_RELEASE_API) {
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.headers["PRIVATE-TOKEN"], undefined);
      if (releaseGate) { releaseStarted(); await releaseGate; }
      if (updateCheckError) return json({}, updateCheckError);
      const name = installerNames(latestVersion, process.platform, process.arch)[0];
      return json({
        tag_name: latestVersion, draft: false, prerelease: false,
        assets: updateAssetsMissing ? [] : [{
          name, state: "uploaded", size: installerBytes.length,
          digest: `sha256:${createHash("sha256").update(installerBytes).digest("hex")}`,
          browser_download_url: `https://github.com/Y0daman/Gitlab-Status-Monitor/releases/download/${latestVersion}/${name}`
        }]
      });
    }
    if (url.origin === "https://github.com" && url.pathname.startsWith("/Y0daman/Gitlab-Status-Monitor/releases/download/")) {
      assert.equal(options.headers.Authorization, undefined);
      assert.equal(options.headers["PRIVATE-TOKEN"], undefined);
      return new Response(installerBytes);
    }
    if (url.hostname === "uploads.test") {
      assert.equal(options.headers["PRIVATE-TOKEN"], undefined);
      assert.equal(options.headers.Authorization, undefined);
      return new Response(createFallbackIcon(nativeImage).toPNG(), { headers: { "content-type": "application/octet-stream" } });
    }
    const github = ["api.github.com", "ghe.test"].includes(url.hostname);
    if (!github || options.headers.Authorization) {
      assert.equal(github ? options.headers.Authorization : options.headers["PRIVATE-TOKEN"],
        github ? (url.hostname === "ghe.test" ? "Bearer fake-ghe-token" : "Bearer fake-gh-token")
          : url.hostname === "gitlab.test" ? "fake-work-token" : "fake-other-token");
    }
    if (url.pathname === "/users/Y0daman") return json({ type: "User" });
    if (url.pathname === "/users/Y0daman/repos") return json([{ id: 1002, full_name: "Y0daman/public", default_branch: "main" }]);
    if (url.pathname === "/user") return json({ login: "Y0daman" });
    if (url.pathname === "/user/repos") {
      if (discoveryGate) {
        discoveryStarted();
        await discoveryGate;
      }
      return repositoryListError ? json({}, 403) : json([{
        id: 1001, name: "Chosen", full_name: "Y0daman/Chosen", private: true, default_branch: "dev"
      }]);
    }
    if (url.pathname.endsWith("/avatar")) {
      return new Response(null, { status: 302, headers: { location: "https://uploads.test/project/42?signature=fake" } });
    }
    if (url.pathname.includes("/repository/tree")) {
      return json(url.hostname === "gitlab.test" ? [{ type: "blob", path: "assets/app-icon.png" }] : []);
    }
    if (url.pathname.includes("/repository/files/") && url.pathname.endsWith("/raw")) {
      return new Response(createFallbackIcon(nativeImage).toPNG(), { headers: { "content-type": "application/octet-stream" } });
    }
    if (url.pathname.endsWith("/branches")) return json(["main", "dev", "running", "failed"].map((name) => ({ name })));
    if (url.pathname.endsWith("/jobs")) {
      jobRequests += 1;
      if (github) return json({ jobs: [
        { id: 1, name: "Build (linux)", status: "completed", conclusion: "success", html_url: "https://github.com/org/repo/actions/runs/100/job/1", started_at: "2026-12-19T00:00:00Z", completed_at: "2026-12-19T00:01:25Z" },
        { id: 2, name: "Build (mac-arm64)", status: "in_progress" },
        { id: 3, name: "Build (mac-x64)", status: "completed", conclusion: "failure" },
        { id: 4, name: "Build (windows)", status: "completed", conclusion: "neutral" },
        { id: 5, name: "Create GitHub Release", status: "queued" },
        { id: 6, name: "Unsafe <img src=x onerror=alert(1)>", status: "completed", conclusion: "skipped", html_url: "javascript:alert(1)" }
      ] });
      if (url.hostname === "other.test") return json({}, 403);
      return json([
        { id: 10, name: "compile", stage: "build", status: "success", duration: 12, web_url: "https://gitlab.test/project/-/jobs/10" },
        { id: 11, name: "deploy", stage: "deploy", status: "manual", allow_failure: true },
        { id: 12, name: "lint (allowed failure)", stage: "quality", status: "failed", allow_failure: true, duration: 5 }
      ]);
    }
    if (url.pathname.endsWith("/runs")) return json({ workflow_runs: [{ id: 100, status: "completed", conclusion: "success", head_branch: "main" }] });
    if (url.pathname.endsWith("/pipelines")) {
      const branch = url.searchParams.get("ref") || "dev";
      if (branch === "error") return json({}, 403);
      if (branch === "empty") return json([]);
      return json([{ id: 99, status: branch === "failed" ? "failed" : branch === "running" ? "running" : "success",
        ref: branch, web_url: "https://gitlab.test/pipeline/99", updated_at: "2026-12-18T10:00:00Z" }]);
    }
    const repository = url.pathname.match(/\/repos\/([^/]+\/[^/]+)$/)?.[1] || "org/repo";
    return github
      ? json({ id: repository === "Y0daman/Chosen" ? 1001 : 1000, name: repository.split("/")[1], full_name: repository })
      : json({ id: 42, name: "Repo", name_with_namespace: 'Group / <Tools> / Repo', path_with_namespace: "group/tools/repo",
        avatar_url: url.hostname === "other.test" ? "/avatar.png" : null });
  };
  const windowCreated = new Promise((resolve) => app.once("browser-window-created", (_, window) => {
    window.webContents.once("did-finish-load", () => resolve(window));
  }));
  require("../src/main");
  const window = await windowCreated;
  stage = "initial dashboard";
  const evaluate = (code) => window.webContents.executeJavaScript(code);
  await evaluate("window.monitorApi.refresh().then(() => refreshState())");
  window.hide();
  const errors = [];
  window.webContents.on("console-message", (_event, details) => {
    if (details.level === "error") errors.push(details.message);
  });
  let state = await evaluate("window.monitorApi.getState()");
  assert.equal(state.entries.length, 8);
  assert.equal(state.aggregate, "red");
  assert.ok(state.entries.find((entry) => entry.connectionId === "other").iconDataUrl?.startsWith("data:image/png;base64,"));
  assert.equal(state.entries.find((entry) => entry.connectionId === "other").iconSource, "project-avatar");
  assert.equal(state.entries.find((entry) => entry.connectionId === "work").iconSource, "repository-asset");
  assert.equal(state.entries.find((entry) => entry.connectionId === "work").iconPath, "assets/app-icon.png");
  assert.equal(state.config.ui.jobDisplay, "off");
  assert.equal(jobRequests, 0);
  assert.equal(await evaluate("elements.jobDisplay.value"), "off");
  assert.equal(await evaluate("document.querySelectorAll('th[data-jobs-column]:not([hidden])').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('[data-jobs-cell]').length"), 0);
  assert.equal(await evaluate("document.querySelector('#status-table tr').cells.length"), 10);
  assert.equal(await evaluate("document.querySelector('#projects-table tr').cells.length"), 8);
  assert.equal(JSON.stringify(state).includes("fake-work-token"), false);
  assert.equal(await evaluate("document.querySelectorAll('#status-table tr').length"), 8);
  assert.equal(await evaluate("document.querySelector('#status-table tr td:first-child img').naturalWidth > 0"), true);
  assert.equal(await evaluate("document.querySelector('#status-table tr td:nth-child(2) .pill') !== null"), true);
  assert.equal(await evaluate("document.querySelector('#status-table img[src$=\"/github.svg\"]').naturalWidth > 0"), true);
  assert.equal(createFallbackIcon(nativeImage, "gitlab").isEmpty(), false);
  assert.equal(await evaluate("document.querySelector('#status-table img[title=\"GitLab: assets/app-icon.png\"]').naturalWidth > 0"), true);
  assert.equal(await evaluate("document.querySelector('#status-table tools') === null"), true);
  assert.equal(await evaluate("document.querySelector('#projects-table').textContent.includes('running (ongoing)')"), true);

  stage = "GitHub versions and updater";
  await evaluate("runUpdateAction(() => window.monitorApi.checkUpdate())");
  const currentVersion = require("../package.json").version;
  state = await evaluate("window.monitorApi.getState()");
  assert.equal(state.appVersion, currentVersion);
  assert.equal(state.updateOffer.currentVersion, currentVersion);
  assert.equal(await evaluate("elements.appVersion.textContent.includes(appState.appVersion)"), true);
  assert.equal(await evaluate("elements.currentVersion.textContent"), currentVersion);
  if (process.platform === "darwin") {
    assert.deepEqual(state.macInstallation, { runningPath: "", targetPath: "/Applications/GitLab Status Monitor.app" });
    assert.equal(await evaluate("elements.macInstallationNote.hidden"), false);
    assert.equal(await evaluate("elements.macInstallationNote.textContent.includes('/Applications/GitLab Status Monitor.app')"), true);
    assert.equal(await evaluate("elements.macInstallationNote.textContent.includes('development build')"), true);
    // Duplicate installed copies must be distinguishable, with paths rendered as
    // text (including unusual characters), without touching real installations.
    await evaluate(`appState.macInstallation.runningPath = "/Users/test/Applications/<old>.app"; renderUpdateOffer(appState.updateOffer)`);
    assert.equal(await evaluate("elements.macInstallationNote.textContent.includes('/Users/test/Applications/<old>.app')"), true);
    assert.equal(await evaluate("elements.macInstallationNote.children.length"), 0);
    await evaluate("appState.macInstallation = null; renderUpdateOffer(appState.updateOffer)");
    assert.equal(await evaluate("elements.macInstallationNote.hidden"), true);
    await evaluate("refreshState()");
  } else {
    assert.equal(state.macInstallation, null);
    assert.equal(await evaluate("elements.macInstallationNote.hidden"), true);
  }
  assert.equal(await evaluate("elements.githubVersion.textContent"), "99.0.0");
  assert.equal(await evaluate("elements.githubReleaseLink.href"), `${RELEASES_URL}/tag/99.0.0`);
  assert.equal(await evaluate("elements.localUpdateControls.hidden"), true);
  assert.equal(await evaluate("elements.installUpdateBtn.disabled"), false);
  assert.equal(openedInstallers.length, 0);
  await evaluate(`new Promise((resolve) => {
    window.updateStates = [];
    const off = window.monitorApi.onStatusUpdate((state) => {
      window.updateStates.push(state.updateOffer.status);
      if (['opened', 'downloaded'].includes(state.updateOffer.status)) { off(); resolve(); }
    });
    elements.installUpdateBtn.click();
  })`);
  state = await evaluate("window.monitorApi.getState()");
  assert.equal(openedInstallers.length, 1);
  assert.equal(path.basename(openedInstallers[0]), installerNames("99.0.0", process.platform, process.arch)[0]);
  assert.deepEqual(await fs.readFile(openedInstallers[0]), installerBytes);
  assert.equal(await evaluate("window.updateStates.includes('downloading')"), true);
  assert.ok(["opened", "downloaded"].includes(state.updateOffer.status));
  if (state.updateOffer.status === "opened") {
    assert.equal(await evaluate("elements.updateStatus.textContent"), "Installer opened. Follow its instructions to complete the update.");
  }

  stage = "updater errors and no downgrade";
  updateCheckError = 429;
  await evaluate("runUpdateAction(() => window.monitorApi.checkUpdate())");
  assert.equal(await evaluate("elements.updateStatus.textContent.includes('rate-limited')"), true);
  assert.equal(await evaluate("elements.installUpdateBtn.disabled"), true);
  assert.equal(await evaluate("elements.currentVersion.textContent"), currentVersion);
  assert.equal(await evaluate("elements.githubVersion.textContent"), "99.0.0 (last known)");
  updateCheckError = 0;
  latestVersion = currentVersion;
  await evaluate("runUpdateAction(() => window.monitorApi.checkUpdate())");
  assert.equal(await evaluate("elements.githubVersion.textContent"), currentVersion);
  assert.equal(await evaluate("elements.updateStatus.textContent"), "No newer version available.");
  assert.equal(await evaluate("elements.installUpdateBtn.disabled"), true);
  latestVersion = "99.0.0";
  updateAssetsMissing = true;
  await evaluate("runUpdateAction(() => window.monitorApi.checkUpdate())");
  assert.equal(await evaluate("elements.updateStatus.textContent.includes('No installer')"), true);
  assert.equal(await evaluate("elements.installUpdateBtn.disabled"), true);
  updateAssetsMissing = false;

  stage = "slow release check must not block pipeline refresh";
  let finishReleaseCheck;
  releaseGate = new Promise((resolve) => { finishReleaseCheck = resolve; });
  const startedReleaseCheck = new Promise((resolve) => { releaseStarted = resolve; });
  await evaluate("window.pendingUpdateCheck = window.monitorApi.checkUpdate(); true");
  await startedReleaseCheck;
  await evaluate("window.monitorApi.refresh().then(() => refreshState())");
  assert.equal(await evaluate("appState.entries.length"), 8);
  assert.equal(await evaluate("appState.updateOffer.status"), "checking");
  finishReleaseCheck();
  await evaluate("window.pendingUpdateCheck.then(() => refreshState())");
  releaseGate = undefined;

  stage = "local updater fallback";
  const localInstaller = path.join(userData, installerNames("99.0.1", process.platform, process.arch)[0]);
  await fs.writeFile(localInstaller, installerBytes);
  await evaluate("runUpdateAction(() => window.monitorApi.setUpdateSource('local'))");
  assert.equal(await evaluate("elements.localUpdateControls.hidden"), false);
  assert.equal(await evaluate("elements.localUpdateVersion.textContent"), "99.0.1");
  assert.equal(await evaluate("elements.githubVersion.textContent"), "99.0.0");
  assert.equal(JSON.parse(await fs.readFile(path.join(userData, "config.json"), "utf8")).ui.updateSource, "local");
  const localResult = await evaluate("window.monitorApi.installUpdate()");
  assert.equal(localResult.ok, true);
  assert.equal(openedInstallers.at(-1), localInstaller);
  await evaluate("runUpdateAction(() => window.monitorApi.setUpdateSource('github'))");
  assert.equal(await evaluate("elements.localUpdateControls.hidden"), true);
  assert.equal(JSON.parse(await fs.readFile(path.join(userData, "config.json"), "utf8")).ui.updateSource, "github");

  // Exercise the real select/change handler, IPC, polling and persisted preference.
  const changeJobDisplay = async (mode) => {
    await evaluate(`new Promise((resolve) => {
      const off = window.monitorApi.onStatusUpdate((state) => {
        if (state.config.ui.jobDisplay === ${JSON.stringify(mode)}) { off(); resolve(); }
      });
      elements.jobDisplay.value = ${JSON.stringify(mode)};
      elements.jobDisplay.dispatchEvent(new Event('change'));
    })`);
    await evaluate("window.monitorApi.refresh().then(() => refreshState())");
    const saved = JSON.parse(await fs.readFile(path.join(userData, "config.json"), "utf8"));
    assert.equal(saved.ui.jobDisplay, mode);
  };
  stage = "job display bubbles";
  await changeJobDisplay("bubbles");
  state = await evaluate("window.monitorApi.getState()");
  assert.equal(state.entries.find((entry) => entry.connectionId === "github").jobs.length, 6);
  assert.match(state.entries.find((entry) => entry.connectionId === "other").jobsError, /403/);
  assert.equal(state.entries.find((entry) => entry.connectionId === "other").pipelineStatus, "success");
  assert.equal(await evaluate("document.querySelectorAll('th[data-jobs-column]:not([hidden])').length"), 2);
  assert.equal(await evaluate("document.querySelector('#status-table tr').cells.length"), 11);
  assert.equal(await evaluate("document.querySelector('#projects-table tr').cells.length"), 9);
  assert.equal(await evaluate("document.querySelectorAll('#status-table .job-list')[0].querySelectorAll('.job-bubble').length"), 6);
  assert.equal(await evaluate("document.querySelector('#status-table .job-list .job-bubble.green').title.includes('1m 25s')"), true);
  assert.equal(await evaluate("document.querySelector('#status-table .job-list a.job-bubble').href"), "https://github.com/org/repo/actions/runs/100/job/1");
  assert.equal(await evaluate("document.querySelector('#status-table .job-list a[href^=\"javascript:\"]') === null"), true);
  assert.equal(await evaluate("document.querySelector('#status-table .job-list img') === null"), true);
  assert.equal(await evaluate("document.querySelector('#status-table').textContent.includes('Jobs unavailable')"), true);
  if (process.platform === "darwin") {
    stage = "macOS left-click system menu and right-click job-bubble dropdown";
    await assert.rejects(trayHandlers.get("tray:get-state")({ sender: window.webContents }), /Invalid tray sender/);
    await assert.rejects(trayHandlers.get("tray:action")({ sender: window.webContents }, "set-expanded", false), /Invalid tray sender/);
    clickTray();
    assert.equal(systemMenus.length, 1, "Left-click opens the native system menu");
    assert.equal(BrowserWindow.getAllWindows().length, 1, "Left-click does not create the app-rendered dropdown");
    await rightClickTray();
    const panel = BrowserWindow.getAllWindows().find((candidate) => candidate !== window && candidate.webContents.getURL().endsWith("/tray.html"));
    assert.ok(panel, "Right-click creates an app-rendered dropdown");
    const panelEval = (code) => panel.webContents.executeJavaScript(code);
    await panelEval("trayReady");
    assert.equal(panel.isVisible(), true);
    assert.equal(await panelEval("typeof window.monitorApi"), "undefined");
    assert.equal(await panelEval("typeof require"), "undefined");
    assert.equal(await panelEval("document.querySelectorAll('.tray-entry').length"), 8);
    assert.equal(await panelEval("document.querySelectorAll('.repository-icon').length"), 8);
    assert.equal(await panelEval("document.querySelector('.job-name') !== null"), true);
    assert.equal(await panelEval("document.querySelector('#entries').textContent.includes('Jobs unavailable')"), true);
    assert.equal(await panelEval("document.querySelector('a[href^=\"javascript:\"]') === null"), true);
    assert.equal(await panelEval("document.querySelector('.job-list img') === null"), true);
    await panelEval("action('set-job-display', 'circles')");
    assert.equal(JSON.parse(await fs.readFile(path.join(userData, "config.json"), "utf8")).ui.jobDisplay, "circles");
    assert.equal(await evaluate("elements.jobDisplay.value"), "circles");
    for (const [color, symbol] of [["green", "✓"], ["red", "X"], ["yellow", "X"], ["white", "−"], ["gray", "−"], ["blue", "−"]]) {
      assert.equal(await panelEval(`document.querySelector('.job-circle.${color}').textContent`), symbol);
    }
    assert.equal(await panelEval("document.querySelector('.job-name') === null"), true);
    assert.equal(await panelEval("document.querySelector('.job-circle.yellow').title.includes('allowed to fail')"), true);
    assert.equal(await panelEval("document.querySelector('.job-circle.yellow').tabIndex"), 0);
    panel.webContents.debugger.attach("1.3");
    try {
      for (const preference of ["no-preference", "reduce"]) {
        await panel.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
          features: [{ name: "prefers-reduced-motion", value: preference }]
        });
        assert.equal(await panelEval("getComputedStyle(document.querySelector('.job-circle.blue')).animationName"), preference === "reduce" ? "none" : "job-circle-pulse");
      }
    } finally {
      await panel.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
      panel.webContents.debugger.detach();
    }
    // Both vertical project scrolling and horizontal job scrolling stay inside
    // the dropdown, even on a small display and with very long matrix names.
    const savedBounds = panel.getBounds();
    await panelEval(`(() => {
      window.traySnapshot = structuredClone(state);
      const entry = state.entries.find((item) => item.jobsLoaded && !item.jobsError);
      entry.projectName = 'group/' + 'long-repository-name/'.repeat(20) + 'repo';
      entry.branchDisplay = 'feature/' + 'long-branch-name/'.repeat(20);
      entry.jobs = Array.from({ length: 20 }, (_, id) => ({ id, name: 'long-matrix-name-'.repeat(20), status: 'running' }));
      renderTray(state);
    })()`);
    panel.setBounds({ ...savedBounds, width: 340, height: 480 });
    await panelEval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    assert.equal(await panelEval("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
    assert.equal(await panelEval("getComputedStyle(byId('entries')).overflowY"), "auto");
    assert.equal(await panelEval("getComputedStyle(document.querySelector('.job-list')).overflowX"), "auto");
    assert.equal(await panelEval("[...document.querySelectorAll('.job-list')].some((list) => list.scrollWidth > list.clientWidth)"), true);
    await panelEval("renderTray(window.traySnapshot); delete window.traySnapshot");
    panel.setBounds(savedBounds);
    if (process.env.MONITOR_UI_SCREENSHOTS === "1") {
      await panelEval("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
      await fs.writeFile(path.join(userData, "tray-status-circles.png"), (await panel.webContents.capturePage()).toPNG());
    }
    await panelEval("action('set-job-display', 'count')");
    assert.equal(await panelEval("document.querySelector('.job-count') !== null"), true);
    await panelEval("action('set-job-display', 'off')");
    assert.equal(await panelEval("document.querySelector('.job-bubble, .job-count') === null"), true);
    await panelEval("action('set-expanded', false)");
    assert.equal(await panelEval("document.querySelector('.tray-entry') === null"), true);
    await panelEval("action('set-expanded', true)");
    await panelEval("action('set-full-path', false)");
    assert.equal(await panelEval("byId('entries').textContent.includes('Group / <Tools> / Repo')"), false);
    await panelEval("action('set-full-path', true)");
    await panelEval("action('set-job-display', 'bubbles')");
    await panelEval("action('open-link', 'javascript:alert(1)')");
    assert.equal(await panelEval("byId('tray-error').hidden"), false);
    assert.equal(openedLinks.length, 0);
    await panelEval("action('open-link', 'https://unrelated.test/')");
    assert.equal(openedLinks.length, 0);
    await panelEval("action('open-link', document.querySelector('a.job-bubble').href)");
    assert.equal(openedLinks.length, 1);
    assert.equal(panel.isVisible(), false);
    await rightClickTray();
    assert.equal(panel.isVisible(), true);
    const hiddenByEscape = new Promise((resolve) => panel.once("hide", resolve));
    panel.webContents.sendInputEvent({ type: "keyDown", keyCode: "Escape" });
    await hiddenByEscape;
    assert.equal(panel.isVisible(), false);
    await rightClickTray();
    assert.equal(panel.isVisible(), true);
    await rightClickTray();
    assert.equal(panel.isVisible(), false);
    await rightClickTray();
    await panelEval("action('close')");
    assert.equal(panel.isVisible(), false);
    await rightClickTray();
    clickTray();
    assert.equal(panel.isVisible(), false);
    assert.equal(systemMenus.length, 2, "Left-click dismisses the dropdown and opens the native menu");
    assert.ok(systemMenus[1].items.some((item) => item.label === "Open Dashboard"));
    await rightClickTray();
    await panelEval("action('system-menu')");
    assert.equal(panel.isVisible(), false);
    assert.equal(systemMenus.length, 3);
    await evaluate("refreshState()");
  }
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-list')).flexWrap"), "nowrap");
  assert.equal(await evaluate("[...document.querySelector('#status-table .job-list').children].every((chip, _, chips) => chip.offsetTop === chips[0].offsetTop)"), true);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, jobsLoaded: true, jobs: [] }).includes('No jobs yet')"), true);

  stage = "simple job status circles";
  await changeJobDisplay("circles");
  assert.equal(await evaluate("elements.jobCirclesLegend.hidden"), false);
  assert.equal(await evaluate("document.querySelectorAll('#status-table .job-list')[0].querySelectorAll('.job-circle').length"), 6);
  assert.equal(await evaluate("document.querySelector('#status-table .job-list .job-name') === null"), true);
  assert.equal(await evaluate("document.querySelector('#projects-table .job-circle') !== null"), true);
  for (const [color, symbol] of [["green", "✓"], ["red", "X"], ["yellow", "X"], ["white", "−"], ["gray", "−"], ["blue", "−"]]) {
    assert.equal(await evaluate(`document.querySelector('#status-table .job-circle.${color}').textContent`), symbol);
  }
  const circle = await evaluate(`(() => {
    const circle = document.querySelector('#status-table .job-circle.green');
    const style = getComputedStyle(circle);
    return { width: style.width, height: style.height, radius: style.borderRadius, title: circle.title, label: circle.getAttribute('aria-label') };
  })()`);
  assert.equal(circle.width, "24px");
  assert.equal(circle.height, "24px");
  assert.equal(circle.radius, "50%");
  assert.match(circle.title, /Build \(linux\).*success.*1m 25s/);
  assert.equal(circle.label, circle.title);
  assert.equal(await evaluate("document.querySelector('#status-table .job-circle.yellow').title.includes('allowed to fail')"), true);
  assert.equal(await evaluate("document.querySelector('#status-table .job-circle.yellow').getAttribute('role')"), "img");
  assert.equal(await evaluate("document.querySelector('#status-table .job-circle.yellow').tabIndex"), 0);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-circle.white')).backgroundColor"), "rgb(255, 255, 255)");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-circle.gray')).backgroundColor"), "rgb(203, 213, 225)");
  assert.equal(await evaluate("document.querySelector('#status-table .job-circle.green').href"), "https://github.com/org/repo/actions/runs/100/job/1");
  assert.equal(await evaluate("document.querySelector('#status-table .job-circle[href^=\"javascript:\"]') === null"), true);
  assert.equal(await evaluate("document.querySelector('#status-table .job-list img') === null"), true);
  assert.equal(await evaluate("document.querySelectorAll('#status-table .job-circle.is-ongoing:not(.blue)').length"), 0);
  assert.equal(await evaluate("document.querySelector('#status-table').textContent.includes('Jobs unavailable')"), true);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, jobsLoaded: true, jobs: [] }, 'circles').includes('No jobs yet')"), true);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, isPaused: true }, 'circles').includes('—')"), true);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-list')).flexWrap"), "nowrap");
  assert.equal(await evaluate("[...document.querySelector('#status-table .job-list').children].every((chip, _, chips) => chip.offsetTop === chips[0].offsetTop)"), true);

  stage = "circle animation and reduced-motion preference";
  window.webContents.debugger.attach("1.3");
  try {
    for (const preference of ["no-preference", "reduce"]) {
      await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", {
        features: [{ name: "prefers-reduced-motion", value: preference }]
      });
      assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-circle.blue')).animationName"),
        preference === "reduce" ? "none" : "job-circle-pulse");
      assert.equal(await evaluate("[...document.querySelectorAll('#status-table .job-circle:not(.blue)')].every((circle) => getComputedStyle(circle).animationName === 'none')"), true);
    }
  } finally {
    await window.webContents.debugger.sendCommand("Emulation.setEmulatedMedia", { features: [] });
    window.webContents.debugger.detach();
  }
  await evaluate("document.querySelector('#status-table .job-circle.yellow').focus()");
  assert.equal(await evaluate("document.activeElement.classList.contains('job-circle')"), true);
  if (process.env.MONITOR_UI_SCREENSHOTS === "1") {
    window.showInactive();
    await evaluate("window.scrollTo(0, 0)");
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await fs.writeFile(path.join(userData, "job-status-circles.png"), (await window.webContents.capturePage()).toPNG());
  }

  stage = "job display counts";
  await changeJobDisplay("count");
  assert.equal(await evaluate("document.querySelector('#status-table .job-count').textContent"), "4/6");
  assert.equal(await evaluate("document.querySelector('#projects-table .job-count').textContent"), "2/3");
  assert.equal(await evaluate("elements.jobCirclesLegend.hidden"), true);
  assert.equal(await evaluate("document.querySelector('#status-table .job-count').getAttribute('aria-label').includes('4 of 6 jobs finished')"), true);
  assert.equal(await evaluate("document.querySelector('#status-table').textContent.includes('Jobs unavailable')"), true);
  assert.equal(await evaluate("document.querySelectorAll('.job-bubble').length"), 0);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, jobsLoaded: true, jobs: [] }).includes('0/0')"), true);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, jobsLoaded: true, jobs: [], isPaused: true }).includes('—')"), true);
  assert.equal(await evaluate("renderJobs({ jobsLoaded: false }).includes('—')"), true);

  stage = "job display off";
  const requestsBeforeOff = jobRequests;
  await changeJobDisplay("off");
  assert.equal(jobRequests, requestsBeforeOff);
  assert.equal(await evaluate("document.querySelectorAll('[data-jobs-cell]').length"), 0);
  assert.equal(await evaluate("document.querySelectorAll('th[data-jobs-column]:not([hidden])').length"), 0);
  assert.equal(await evaluate("document.querySelector('#status-table tr').cells.length"), 10);
  assert.equal(await evaluate("document.querySelector('#projects-table tr').cells.length"), 8);
  assert.equal(await evaluate("(renderStatuses([]), document.querySelector('#status-table td').colSpan)"), 10);
  assert.equal(await evaluate("(renderProjects([]), document.querySelector('#projects-table td').colSpan)"), 8);
  await evaluate("refreshState()");
  await changeJobDisplay("bubbles");
  assert.equal(await evaluate("(renderStatuses([]), document.querySelector('#status-table td').colSpan)"), 11);
  assert.equal(await evaluate("(renderProjects([]), document.querySelector('#projects-table td').colSpan)"), 9);
  await evaluate("refreshState()");
  assert.ok(menuTemplate.filter((item) => item.icon).every((item) => !item.icon.isEmpty()));
  assert.ok(menuTemplate.some((item) => item.icon && item.label.endsWith("— Personal GitHub")
    && item.icon.toPNG().equals(createFallbackIcon(nativeImage, "github").toPNG())));
  assert.ok(menuTemplate.some((item) => item.label?.includes("Group / <Tools> / Repo")));

  stage = "name preference";
  await evaluate("window.monitorApi.setShowFullPath(false).then(() => refreshState())");
  assert.equal(await evaluate("document.querySelector('#status-table img[src$=\"/github.svg\"]').closest('tr').cells[2].textContent"), "repo");
  assert.ok(menuTemplate.some((item) => item.label?.startsWith("🟢 Repo (42)")));
  assert.ok(!menuTemplate.some((item) => item.label?.includes("Group / <Tools> / Repo")));

  // Exercise the real table click handler and verify the other instance is untouched.
  stage = "pause";
  const otherKey = projectKey(config.projects[1]);
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (state.entries.some((entry) => entry.connectionId === "other" && entry.isPaused)) { off(); resolve(); }
    });
    [...document.querySelectorAll('#status-table button[data-action="pause"]')]
      .find((button) => button.dataset.projectKey === ${JSON.stringify(otherKey)}).click();
  })`);
  state = await evaluate("window.monitorApi.getState()");
  assert.deepEqual(state.config.ui.pausedEntries, [monitorEntryKey(config.projects[1], "main")]);
  assert.equal(state.entries.find((entry) => entry.connectionId === "work" && entry.branch === "main").isPaused, false);
  assert.equal(state.entries.find((entry) => entry.connectionId === "other").jobsLoaded, false);

  stage = "GitHub repository discovery";
  await evaluate(`(async () => {
    elements.projectConnection.value = 'github';
    elements.projectConnection.dispatchEvent(new Event('change'));
    await loadRepositories();
  })()`);
  assert.equal(await evaluate("elements.repositoryBrowser.hidden"), false);
  assert.equal(await evaluate("elements.repositorySelect.options[1].textContent"), "Y0daman/Chosen (private)");
  assert.equal(await evaluate("elements.repositoryListStatus.textContent.startsWith('1 repository found')"), true);
  assert.equal(await evaluate("elements.repositoryListStatus.textContent.includes('token active')"), true);
  assert.equal(await evaluate(`(async () => {
    elements.repositorySelect.value = 'Y0daman/Chosen';
    elements.repositorySelect.dispatchEvent(new Event('change'));
    await cachedBranches({ connectionId: 'github', id: 'Y0daman/Chosen' });
    return elements.projectBranchesInput.value;
  })()`), "dev");
  assert.equal(await evaluate("elements.projectIdInput.value"), "Y0daman/Chosen");
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (state.entries.some((entry) => entry.projectId === 'Y0daman/Chosen' && entry.branch === 'dev')) { off(); resolve(); }
    });
    elements.addProjectForm.requestSubmit();
  })`);
  await evaluate("window.monitorApi.removeProject({ connectionId: 'github', id: 'Y0daman/Chosen' }).then(() => refreshState())");

  stage = "discovery errors and stale responses";
  repositoryListError = true;
  await evaluate("loadRepositories()");
  assert.equal(await evaluate("elements.repositorySelect.disabled"), true);
  assert.equal(await evaluate("elements.repositoryListStatus.textContent.includes('403')"), true);
  assert.equal(await evaluate("elements.loadRepositoriesBtn.disabled"), false);
  repositoryListError = false;
  let releaseDiscovery;
  discoveryGate = new Promise((resolve) => { releaseDiscovery = resolve; });
  const started = new Promise((resolve) => { discoveryStarted = resolve; });
  await evaluate("window.pendingDiscovery = loadRepositories(); true");
  await started;
  await evaluate(`elements.projectConnection.value = 'work'; elements.projectConnection.dispatchEvent(new Event('change'))`);
  releaseDiscovery();
  await evaluate("window.pendingDiscovery");
  discoveryGate = undefined;
  assert.equal(await evaluate("elements.repositoryBrowser.hidden"), true);
  assert.equal(await evaluate("elements.repositorySelect.options.length"), 1);
  assert.equal(await evaluate("elements.projectIdInput.value"), "");

  stage = "connection and repository forms";
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (state.config.connections.some((connection) => connection.name === 'Enterprise')) { off(); resolve(); }
    });
    elements.connectionSelect.value = '';
    elements.connectionSelect.dispatchEvent(new Event('change'));
    elements.connectionName.value = 'Enterprise';
    elements.connectionProvider.value = 'github';
    elements.connectionProvider.dispatchEvent(new Event('change'));
    elements.connectionOwner.value = 'EnterpriseUser';
    elements.apiBaseInput.value = 'https://ghe.test/api/v3';
    elements.tokenInput.value = 'fake-ghe-token';
    elements.connectionForm.requestSubmit();
  })`);
  state = await evaluate("window.monitorApi.getState()");
  const enterprise = state.config.connections.find((connection) => connection.name === "Enterprise");
  assert.equal(enterprise.hasSavedToken, true);
  assert.equal(enterprise.owner, "EnterpriseUser");
  assert.equal(JSON.stringify(state).includes("fake-ghe-token"), false);
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (state.entries.some((entry) => entry.connectionId === ${JSON.stringify(enterprise.id)})) { off(); resolve(); }
    });
    elements.projectConnection.value = ${JSON.stringify(enterprise.id)};
    elements.projectIdInput.value = 'org/private';
    resetAddBranches();
    elements.addProjectForm.requestSubmit();
  })`);
  const enterpriseKey = projectKey({ connectionId: enterprise.id, id: "org/private" });
  stage = "branch switching";
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (state.entries.some((entry) => entry.connectionId === ${JSON.stringify(enterprise.id)} && entry.branch === 'dev')) { off(); resolve(); }
    });
    const select = [...document.querySelectorAll('#status-table select[data-branch-select]')]
      .find((select) => select.dataset.projectKey === ${JSON.stringify(enterpriseKey)});
    select.value = 'dev';
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })`);
  stage = "scoped removal";
  await evaluate(`new Promise((resolve) => {
    const off = window.monitorApi.onStatusUpdate((state) => {
      if (!state.config.projects.some((project) => project.connectionId === ${JSON.stringify(enterprise.id)})) { off(); resolve(); }
    });
    [...document.querySelectorAll('#projects-table button[data-action="remove"]')]
      .find((button) => button.dataset.projectKey === ${JSON.stringify(enterpriseKey)}).click();
  })`);
  await evaluate(`window.monitorApi.removeConnection(${JSON.stringify(enterprise.id)}).then(() => refreshState())`);
  state = await evaluate("window.monitorApi.getState()");
  assert.equal(state.config.projects.length, 3);
  assert.equal(state.config.connections.length, 3);

  stage = "left-aligned viewport-contained layout";
  // Chromium defers resize/layout frames for hidden windows. Keep this isolated
  // window visible without taking focus and wait for committed resize frames.
  window.showInactive();
  await evaluate(`(() => {
    window.layoutSnapshot = structuredClone(appState);
    const entry = appState.entries.find((item) => item.connectionId === 'work' && item.branch === 'main');
    entry.projectName = 'group/' + 'long-repository-name/'.repeat(12) + 'repo';
    entry.branchDisplay = 'feature/' + 'shared-core-branch-with-long-name/'.repeat(12);
    entry.jobs = Array.from({ length: 20 }, (_, id) => ({
      id, name: 'Build (' + 'long-matrix-name-'.repeat(12) + id + ')',
      status: 'success', rawStatus: 'success', completed: true
    }));
    entry.jobsLoaded = true;
    appState.config.ui.jobDisplay = 'bubbles';
    renderState(appState);
  })()`);
  for (const width of [720, 760, 1024, 1280, 1920]) {
    window.setContentSize(width, 760);
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    for (const panel of ["panel-main", "panel-config", "panel-repo"]) {
      stage = `layout ${width}px / ${panel}`;
      await evaluate(`activateAppTab(${JSON.stringify(panel)})`);
      const bounds = await evaluate(`(() => {
        const viewport = document.documentElement.clientWidth;
        const page = document.querySelector('.page').getBoundingClientRect();
        const refresh = elements.refreshBtn.getBoundingClientRect();
        return {
          viewport, scrollWidth: document.documentElement.scrollWidth,
          left: page.left, right: page.right, width: page.width,
          refreshLeft: refresh.left, refreshRight: refresh.right
        };
      })()`);
      assert.equal(bounds.left, 16, `left edge at ${width}px / ${panel}`);
      assert.ok(Math.abs(bounds.viewport - width) <= 20, `viewport resized to ${width}px`);
      assert.ok(Math.abs(bounds.right - (bounds.viewport - 16)) <= 1, `right edge at ${width}px / ${panel}`);
      assert.ok(bounds.scrollWidth <= bounds.viewport, `no page overflow at ${width}px / ${panel}`);
      assert.ok(bounds.refreshLeft >= 16 && bounds.refreshRight <= bounds.viewport - 16, `Refresh stays visible at ${width}px / ${panel}`);
      if (width === 1920) assert.ok(bounds.width > 1400, "wide windows use the available width");
      if (panel === "panel-repo") continue;
      const table = panel === "panel-main" ? "#status-table" : "#projects-table";
      const scroll = await evaluate(`(() => {
        const table = document.querySelector(${JSON.stringify(table)});
        const wrap = table.closest('.table-wrap');
        const right = wrap.getBoundingClientRect().right;
        const overflows = wrap.scrollWidth > wrap.clientWidth;
        wrap.scrollLeft = wrap.scrollWidth;
        const last = table.querySelector('tr').lastElementChild.getBoundingClientRect();
        const result = { overflows, lastColumnVisible: last.left >= wrap.getBoundingClientRect().left && last.right <= right + 1 };
        wrap.scrollLeft = 0;
        return result;
      })()`);
      assert.equal(scroll.overflows, true, `wide table scrolls internally at ${width}px / ${panel}`);
      assert.equal(scroll.lastColumnVisible, true, `last column remains reachable at ${width}px / ${panel}`);
      if (panel === "panel-config") {
        assert.equal(await evaluate("[elements.submitProjectBtn, elements.checkUpdateBtn, elements.installUpdateBtn].every((button) => button.getBoundingClientRect().right <= document.documentElement.clientWidth - 16)"), true);
        if (width === 1280 && process.env.MONITOR_UI_SCREENSHOTS === "1") {
          await evaluate("window.scrollTo(0, 0)");
          await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
          await fs.writeFile(path.join(userData, "configuration-layout.png"), (await window.webContents.capturePage()).toPNG());
        }
      }
    }
  }
  await evaluate("renderState(window.layoutSnapshot); delete window.layoutSnapshot");

  stage = "narrow layout";
  await window.setSize(760, 760);
  await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.table-wrap')).overflowX"), "auto");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#add-project-form')).gridTemplateColumns.split(' ').length"), 1);
  await evaluate("activateAppTab('panel-config')");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  await evaluate("activateAppTab('panel-main')");
  assert.equal(await evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"), true);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-list')).flexWrap"), "nowrap");
  assert.equal(await evaluate("[...document.querySelector('#status-table .job-list').children].every((chip, _, chips) => chip.offsetTop === chips[0].offsetTop)"), true);
  if (process.env.MONITOR_UI_SCREENSHOTS === "1") {
    stage = "screenshots";
    window.setSize(1280, 900);
    window.showInactive();
    await evaluate("activateAppTab('panel-config')");
    await evaluate("elements.updateSource.scrollIntoView({ block: 'center' })");
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await fs.writeFile(path.join(userData, "configuration.png"), (await window.webContents.capturePage()).toPNG());
    await evaluate("activateAppTab('panel-main')");
    await evaluate("window.scrollTo(0, 0)");
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await fs.writeFile(path.join(userData, "dashboard.png"), (await window.webContents.capturePage()).toPNG());
  }

  // Clear a token without returning it in any config mutation response.
  stage = "safe config mutations";
  const safe = await evaluate(`window.monitorApi.saveConnection({
    id: 'github', name: 'GitHub', provider: 'github', apiBaseUrl: 'https://api.github.com', clearToken: true, envToken: ''
  })`);
  assert.equal(safe.connections.find((connection) => connection.id === "github").hasSavedToken, false);
  assert.equal(JSON.stringify(safe).includes("fake-"), false);
  await evaluate(`(async () => {
    elements.projectConnection.value = 'github';
    elements.projectConnection.dispatchEvent(new Event('change'));
    await loadRepositories();
  })()`);
  assert.equal(await evaluate("elements.repositoryListStatus.textContent.includes('public repositories only')"), true);
  assert.deepEqual(errors, []);
  console.log(`Electron smoke passed: dashboard and macOS tray dropdown, persisted detailed/circle/count/off job modes, six circle colors/symbols, allowed failures, reduced-motion animation, accessible safe links, tray IPC isolation/Escape/toggle, layout at 340–1920px, GitHub updates, provider icons and scoped controls.\nIsolated test data: ${userData}`);
}

run().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  app.exit(1);
});
