const test = require("node:test");
const assert = require("node:assert/strict");
const github = require("../src/lib/github");
const gitlab = require("../src/lib/gitlab");
const { collectStatuses } = require("../src/lib/monitor");
const { normalizeConfig } = require("../src/lib/config");
const { monitorEntryKey } = require("../src/lib/presentation");
const { repositoryContext } = require("../src/lib/providers");

function mockFetch(t, fn) {
  const original = global.fetch;
  global.fetch = fn;
  t.after(() => { global.fetch = original; });
}

function json(data, status = 200) {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

test("connections to the same host can use different keys without sharing repository identity", () => {
  const config = normalizeConfig({
    connections: ["one", "two"].map((id) => ({
      id, provider: "gitlab", apiBaseUrl: "https://same.example", token: `token-${id}`
    }))
  });
  assert.equal(repositoryContext(config, { connectionId: "one", id: "42" }).options.token, "token-one");
  assert.equal(repositoryContext(config, { connectionId: "two", id: "42" }).options.token, "token-two");
});

test("GitHub Actions status/conclusion mapping", () => {
  for (const [status, expected] of [["in_progress", "running"], ["queued", "pending"], ["waiting", "waiting_for_resource"], ["requested", "created"]]) {
    assert.equal(github.runStatus({ status }), expected);
  }
  for (const [conclusion, expected] of [["success", "success"], ["failure", "failed"], ["cancelled", "canceled"], ["timed_out", "failed"], ["action_required", "manual"], ["neutral", "skipped"], [null, "unknown"]]) {
    assert.equal(github.runStatus({ status: "completed", conclusion }), expected);
  }
});

test("GitHub run requests encode branches, authorize correctly, normalize runs and handle no runs", async (t) => {
  const calls = [];
  mockFetch(t, (url, options) => {
    calls.push({ url: new URL(url), options });
    return Promise.resolve(json({ workflow_runs: calls.length === 1 ? [{
      id: 10, head_branch: "feature/a", status: "completed", conclusion: "success",
      html_url: "https://github.com/org/repo/actions/runs/10", updated_at: "2026-12-18T10:00:00Z"
    }] : [] }));
  });
  const options = { apiBaseUrl: "https://api.github.com", projectId: "org/repo", token: "test-gh-token", branch: "feature/a&b" };
  const run = await github.fetchLatestPipeline(options);
  assert.equal(calls[0].url.searchParams.get("branch"), "feature/a&b");
  assert.equal(calls[0].options.headers.Authorization, "Bearer test-gh-token");
  assert.equal(calls[0].options.redirect, "error");
  assert.equal(run.status, "success");
  assert.equal(run.ref, "feature/a");
  assert.equal(await github.fetchLatestPipeline({ ...options, branch: "" }), null);
  assert.equal(calls[1].url.searchParams.has("branch"), false);
  await assert.rejects(github.fetchLatestPipeline({ ...options, projectId: "../repo" }), /owner\/repository/);
});

test("GitHub Enterprise metadata and paginated branches use the configured server", async (t) => {
  mockFetch(t, async (url) => {
    assert.ok(url.startsWith("https://ghe.example/api/v3/repos/org/repo"));
    if (!url.includes("/branches?")) return json({ full_name: "org/repo", name: "repo", owner: { avatar_url: "https://ghe.example/avatar.png" } });
    const page = Number(new URL(url).searchParams.get("page"));
    return json(page === 1 ? Array.from({ length: 100 }, (_, i) => ({ name: `b-${i}`, commit: { sha: `${i}` } })) : [{ name: "main" }]);
  });
  const options = { apiBaseUrl: "https://ghe.example/api/v3", projectId: "org/repo" };
  const details = await github.fetchProjectDetails(options);
  assert.equal(details.shortName, "repo");
  assert.equal(details.avatarUrl, "");
  assert.equal((await github.fetchProjectBranches(options)).length, 101);
});

test("GitHub public account discovery is paginated, owner-scoped and returns only safe repository fields", async (t) => {
  const calls = [];
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    calls.push(url);
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, "error");
    if (url.pathname === "/users/Y0daman") return json({ type: "User" });
    assert.equal(url.pathname, "/users/Y0daman/repos");
    assert.equal(url.searchParams.get("type"), "owner");
    assert.equal(url.searchParams.get("per_page"), "100");
    return json(url.searchParams.get("page") === "1"
      ? Array.from({ length: 100 }, (_, index) => ({ id: index + 1, name: `repo-${index}`, full_name: `Y0daman/repo-${index}`, default_branch: "trunk" }))
      : [{ id: 101, name: "last", full_name: "Y0daman/last", private: true, archived: true, token: "not-returned" },
        { id: 102, full_name: "someone-else/exclude" }]);
  });
  const repos = await github.fetchRepositories({ apiBaseUrl: "https://api.github.com", owner: "Y0daman" });
  assert.equal(repos.length, 101);
  assert.equal(repos.find((repo) => repo.id === "Y0daman/repo-0").defaultBranch, "trunk");
  assert.equal(repos.find((repo) => repo.id === "Y0daman/last").private, true);
  assert.equal(repos.find((repo) => repo.id === "Y0daman/last").archived, true);
  assert.equal(JSON.stringify(repos).includes("not-returned"), false);
  assert.equal(calls.length, 3);
});

