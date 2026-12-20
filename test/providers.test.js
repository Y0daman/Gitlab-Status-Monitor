const test = require("node:test");
const assert = require("node:assert/strict");
const github = require("../src/lib/github");
const gitlab = require("../src/lib/gitlab");
const { collectStatuses } = require("../src/lib/monitor");
const { normalizeConfig } = require("../src/lib/config");
const { monitorEntryKey } = require("../src/lib/presentation");
const { repositoryContext } = require("../src/lib/providers");
const { aggregateLight } = require("../src/lib/status");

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

test("GitHub job bubbles use paginated latest-attempt jobs, including matrix jobs and queued dependencies", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/repos/org/repo/actions/runs/10/jobs");
    assert.equal(url.searchParams.get("filter"), "latest");
    assert.equal(options.headers.Authorization, "Bearer job-key");
    const page = Number(url.searchParams.get("page"));
    return new Response(JSON.stringify({ jobs: page === 1 ? [
      { id: 1, name: "Build (linux)", status: "completed", conclusion: "success", html_url: "https://github.com/org/repo/actions/runs/10/job/1", started_at: "2026-12-19T00:00:00Z", completed_at: "2026-12-19T00:01:25Z" },
      { id: 2, name: "Build (mac-arm64)", status: "in_progress" }
    ] : [
      { id: 3, name: "Build (mac-x64)", status: "completed", conclusion: "failure" },
      { id: 4, name: "Create GitHub Release", status: "queued" }
    ] }), { headers: page === 1 ? { link: '<https://api.github.com/repos/org/repo/actions/runs/10/jobs?page=2>; rel="next"' } : {} });
  });
  const jobs = await github.fetchPipelineJobs({ apiBaseUrl: "https://api.github.com", projectId: "org/repo", pipelineId: 10, token: "job-key" });
  assert.deepEqual(jobs.map((job) => job.status), ["success", "running", "failed", "pending"]);
  assert.deepEqual(jobs.map((job) => job.completed), [true, false, true, false]);
  assert.equal(jobs[0].durationSec, 85);
  assert.equal(jobs[1].durationSec, null);
  assert.equal(jobs[3].rawStatus, "queued");
  assert.equal(jobs[1].name, "Build (mac-arm64)");
});

test("GitLab job bubbles preserve stage, manual/skipped states and allowed failures without retried jobs", async (t) => {
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    assert.equal(url.pathname, "/api/v4/projects/group%2Frepo/pipelines/12/jobs");
    assert.equal(url.searchParams.get("include_retried"), "false");
    assert.equal(options.headers["PRIVATE-TOKEN"], "gl-job-key");
    const page = Number(url.searchParams.get("page"));
    return new Response(JSON.stringify(page === 1
      ? [{ id: 1, name: "build:linux", stage: "build", status: "failed", allow_failure: true, duration: 12.5, web_url: "https://gitlab.example/group/repo/-/jobs/1" }]
      : [{ id: 2, name: "deploy", stage: "deploy", status: "manual" }, { id: 3, name: "optional", status: "skipped" }]),
    { headers: { "x-next-page": page === 1 ? "2" : "" } });
  });
  const jobs = await gitlab.fetchPipelineJobs({ apiBaseUrl: "https://gitlab.example/api/v4", projectId: "group/repo", pipelineId: 12, token: "gl-job-key" });
  assert.equal(jobs.length, 3);
  assert.equal(jobs[0].stage, "build");
  assert.equal(jobs[0].allowFailure, true);
  assert.equal(jobs[0].durationSec, 12.5);
  assert.equal(jobs[1].status, "manual");
  assert.equal(jobs[2].status, "skipped");
  assert.deepEqual(jobs.map((job) => job.completed), [true, false, true]);
});

