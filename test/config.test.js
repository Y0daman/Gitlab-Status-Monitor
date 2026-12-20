const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeConfig, normalizeApiBaseUrl, resolveToken, resolveConnectionTokenInfo, sanitizeConfigForRenderer, DEFAULT_CONFIG } = require("../src/lib/config");
const { projectKey, monitorEntryKey } = require("../src/lib/presentation");
const { saveConnection, removeConnection, changeProject } = require("../src/lib/config-actions");

test("normalizeConfig keeps defaults", () => {
  const cfg = normalizeConfig({});
  assert.equal(cfg.pollIntervalSec, DEFAULT_CONFIG.pollIntervalSec);
  assert.equal(cfg.connections[0].apiBaseUrl, DEFAULT_CONFIG.connections[0].apiBaseUrl);
  assert.equal(cfg.version, 3);
  assert.equal(cfg.ui.showFullPath, true);
  assert.equal(cfg.ui.jobDisplay, "off");
  assert.equal(cfg.ui.updateSource, "github");
  assert.equal(cfg.ui.launchOnStartup, false);
  assert.deepEqual(cfg.ui.pausedEntries, []);
  assert.equal(cfg.ui.updatePath, DEFAULT_CONFIG.ui.updatePath);
  assert.deepEqual(cfg.projects, []);
});

test("update source defaults to GitHub while retaining local paths as an explicit alternative", () => {
  const old = normalizeConfig({ ui: { updatePath: "/saved/installers" } });
  assert.equal(old.ui.updateSource, "github");
  assert.equal(old.ui.updatePath, "/saved/installers");
  for (const updateSource of ["github", "local"]) {
    const config = normalizeConfig({ ui: { updateSource } });
    assert.equal(config.ui.updateSource, updateSource);
    assert.deepEqual(normalizeConfig(JSON.parse(JSON.stringify(config))), config);
  }
  assert.equal(normalizeConfig({ ui: { updateSource: "untrusted-url" } }).ui.updateSource, "github");
});
test("job display accepts off/detailed bubbles/circles/count and defaults old or invalid preferences to off", () => {
  for (const jobDisplay of ["off", "bubbles", "circles", "count"]) {
    const config = normalizeConfig({ ui: { jobDisplay } });
    assert.equal(config.ui.jobDisplay, jobDisplay);
    assert.equal(sanitizeConfigForRenderer(config).ui.jobDisplay, jobDisplay);
    assert.deepEqual(normalizeConfig(JSON.parse(JSON.stringify(config))), config);
  }
  for (const jobDisplay of [undefined, null, "", "invalid", true, 1, {}, ["bubbles"]]) {
    assert.equal(normalizeConfig({ ui: { jobDisplay } }).ui.jobDisplay, "off");
  }
  assert.equal(normalizeConfig({ version: 2, ui: { showFullPath: false } }).ui.jobDisplay, "off");
});

test("normalizeConfig normalizes projects and branches", () => {
  const cfg = normalizeConfig({
    projects: [
      { id: " 123 ", branches: [" main ", "develop"] },
      { id: "", branches: ["main"] }
    ]
  });

  assert.equal(cfg.projects.length, 1);
  assert.equal(cfg.projects[0].id, "123");
  assert.equal(cfg.projects[0].connectionId, "default");
  assert.deepEqual(cfg.projects[0].branches, ["main", "develop"]);
});

test("resolveToken picks config token first", () => {
  const token = resolveToken(
    { gitlab: { token: "abc" } },
    { TOKEN: "env-token", GITLAB_TOKEN: "fallback" }
  );
  assert.equal(token, "abc");
});

test("resolveToken falls back to TOKEN env", () => {
  const token = resolveToken(
    { gitlab: { token: "" } },
    { TOKEN: "env-token", GITLAB_TOKEN: "fallback" }
  );
  assert.equal(token, "env-token");
});

test("normalizeApiBaseUrl appends /api/v4 when missing", () => {
  assert.equal(normalizeApiBaseUrl("https://gitlab.com"), "https://gitlab.com/api/v4");
});

test("normalizeApiBaseUrl keeps existing api path", () => {
  assert.equal(normalizeApiBaseUrl("https://gitlab.example.com/custom/api/v4/"), "https://gitlab.example.com/custom/api/v4");
});

