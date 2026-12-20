const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const { projectName, trayLabel, monitorEntryKey, jobPresentation, jobProgress, safeHttpUrl } = require("../src/lib/presentation");
const { fetchRepositoryIcon, resolveRepositoryIcon, MAX_IMAGE_BYTES } = require("../src/lib/repository-icons");
const { rankIconPaths } = require("../src/lib/icon-assets");
const png = fs.readFileSync(require.resolve("../src/assets/github.png"));
const connection = { provider: "gitlab", apiBaseUrl: "https://work.example/api/v4" };

function mockFetch(t, fn) {
  const original = global.fetch;
  global.fetch = fn;
  t.after(() => { global.fetch = original; });
}

test("full/short names preserve ID, branch, status and ongoing marker in tray", () => {
  const entry = { connectionId: "work", projectId: "42", projectName: "Group / Tools / Repo", shortName: "Repo", branch: "latest", branchDisplay: "latest -> dev", pipelineStatus: "running", isOngoing: true };
  assert.equal(projectName(entry, true), "Group / Tools / Repo");
  assert.equal(projectName(entry, false), "Repo");
  assert.equal(trayLabel(entry, false, "🟡"), "🟡 Repo (42) [latest -> dev] - running (ongoing)");
  assert.match(trayLabel(entry, true, "🟡"), /Group \/ Tools \/ Repo/);
  assert.equal(projectName({ name: "group / fallback" }, false), "fallback");
  assert.match(trayLabel({ ...entry, projectId: "group/repo", repositoryId: "42" }, false, "🟡"), /Repo \(42\)/);
  assert.notEqual(monitorEntryKey({ connectionId: "a", id: "42" }, "dev::branch"), monitorEntryKey({ connectionId: "b", id: "42" }, "dev::branch"));
});

test("job bubbles have stable accessible symbols for success, ongoing, failed, skipped and unknown states", () => {
  assert.deepEqual(jobPresentation("success"), { light: "green", symbol: "✓" });
  assert.equal(jobPresentation("running").light, "yellow");
  assert.equal(jobPresentation("pending").light, "yellow");
  assert.equal(jobPresentation("manual").light, "yellow");
  assert.equal(jobPresentation("scheduled").light, "yellow");
  assert.equal(jobPresentation("failed").light, "red");
  assert.equal(jobPresentation("skipped").light, "gray");
  assert.equal(jobPresentation("future-api-state").symbol, "?");
});

test("simple circles distinguish success, failures, waiting, inactive and animated ongoing jobs", () => {
  const circles = { circles: true };
  assert.deepEqual(jobPresentation("success", circles), { light: "green", symbol: "✓", animated: false });
  assert.deepEqual(jobPresentation("failed", circles), { light: "red", symbol: "X", animated: false });
  assert.deepEqual(jobPresentation("canceled", circles), { light: "red", symbol: "X", animated: false });
  for (const status of ["running", "canceling"]) {
    assert.deepEqual(jobPresentation(status, circles), { light: "blue", symbol: "−", animated: true });
  }
  for (const status of ["pending", "created", "preparing", "waiting", "waiting_for_resource", "scheduled"]) {
    assert.deepEqual(jobPresentation(status, circles), { light: "white", symbol: "−", animated: false });
  }
  for (const status of ["manual", "skipped"]) {
    assert.deepEqual(jobPresentation(status, circles), { light: "gray", symbol: "−", animated: false });
  }
  assert.deepEqual(jobPresentation("future-api-state", circles), { light: "gray", symbol: "?", animated: false });
});

test("yellow circles mean failed but explicitly allowed, never waiting or a successful optional job", () => {
  assert.deepEqual(jobPresentation("failed", { circles: true, allowFailure: true }), { light: "yellow", symbol: "X", animated: false });
  for (const [status, light] of [["success", "green"], ["pending", "white"], ["manual", "gray"], ["running", "blue"], ["canceled", "red"]]) {
    assert.equal(jobPresentation(status, { circles: true, allowFailure: true }).light, light);
  }
  // The existing informative-bubble appearance remains unchanged.
  assert.deepEqual(jobPresentation("running", { allowFailure: true }), { light: "yellow", symbol: "●" });
});

test("job links only accept credential-free HTTP(S) URLs", () => {
  assert.equal(safeHttpUrl("https://github.com/org/repo/actions/runs/1/job/2"), "https://github.com/org/repo/actions/runs/1/job/2");
  for (const url of ["javascript:alert(1)", "file:///tmp/test", "https://token:password@example.com", "not a URL"]) {
    assert.equal(safeHttpUrl(url), "");
  }
});

test("X/TOT counts finished jobs rather than only successes; waiting and unknown jobs stay unfinished", () => {
  assert.deepEqual(jobProgress(), { completed: 0, total: 0 });
  const jobs = [
    { status: "success", completed: true },
    { status: "failed", completed: true },
    { status: "canceled", completed: true },
    { status: "skipped", completed: true },
    { status: "manual", rawStatus: "action_required", completed: true },
    { status: "manual", completed: false },
    { status: "pending", completed: false },
    { status: "running", completed: false },
    { status: "unknown", completed: false }
  ];
  assert.deepEqual(jobProgress(jobs), { completed: 5, total: 9 });
});