test("GitHub own-account discovery uses authenticated /user/repos for private repositories", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers.Authorization, "Bearer own-token");
    if (url.pathname === "/users/Y0daman") return json({ type: "User" });
    if (url.pathname === "/user") return json({ login: "y0daman" });
    assert.equal(url.pathname, "/user/repos");
    assert.equal(url.searchParams.get("visibility"), "all");
    assert.equal(url.searchParams.get("affiliation"), "owner");
    return json([{ id: 1, full_name: "Y0daman/private-repo", private: true }]);
  });
  const repos = await github.fetchRepositories({ apiBaseUrl: "https://api.github.com", owner: "Y0daman", token: "own-token" });
  assert.equal(repos[0].private, true);
});

test("GitHub organization discovery uses the configured Enterprise API and key", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(url.origin, "https://enterprise.example");
    assert.equal(options.headers.Authorization, "Bearer enterprise-token");
    if (url.pathname === "/api/v3/users/team") return json({ type: "Organization" });
    assert.equal(url.pathname, "/api/v3/orgs/team/repos");
    assert.equal(url.searchParams.get("type"), "all");
    return json([{ id: 42, full_name: "team/private", private: true }]);
  });
  const repos = await github.fetchRepositories({ apiBaseUrl: "https://enterprise.example/api/v3", owner: "team", token: "enterprise-token" });
  assert.equal(repos[0].id, "team/private");
});

test("GitHub account-less discovery lists all repositories accessible to the token", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/user/repos");
    assert.equal(options.headers.Authorization, "Bearer this-connection-only");
    assert.equal(url.searchParams.get("affiliation"), "owner,collaborator,organization_member");
    return json([{ id: 1, full_name: "me/one" }, { id: 2, full_name: "team/two" }]);
  });
  const repos = await github.fetchRepositories({ apiBaseUrl: "https://api.github.com", token: "this-connection-only" });
  assert.equal(repos.length, 2);
});

test("GitHub other-user discovery stays scoped to that user's public repositories", async (t) => {
  mockFetch(t, async (input) => {
    const url = new URL(input);
    if (url.pathname === "/users/another") return json({ type: "User" });
    if (url.pathname === "/user") return json({ login: "me" });
    assert.equal(url.pathname, "/users/another/repos");
    return json([]);
  });
  assert.deepEqual(await github.fetchRepositories({ apiBaseUrl: "https://api.github.com", owner: "another", token: "my-token" }), []);
});

test("GitHub discovery validates accounts and handles missing settings, malformed data and API errors", async (t) => {
  let calls = 0;
  mockFetch(t, async () => { calls += 1; return json({ token: "do-not-echo" }, 403); });
  await assert.rejects(github.fetchRepositories({ apiBaseUrl: "https://api.github.com" }), /Set a GitHub account/);
  await assert.rejects(github.fetchRepositories({ apiBaseUrl: "https://api.github.com", owner: "../bad" }), /username or organization/);
  assert.equal(calls, 0);
  await assert.rejects(github.fetchRepositories({ apiBaseUrl: "https://api.github.com", token: "secret" }),
    (error) => error.message.includes("403") && !error.message.includes("do-not-echo"));
  global.fetch = async () => json({ unexpected: "object" });
  await assert.rejects(github.fetchRepositories({ apiBaseUrl: "https://api.github.com", token: "secret" }), /Invalid repository list/);
});

