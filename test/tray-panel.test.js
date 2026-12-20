const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const { createTrayPanel, panelBounds, trayPanelState } = require("../src/lib/tray-panel");
const { jobMarkup } = require("../src/lib/presentation");

test("tray panel stays inside the correct display for top/bottom/side trays, negative origins and small screens", () => {
  for (const workArea of [
    { x: 0, y: 25, width: 1440, height: 875 },
    { x: -1920, y: -1080, width: 1920, height: 1055 },
    { x: 2000, y: 40, width: 360, height: 480 }
  ]) {
    for (const anchor of [
      { x: workArea.x, y: workArea.y - 25, width: 24, height: 24 },
      { x: workArea.x + workArea.width - 24, y: workArea.y - 25, width: 24, height: 24 },
      { x: workArea.x + 100, y: workArea.y + workArea.height, width: 24, height: 24 },
      { x: workArea.x - 24, y: workArea.y + 100, width: 24, height: 24 }
    ]) {
      const bounds = panelBounds(anchor, workArea);
      assert.ok(bounds.x >= workArea.x + 8);
      assert.ok(bounds.y >= workArea.y + 8);
      assert.ok(bounds.x + bounds.width <= workArea.x + workArea.width - 8);
      assert.ok(bounds.y + bounds.height <= workArea.y + workArea.height - 8);
      assert.ok(bounds.width > 0 && bounds.height > 0);
    }
  }
});

test("tray state exposes display preferences, entries and update availability but no connection configuration", () => {
  const state = trayPanelState({
    config: { connections: [{ token: "must-not-leak" }], ui: { expandedTray: true, showFullPath: false, jobDisplay: "circles", updatePath: "private" } },
    aggregate: "red", entries: [], appVersion: "1.2.3", updateOffer: { available: true, latestVersion: "1.2.4", filePath: "private" }
  });
  assert.deepEqual(state.ui, { expandedTray: true, showFullPath: false, jobDisplay: "circles" });
  assert.deepEqual(state.update, { available: true, latestVersion: "1.2.4" });
  assert.equal(JSON.stringify(state).includes("private"), false);
  assert.equal(JSON.stringify(state).includes("must-not-leak"), false);
});

function fixture() {
  let created;
  let finishLoad;
  let cursor = { x: 0, y: 300 };
  class Window extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.webContents = new EventEmitter();
      this.webContents.sent = [];
      this.webContents.setWindowOpenHandler = (handler) => { this.openHandler = handler; };
      this.webContents.isLoading = () => this.loading;
      this.webContents.send = (...args) => this.webContents.sent.push(args);
      created = this;
    }
    setVisibleOnAllWorkspaces() {}
    isDestroyed() { return Boolean(this.destroyed); }
    isVisible() { return Boolean(this.visible); }
    show() { this.visible = true; }
    hide() { this.visible = false; }
    focus() { this.focused = true; }
    destroy() { this.destroyed = true; }
    setBounds(bounds) { this.bounds = bounds; }
    loadFile(file) {
      this.file = file;
      this.loading = true;
      return new Promise((resolve) => { finishLoad = () => { this.loading = false; resolve(); }; });
    }
  }
  const panel = createTrayPanel({
    BrowserWindow: Window,
    screen: { getCursorScreenPoint: () => cursor, getDisplayMatching: () => ({ workArea: { x: 0, y: 24, width: 1000, height: 800 } }) },
    getTrayBounds: () => ({ x: 900, y: 0, width: 24, height: 24 }),
    getState: () => ({ aggregate: "green" })
  });
  return { panel, get window() { return created; }, finish: () => finishLoad(), cursor: (value) => { cursor = value; } };
}