test("signed CDN avatar redirects work with octet-stream and never receive API credentials", async (t) => {
  const calls = [];
  mockFetch(t, async (url, options) => {
    calls.push({ url, options });
    if (new URL(url).hostname === "work.example") return new Response(null, { status: 302, headers: { location: "https://uploads.example/image?signature=test" } });
    return new Response(png, { headers: { "content-type": "application/octet-stream" } });
  });
  assert.match(await fetchRepositoryIcon("/projects/42/avatar", connection, "test-secret"), /^data:image\/png;base64,/);
  assert.equal(calls[0].options.headers["PRIVATE-TOKEN"], "test-secret");
  assert.equal(calls[0].options.redirect, "manual");
  assert.equal(calls[1].options.headers["PRIVATE-TOKEN"], undefined);
  assert.equal(calls[1].options.headers.Authorization, undefined);
});

test("redirects cannot downgrade HTTPS, loop forever, or regain credentials after leaving the API origin", async (t) => {
  let calls = 0;
  mockFetch(t, async (_url, options) => {
    calls += 1;
    if (calls === 1) return new Response(null, { status: 302, headers: { location: "https://uploads.example/image" } });
    if (calls === 2) return new Response(null, { status: 302, headers: { location: "https://work.example/final" } });
    assert.equal(options.headers["PRIVATE-TOKEN"], undefined);
    return new Response(png);
  });
  assert.match(await fetchRepositoryIcon("/avatar", connection, "secret"), /^data:image\/png/);
  global.fetch = async () => new Response(null, { status: 302, headers: { location: "http://uploads.example/image" } });
  assert.equal(await fetchRepositoryIcon("/avatar", connection, "secret"), "");
  calls = 0;
  global.fetch = async () => {
    calls += 1;
    return new Response(null, { status: 302, headers: { location: "/loop" } });
  };
  assert.equal(await fetchRepositoryIcon("/avatar", connection, "secret"), "");
  assert.equal(calls, 5);
});

test("image loading rejects untrusted starting URLs, forged content types, HTML and oversized responses", async (t) => {
  let calls = 0;
  mockFetch(t, async () => { calls += 1; return new Response("not-an-image", { headers: { "content-type": "image/png" } }); });
  for (const url of ["https://unrelated.example/avatar", "file:///etc/passwd", "https://user:password@work.example/avatar"]) {
    assert.equal(await fetchRepositoryIcon(url, connection, "secret"), "");
  }
  assert.equal(calls, 0);
  assert.equal(await fetchRepositoryIcon("/avatar", connection, "secret"), "");
  global.fetch = async () => new Response(Buffer.alloc(MAX_IMAGE_BYTES + 1));
  assert.equal(await fetchRepositoryIcon("/avatar", connection, "secret"), "");
});

test("asset paths prioritize root icon.png and reject unrelated files and traversal", () => {
  assert.deepEqual(rankIconPaths(["src/assets/app-icon.png", "assets/logo.png", "assets/app-icon.png", "assets/icon.png", "../assets/icon.png", "assets/nested/icon.png", "docs/icon.png"]),
    ["assets/icon.png", "assets/app-icon.png", "src/assets/app-icon.png"]);
});

test("GitLab repository avatar API has priority over asset discovery", async (t) => {
  mockFetch(t, async (url) => {
    assert.equal(url, "https://work.example/api/v4/projects/42/avatar");
    return new Response(png);
  });
  const result = await resolveRepositoryIcon({
    connection, projectId: "42", avatarUrl: "/uploads/private.png", token: "secret",
    provider: { fetchIconAssets: async () => { throw new Error("must not be called"); } }
  });
  assert.equal(result.source, "project-avatar");
  assert.match(result.dataUrl, /^data:image\/png/);
});

test("failed avatar downloads/decoding fall through to repo assets then provider logos", async (t) => {
  mockFetch(t, async (url) => url.endsWith("/good") ? new Response(png) : new Response("denied", { status: 401 }));
  const options = {
    connection, projectId: "42", avatarUrl: "/private", token: "secret", defaultBranch: "trunk",
    provider: { fetchIconAssets: async (request) => {
      assert.equal(request.defaultBranch, "trunk");
      return [{ path: "assets/icon.png", url: "https://work.example/bad" }, { path: "assets/app-icon.png", url: "https://work.example/good" }];
    } }
  };
  const result = await resolveRepositoryIcon(options);
  assert.equal(result.source, "repository-asset");
  assert.equal(result.path, "assets/app-icon.png");
  assert.equal((await resolveRepositoryIcon({ ...options, decodeImage: async () => "" })).source, "provider");
  assert.equal((await resolveRepositoryIcon({ ...options, provider: { fetchIconAssets: async () => { throw new Error("no contents permission"); } } })).source, "provider");
});

test("GitHub profile pictures are never used as repository icons; authenticated asset contents are used", async (t) => {
  mockFetch(t, async (url, options) => {
    assert.equal(url, "https://api.github.example/repos/owner/repo/contents/assets/icon.png");
    assert.equal(options.headers.Authorization, "Bearer github-test-key");
    assert.equal(options.headers.Accept, "application/vnd.github.raw+json");
    return new Response(png, { headers: { "content-type": "application/octet-stream" } });
  });
  const result = await resolveRepositoryIcon({
    connection: { provider: "github", apiBaseUrl: "https://api.github.example" }, projectId: "owner/repo",
    avatarUrl: "https://avatars.githubusercontent.com/u/1", token: "github-test-key",
    provider: { fetchIconAssets: async () => [{ path: "assets/icon.png", url: "https://api.github.example/repos/owner/repo/contents/assets/icon.png", accept: "application/vnd.github.raw+json" }] }
  });
  assert.equal(result.source, "repository-asset");
});