test("discovery follows Link pagination even when a filtered page is short, and reports public-only mode", async (t) => {
  mockFetch(t, async (input) => {
    const url = new URL(input);
    if (url.pathname === "/users/Y0daman") return json({ type: "User" });
    const page = Number(url.searchParams.get("page"));
    return new Response(JSON.stringify([{ id: page, full_name: `Y0daman/repo-${page}` }]), {
      headers: page === 1 ? { link: '<https://api.github.com/users/Y0daman/repos?page=2>; rel="next"' } : {}
    });
  });
  const listing = await github.fetchRepositoryListing({ apiBaseUrl: "https://api.github.com", owner: "Y0daman" });
  assert.equal(listing.repositories.length, 2);
  assert.equal(listing.authenticated, false);
  assert.match(listing.warnings[0], /only public repositories/);
  assert.match(listing.warnings[0], /GITHUB_TOKEN/);
});

test("GitHub asset discovery supports default branches and nested assets without using owner avatars", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers.Authorization, "Bearer key");
    if (url.pathname.endsWith("/contents/assets")) return json({}, 404);
    assert.ok(url.pathname.endsWith("/git/trees/trunk"));
    return json({ tree: [{ type: "blob", path: "src/assets/app-icon.png" }, { type: "blob", path: "docs/icon.png" }] });
  });
  const assets = await github.fetchIconAssets({ apiBaseUrl: "https://api.github.com", projectId: "owner/repo", token: "key", defaultBranch: "trunk" });
  assert.equal(assets.length, 1);
  assert.equal(assets[0].path, "src/assets/app-icon.png");
  assert.equal(new URL(assets[0].url).searchParams.get("ref"), "trunk");
  assert.equal(assets[0].accept, "application/vnd.github.raw+json");
});

test("GitLab asset discovery is authenticated, paginated and produces encoded raw-file URLs", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(options.headers["PRIVATE-TOKEN"], "gl-key");
    assert.ok(url.pathname.includes("/projects/group%2Frepo/repository/tree"));
    assert.equal(url.searchParams.get("ref"), "branch/with/slash");
    const page = Number(url.searchParams.get("page"));
    return new Response(JSON.stringify([{ type: "blob", path: page === 1 ? "assets/logo.png" : "assets/icon.png" }]), {
      headers: { "content-type": "application/json", "x-next-page": page === 1 ? "2" : "" }
    });
  });
  const assets = await gitlab.fetchIconAssets({ apiBaseUrl: "https://gitlab.example/api/v4", projectId: "group/repo", token: "gl-key", defaultBranch: "branch/with/slash" });
  assert.equal(assets[0].path, "assets/icon.png");
  assert.ok(assets[0].url.includes("/files/assets%2Ficon.png/raw"));
});

test("GitLab asset discovery searches nested assets and degrades safely on missing contents permission", async (t) => {
  mockFetch(t, async (input) => {
    const url = new URL(input);
    if (url.searchParams.get("path") === "assets") return json({}, 404);
    assert.equal(url.searchParams.get("recursive"), "true");
    return json([{ type: "blob", path: "client/assets/producticon.png" }]);
  });
  const options = { apiBaseUrl: "https://gitlab.example/api/v4", projectId: "42" };
  assert.equal((await gitlab.fetchIconAssets(options))[0].path, "client/assets/producticon.png");
  global.fetch = async () => json({}, 403);
  assert.deepEqual(await gitlab.fetchIconAssets(options), []);
});
test("GitHub graph pagination keeps page size stable and normalizes parents", async (t) => {
  mockFetch(t, async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname.endsWith("/branches")) return json([]);
    assert.equal(parsed.searchParams.get("per_page"), "100");
    assert.equal(parsed.searchParams.get("sha"), "feature/a");
    const page = Number(parsed.searchParams.get("page"));
    return json(Array.from({ length: 100 }, (_, i) => ({
      sha: String((page - 1) * 100 + i), commit: { message: "title\nbody", author: { name: "Author" } }, parents: [{ sha: "parent" }]
    })));
  });
  const graph = await github.fetchCommitGraph({ apiBaseUrl: "https://api.github.com", projectId: "org/repo", branch: "feature/a", limit: 160 });
  assert.equal(graph.commits.length, 160);
  assert.equal(new Set(graph.commits.map((commit) => commit.id)).size, 160);
  assert.deepEqual(graph.commits[0].parentIds, ["parent"]);
});