test("panel is lazy, sandboxed, persistent, publishes live state, toggles and blocks navigation", async () => {
  const f = fixture();
  assert.equal(f.window, undefined);
  const opening = f.panel.toggle();
  assert.equal(f.window.options.show, false);
  assert.deepEqual(f.window.options.webPreferences, {
    preload: require("node:path").resolve(__dirname, "../src/tray-preload.js"),
    contextIsolation: true, nodeIntegration: false, sandbox: true
  });
  f.finish();
  await opening;
  assert.equal(f.window.isVisible(), true);
  assert.equal(f.window.focused, true);
  assert.deepEqual(f.window.webContents.sent.at(-1), ["tray:state", { aggregate: "green" }]);
  assert.deepEqual(f.window.openHandler({ url: "file:///untrusted" }), { action: "deny" });
  let prevented = false;
  f.window.webContents.emit("will-navigate", { preventDefault: () => { prevented = true; } }, "https://untrusted.test");
  assert.equal(prevented, true);
  await f.panel.toggle();
  assert.equal(f.window.isVisible(), false);
  await f.panel.toggle();
  assert.equal(f.window.isVisible(), true);
  f.panel.destroy();
  assert.equal(f.window.isDestroyed(), true);
});

test("Escape and outside blur dismiss the panel; clicking the tray after blur closes rather than reopening it", async () => {
  const f = fixture();
  const opening = f.panel.toggle();
  f.finish();
  await opening;
  f.cursor({ x: 910, y: 10 });
  f.window.emit("blur");
  assert.equal(f.window.isVisible(), true);
  await f.panel.toggle();
  assert.equal(f.window.isVisible(), false);
  await f.panel.toggle();
  f.cursor({ x: 200, y: 200 });
  f.window.emit("blur");
  assert.equal(f.window.isVisible(), false);
  await f.panel.toggle();
  let prevented = false;
  f.window.webContents.emit("before-input-event", { preventDefault: () => { prevented = true; } }, { type: "keyDown", key: "Escape" });
  assert.equal(prevented, true);
  assert.equal(f.window.isVisible(), false);
});

test("second click or shutdown while the panel loads cannot show a stale window", async () => {
  for (const cancel of ["hide", "destroy"]) {
    const f = fixture();
    const opening = f.panel.toggle();
    if (cancel === "hide") await f.panel.toggle();
    else f.panel.destroy();
    f.finish();
    await opening;
    assert.equal(f.window.isVisible(), false);
  }
});

test("shared job markup retains all four modes, explicit allowed failures and escaping without unsafe links", () => {
  const entry = { pipelineId: 1, jobsLoaded: true, jobs: [
    { name: '<img src=x onerror="bad">', status: "failed", allowFailure: true, completed: true, webUrl: "javascript:alert(1)" },
    { name: "running", status: "running", webUrl: "https://github.com/org/repo/actions/runs/1/job/2" }
  ] };
  assert.equal(jobMarkup(entry, "off"), "");
  assert.match(jobMarkup(entry, "count"), />1\/2</);
  assert.match(jobMarkup(entry, "circles"), /job-circle/);
  assert.match(jobMarkup(entry, "circles"), /job-bubble yellow job-circle/);
  assert.match(jobMarkup(entry, "circles"), /job-bubble blue job-circle is-ongoing/);
  assert.match(jobMarkup(entry, "bubbles"), /job-name/);
  assert.equal(jobMarkup(entry, "bubbles").includes("<img"), false);
  assert.equal(jobMarkup(entry, "circles").includes("javascript:"), false);
  assert.match(jobMarkup(entry, "circles"), /target="_blank" rel="noreferrer"/);
  assert.match(jobMarkup({ ...entry, jobsError: "<private error>" }, "circles"), /Jobs unavailable/);
  assert.equal(jobMarkup({ ...entry, jobsError: "<private error>" }, "circles").includes("<private error>"), false);
  assert.match(jobMarkup({ ...entry, jobs: [] }, "circles"), /No jobs yet/);
  assert.match(jobMarkup({ ...entry, isPaused: true }, "circles"), /—/);
});
