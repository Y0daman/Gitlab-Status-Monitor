// Isolated end-to-end UI/IPC test. Never loads the user's real config or credentials.
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { app, Menu, nativeImage } = require("electron");
const { normalizeConfig } = require("../src/lib/config");
const { projectKey, monitorEntryKey } = require("../src/lib/presentation");
const { createFallbackIcon } = require("../src/lib/repository-icons");

// Never let a developer's real exported credentials enter mocked API assertions.
process.env.TOKEN = "fake-env-gl-token";
process.env.GITHUB_TOKEN = "fake-gh-token";
delete process.env.GITLAB_TOKEN;

app.disableHardwareAcceleration();
let stage = "startup";
const watchdog = setTimeout(() => {
  console.error(`Electron smoke timed out during ${stage}`);
  app.exit(1);
}, 30000);
let menuTemplate = [];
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
  global.fetch = async (input, options) => {
    const url = new URL(input);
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
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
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
        { id: 11, name: "deploy", stage: "deploy", status: "manual", allow_failure: true }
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
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-list')).flexWrap"), "nowrap");
  assert.equal(await evaluate("[...document.querySelector('#status-table .job-list').children].every((chip, _, chips) => chip.offsetTop === chips[0].offsetTop)"), true);
  assert.equal(await evaluate("renderJobs({ pipelineId: 1, jobsLoaded: true, jobs: [] }).includes('No jobs yet')"), true);

  stage = "job display counts";
  await changeJobDisplay("count");
  assert.equal(await evaluate("document.querySelector('#status-table .job-count').textContent"), "4/6");
  assert.equal(await evaluate("document.querySelector('#projects-table .job-count').textContent"), "1/2");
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

  stage = "narrow layout";
  await window.setSize(760, 760);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.table-wrap')).overflowX"), "auto");
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#add-project-form')).gridTemplateColumns.split(' ').length"), 1);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('#status-table .job-list')).flexWrap"), "nowrap");
  assert.equal(await evaluate("[...document.querySelector('#status-table .job-list').children].every((chip, _, chips) => chip.offsetTop === chips[0].offsetTop)"), true);
  if (process.env.MONITOR_UI_SCREENSHOTS === "1") {
    stage = "screenshots";
    window.setSize(1280, 900);
    window.showInactive();
    await evaluate("activateAppTab('panel-config')");
    await evaluate("new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))");
    await fs.writeFile(path.join(userData, "configuration.png"), (await window.webContents.capturePage()).toPNG());
    await evaluate("activateAppTab('panel-main')");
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
  console.log(`Electron smoke passed: persisted off/bubbles/X-TOT modes, off skips job APIs, single-line bubbles/status/links, job API permission failures, provider icons, repository discovery, scoped controls, safe IPC, narrow layout.\nIsolated test data: ${userData}`);
}

run().then(() => { clearTimeout(watchdog); app.exit(0); }).catch((error) => {
  console.error(error);
  app.exit(1);
});