test("GitLab returns repository names and avatars and safely encodes paths", async (t) => {
  mockFetch(t, async (url, options) => {
    assert.ok(url.includes("/projects/group%2Frepo"));
    assert.equal(options.headers["PRIVATE-TOKEN"], "test-gl-token");
    assert.equal(options.redirect, "error");
    return json({ id: 42, name: "Repo", name_with_namespace: "Group / Repo", path_with_namespace: "group/repo", avatar_url: "/avatar.png" });
  });
  const details = await gitlab.fetchProjectDetails({ apiBaseUrl: "https://gitlab.example/api/v4", projectId: "group/repo", token: "test-gl-token" });
  assert.equal(details.shortName, "Repo");
  assert.equal(details.avatarUrl, "/avatar.png");
});

test("API error responses do not echo server response bodies or tokens", async (t) => {
  mockFetch(t, async () => json({ token: "do-not-echo" }, 403));
  for (const provider of [github, gitlab]) {
    await assert.rejects(provider.fetchProjectDetails({ apiBaseUrl: "https://api.example", projectId: "org/repo" }),
      (error) => error.message.includes("403") && !error.message.includes("do-not-echo"));
  }
});

test("mixed GitLab/GitHub polling routes credentials per repository and isolates errors and pauses", async (t) => {
  let config = normalizeConfig({
    connections: [
      { id: "gl1", name: "Work", provider: "gitlab", apiBaseUrl: "https://gl1.example", token: "token-one" },
      { id: "gl2", name: "Other", provider: "gitlab", apiBaseUrl: "https://gl2.example", token: "token-two" },
      { id: "gh", name: "GitHub", provider: "github", apiBaseUrl: "https://api.github.com", token: "token-gh" }
    ],
    projects: [
      { id: "42", connectionId: "gl1", branches: ["latest", "paused"] },
      { id: "42", connectionId: "gl2", branches: ["main"] },
      { id: "org/repo", connectionId: "gh", branches: ["main"] }
    ]
  });
  config.ui.pausedEntries = [monitorEntryKey(config.projects[0], "paused")];
  config = normalizeConfig(config);
  mockFetch(t, async (url, options) => {
    const parsed = new URL(url);
    if (parsed.hostname === "api.github.com") {
      assert.equal(options.headers.Authorization, "Bearer token-gh");
      if (parsed.pathname.endsWith("/runs")) return json({ workflow_runs: [{ id: 3, status: "in_progress", head_branch: "main" }] });
      return json({ name: "repo", full_name: "org/repo" });
    }
    assert.equal(options.headers["PRIVATE-TOKEN"], parsed.hostname === "gl1.example" ? "token-one" : "token-two");
    if (parsed.pathname.endsWith("/pipelines")) {
      assert.notEqual(parsed.searchParams.get("ref"), "paused");
      if (parsed.hostname === "gl2.example") return json({}, 401);
      assert.equal(parsed.searchParams.has("ref"), false);
      return json([{ id: 1, ref: "dev", status: "success" }]);
    }
    return json({ name: "Repo", name_with_namespace: `${parsed.hostname} / Repo` });
  });
  const entries = await collectStatuses(config);
  assert.equal(entries.length, 4);
  assert.equal(entries.find((entry) => entry.branch === "latest").branchDisplay, "latest -> dev");
  assert.equal(entries.find((entry) => entry.branch === "paused").pipelineStatus, "paused");
  assert.match(entries.find((entry) => entry.connectionId === "gl2").error, /401/);
  assert.equal(entries.find((entry) => entry.connectionId === "gh").isOngoing, true);
});