test("migrates legacy server, credentials, projects and paused branches idempotently", () => {
  const cfg = normalizeConfig({
    gitlab: { apiBaseUrl: "https://work.example/gitlab", token: "test-legacy-token" },
    projects: [{ id: 123, name: "Group / Repo", branches: ["main", "main", "dev"] }],
    ui: { expandedTray: true, pausedEntries: ["123::dev", "missing::main"] }
  });
  assert.equal(cfg.connections[0].apiBaseUrl, "https://work.example/gitlab/api/v4");
  assert.equal(resolveToken(cfg, {}), "test-legacy-token");
  assert.equal(cfg.ui.expandedTray, true);
  assert.deepEqual(cfg.ui.pausedEntries, [monitorEntryKey(cfg.projects[0], "dev")]);
  assert.deepEqual(normalizeConfig(cfg), cfg);
  assert.equal("gitlab" in cfg, false);
});

test("normalizes GitHub cloud and Enterprise URLs and rejects embedded credentials", () => {
  assert.equal(normalizeApiBaseUrl("https://github.com", "github"), "https://api.github.com");
  assert.equal(normalizeApiBaseUrl("https://ghe.example", "github"), "https://ghe.example/api/v3");
  assert.equal(normalizeApiBaseUrl("https://ghe.example/custom/api/v3/", "github"), "https://ghe.example/custom/api/v3");
  for (const url of ["file:///tmp", "https://user:password@example.com", "https://host.example?token=secret"]) {
    assert.throws(() => normalizeApiBaseUrl(url));
  }
});

test("additional connections never inherit the default connection's environment credentials", () => {
  const env = { TOKEN: "legacy", GITLAB_TOKEN: "legacy-fallback", GITHUB_TOKEN: "gh", WORK_TOKEN: "work" };
  assert.equal(resolveConnectionTokenInfo({ id: "work", provider: "gitlab", token: "" }, env).token, "");
  assert.equal(resolveConnectionTokenInfo({ id: "gh", provider: "github", envToken: "GITHUB_TOKEN" }, env).token, "gh");
  assert.equal(resolveConnectionTokenInfo({ id: "work", provider: "gitlab", envToken: "WORK_TOKEN", token: "saved" }, env).token, "saved");
  assert.equal(resolveConnectionTokenInfo({ id: "default", provider: "gitlab", envToken: "TOKEN" }, { GITLAB_TOKEN: "fallback" }).token, "fallback");
});

function twoConnections() {
  return normalizeConfig({
    connections: [
      { id: "one", name: "One", provider: "gitlab", apiBaseUrl: "https://one.example", token: "one-secret" },
      { id: "two", name: "Two", provider: "gitlab", apiBaseUrl: "https://two.example", token: "two-secret" }
    ],
    projects: [
      { connectionId: "one", id: "42", branches: ["main", "dev"] },
      { connectionId: "two", id: "42", branches: ["main", "dev"] }
    ]
  });
}

test("same project ID on different instances has isolated pause, branch and remove actions", () => {
  let cfg = twoConnections();
  assert.notEqual(projectKey(cfg.projects[0]), projectKey(cfg.projects[1]));
  cfg = changeProject(cfg, "pause", { ...cfg.projects[0], branch: "dev", paused: true });
  assert.deepEqual(cfg.ui.pausedEntries, [monitorEntryKey(cfg.projects[0], "dev")]);
  cfg = changeProject(cfg, "branches", { ...cfg.projects[1], branches: ["release"] });
  assert.deepEqual(cfg.projects[0].branches, ["main", "dev"]);
  cfg = changeProject(cfg, "remove", cfg.projects[1]);
  assert.equal(cfg.projects.length, 1);
  assert.equal(cfg.ui.pausedEntries.length, 1);
  cfg = changeProject(cfg, "branches", { ...cfg.projects[0], branches: ["main"] });
  assert.deepEqual(cfg.ui.pausedEntries, []);
});