test("job completion follows provider lifecycle, including neutral/action-required GitHub conclusions", async (t) => {
  const conclusions = ["success", "failure", "cancelled", "timed_out", "skipped", "neutral", "action_required", "future_conclusion"];
  mockFetch(t, async () => json({ jobs: conclusions.map((conclusion, id) => ({ id, status: "completed", conclusion })) }));
  const options = { projectId: "org/repo", pipelineId: 1 };
  const githubJobs = await github.fetchPipelineJobs({ ...options, apiBaseUrl: "https://api.github.com" });
  assert.equal(githubJobs.every((job) => job.completed), true);
  const statuses = ["success", "failed", "canceled", "skipped", "manual", "running", "pending", "created", "waiting_for_resource", "preparing", "scheduled", "canceling", "future_status"];
  global.fetch = async () => json(statuses.map((status, id) => ({ id, status })));
  const gitlabJobs = await gitlab.fetchPipelineJobs({ ...options, apiBaseUrl: "https://gitlab.example/api/v4" });
  assert.deepEqual(gitlabJobs.filter((job) => job.completed).map((job) => job.status), ["success", "failed", "canceled", "skipped"]);
});

test("job APIs distinguish empty job lists from unavailable/malformed responses", async (t) => {
  mockFetch(t, async (input) => json(input.includes("api.github.com") ? { jobs: [] } : []));
  const options = { projectId: "org/repo", pipelineId: 1 };
  assert.deepEqual(await github.fetchPipelineJobs({ ...options, apiBaseUrl: "https://api.github.com" }), []);
  assert.deepEqual(await gitlab.fetchPipelineJobs({ ...options, apiBaseUrl: "https://gitlab.example/api/v4" }), []);
  global.fetch = async () => json({ token: "do-not-echo" }, 403);
  for (const [provider, apiBaseUrl] of [[github, "https://api.github.com"], [gitlab, "https://gitlab.example/api/v4"]]) {
    await assert.rejects(provider.fetchPipelineJobs({ ...options, apiBaseUrl }),
      (error) => error.message.includes("403") && !error.message.includes("do-not-echo"));
  }
  global.fetch = async () => json({ unexpected: true });
  await assert.rejects(github.fetchPipelineJobs({ ...options, apiBaseUrl: "https://api.github.com" }), /Invalid jobs response/);
  await assert.rejects(gitlab.fetchPipelineJobs({ ...options, apiBaseUrl: "https://gitlab.example/api/v4" }), /Invalid jobs response/);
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
      if (parsed.pathname.endsWith("/jobs")) return json({ jobs: [] });
      if (parsed.pathname.endsWith("/runs")) return json({ workflow_runs: [{ id: 3, status: "in_progress", head_branch: "main" }] });
      return json({ name: "repo", full_name: "org/repo" });
    }
    assert.equal(options.headers["PRIVATE-TOKEN"], parsed.hostname === "gl1.example" ? "token-one" : "token-two");
    if (parsed.pathname.endsWith("/jobs")) return json([]);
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

test("monitor shares one jobs request per pipeline per connection and never fetches paused entries", async (t) => {
  const config = normalizeConfig({
    ui: { jobDisplay: "bubbles" },
    connections: [{ id: "gl", provider: "gitlab", apiBaseUrl: "https://gitlab.example", token: "job-key" }],
    projects: [{ id: "42", connectionId: "gl", branches: ["main", "latest", "paused"] }]
  });
  config.ui.pausedEntries = [monitorEntryKey(config.projects[0], "paused")];
  let requests = 0;
  mockFetch(t, async (input) => {
    const url = new URL(input);
    if (url.pathname.endsWith("/jobs")) {
      requests += 1;
      return json([{ id: 8, name: "build", status: "success" }]);
    }
    if (url.pathname.endsWith("/pipelines")) {
      assert.notEqual(url.searchParams.get("ref"), "paused");
      return json([{ id: 7, ref: "main", status: "success" }]);
    }
    return json({ id: 42, name: "Repo" });
  });
  const entries = await collectStatuses(config);
  assert.equal(requests, 1);
  assert.equal(entries.filter((entry) => entry.jobsLoaded).length, 2);
  assert.equal(entries[0].jobs[0].name, "build");
  assert.equal(entries.find((entry) => entry.branch === "paused").jobsLoaded, false);
});

test("job permission failures do not change a successful pipeline or aggregate traffic light", async (t) => {
  const config = normalizeConfig({ ui: { jobDisplay: "count" }, projects: [{ id: "42", branches: ["main"] }] });
  mockFetch(t, async (input) => {
    if (input.includes("/jobs?")) return json({}, 403);
    if (input.includes("/pipelines?")) return json([{ id: 7, status: "success" }]);
    return json({ id: 42, name: "Repo" });
  });
  const entries = await collectStatuses(config);
  assert.equal(entries[0].pipelineStatus, "success");
  assert.equal(entries[0].error, "");
  assert.match(entries[0].jobsError, /403/);
  assert.equal(entries[0].jobsLoaded, false);
  assert.equal(aggregateLight(entries), "green");
});

test("same pipeline/project IDs on different instances do not share job lists or credentials", async (t) => {
  const config = normalizeConfig({
    ui: { jobDisplay: "bubbles" },
    connections: ["one", "two"].map((id) => ({ id, provider: "gitlab", apiBaseUrl: `https://${id}.example`, token: `key-${id}` })),
    projects: ["one", "two"].map((connectionId) => ({ connectionId, id: "42", branches: ["main"] }))
  });
  mockFetch(t, async (input, options) => {
    const url = new URL(input);
    const id = url.hostname.split(".")[0];
    assert.equal(options.headers["PRIVATE-TOKEN"], `key-${id}`);
    if (url.pathname.endsWith("/jobs")) return json([{ id: 1, name: `build-${id}`, status: "running" }]);
    if (url.pathname.endsWith("/pipelines")) return json([{ id: 7, status: "running" }]);
    return json({ id: 42, name: "Repo" });
  });
  const entries = await collectStatuses(config);
  assert.equal(entries.find((entry) => entry.connectionId === "one").jobs[0].name, "build-one");
  assert.equal(entries.find((entry) => entry.connectionId === "two").jobs[0].name, "build-two");
});

test("both providers skip job requests by default/off and load jobs in bubbles/circles/count modes", async (t) => {
  let requests = 0;
  mockFetch(t, async (input) => {
    const url = new URL(input);
    const github = url.hostname === "api.github.com";
    if (url.pathname.endsWith("/jobs")) {
      requests += 1;
      return json(github ? { jobs: [{ id: 8, name: "build", status: "completed", conclusion: "success" }] }
        : [{ id: 8, name: "build", status: "success" }]);
    }
    if (url.pathname.endsWith("/runs")) return json({ workflow_runs: [{ id: 7, status: "completed", conclusion: "success" }] });
    if (url.pathname.endsWith("/pipelines")) return json([{ id: 7, status: "success" }]);
    return json({ id: 42, name: "Repo", full_name: "org/repo" });
  });
  for (const jobDisplay of [undefined, "off", "bubbles", "circles", "count"]) {
    const config = normalizeConfig({
      ui: { jobDisplay },
      connections: [
        { id: "gl", provider: "gitlab", apiBaseUrl: "https://gitlab.example" },
        { id: "gh", provider: "github", apiBaseUrl: "https://api.github.com" }
      ],
      projects: [
        { connectionId: "gl", id: "42", branches: ["main"] },
        { connectionId: "gh", id: "org/repo", branches: ["main"] }
      ]
    });
    requests = 0;
    const entries = await collectStatuses(config);
    const enabled = ["bubbles", "circles", "count"].includes(jobDisplay);
    assert.equal(requests, enabled ? 2 : 0);
    assert.equal(entries.every((entry) => entry.jobsLoaded === enabled), true);
    assert.equal(entries.every((entry) => entry.pipelineStatus === "success" && entry.error === ""), true);
    assert.equal(aggregateLight(entries), "green");
  }
});