test("connection edits preserve blank tokens only on the same server and support clearing", () => {
  let cfg = twoConnections();
  cfg = saveConnection(cfg, { ...cfg.connections[0], token: "" });
  assert.equal(cfg.connections[0].token, "one-secret");
  cfg = saveConnection(cfg, { ...cfg.connections[0], apiBaseUrl: "https://new.example", token: "" });
  assert.equal(cfg.connections[0].token, "");
  cfg = saveConnection(cfg, { ...cfg.connections[1], clearToken: true });
  assert.equal(cfg.connections[1].token, "");
  assert.throws(() => removeConnection(cfg, "one"), /repositories first/);
  assert.throws(() => saveConnection(cfg, { ...cfg.connections[0], provider: "github" }), /Remove repositories/);
});

test("renderer config contains token presence/source but never token values", () => {
  const cfg = twoConnections();
  const safe = sanitizeConfigForRenderer(cfg);
  assert.equal(safe.connections[0].hasSavedToken, true);
  assert.equal(safe.connections[0].tokenSource, "config");
  const text = JSON.stringify(safe);
  assert.equal(text.includes("one-secret"), false);
  assert.equal(text.includes("two-secret"), false);
  assert.equal("token" in safe.connections[0], false);
});

test("GitHub account is distinct from the display name and survives edits and normalization", () => {
  let cfg = normalizeConfig({
    connections: [{ id: "gh", name: "Personal GitHub", provider: "github", owner: " @Y0daman ", token: "test-token" }]
  });
  assert.equal(cfg.connections[0].owner, "Y0daman");
  cfg = saveConnection(cfg, { ...cfg.connections[0], owner: undefined, name: "Anything I like", token: "" });
  assert.equal(cfg.connections[0].owner, "Y0daman");
  assert.equal(cfg.connections[0].name, "Anything I like");
  assert.equal(cfg.connections[0].token, "test-token");
  assert.deepEqual(normalizeConfig(cfg), cfg);
  assert.equal(sanitizeConfigForRenderer(cfg).connections[0].owner, "Y0daman");
  assert.equal(normalizeConfig({}).connections[0].owner, "");
  for (const owner of ["https://github.com/Y0daman", "owner/repo", "../user", "bad name"]) {
    assert.throws(() => normalizeConfig({ connections: [{ ...cfg.connections[0], owner }] }), /username or organization/);
  }
});

test("standard provider environment names migrate once; explicit v3 opt-out is preserved", () => {
  const connections = [
    { id: "gl", provider: "gitlab", envToken: "", token: "" },
    { id: "gh", provider: "github", envToken: "", token: "" }
  ];
  const migrated = normalizeConfig({ version: 2, connections });
  assert.equal(migrated.connections[0].envToken, "TOKEN");
  assert.equal(migrated.connections[1].envToken, "GITHUB_TOKEN");
  assert.equal(resolveConnectionTokenInfo(migrated.connections[0], { TOKEN: "gl", GITHUB_TOKEN: "gh" }).token, "gl");
  assert.equal(resolveConnectionTokenInfo(migrated.connections[1], { TOKEN: "gl", GITHUB_TOKEN: "gh" }).token, "gh");
  assert.equal(normalizeConfig({ version: 3, connections }).connections[1].envToken, "");
  assert.deepEqual(normalizeConfig(migrated), migrated);
});

test("credentials accidentally pasted as environment names are repaired without exposing or saving them", () => {
  const marker = "ghp_fake_test_credential";
  const cfg = normalizeConfig({ connections: [{ id: "gh", provider: "github", envToken: marker }] });
  assert.equal(cfg.connections[0].envToken, "GITHUB_TOKEN");
  assert.equal(JSON.stringify(sanitizeConfigForRenderer(cfg)).includes(marker), false);
  assert.throws(() => saveConnection(cfg, { ...cfg.connections[0], envToken: marker }), /variable NAME/);
});
test("invalid references and duplicate connections are rejected; branches are deduplicated", () => {
  const cfg = twoConnections();
  assert.throws(() => normalizeConfig({ ...cfg, connections: [cfg.connections[0], cfg.connections[0]] }), /unique/);
  assert.throws(() => normalizeConfig({ ...cfg, projects: [{ id: "42", connectionId: "missing" }] }), /unknown/);
  assert.throws(() => changeProject(cfg, "pause", { connectionId: "one", id: "42", branch: "not-monitored", paused: true }), /not monitored/);
  assert.deepEqual(normalizeConfig({ projects: [{ id: "42", branches: [" "] }] }).projects[0].branches, ["main"]);
});
