const { normalizeGitHubOwner } = require("./config");
const { rankIconPaths } = require("./icon-assets");

async function requestJson(url, token, options = {}) {
  const headers = { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`GitHub API error ${response.status}. Check token, repository access and API base URL.`);
  try {
    const data = await response.json();
    return options.withHeaders ? { data, headers: response.headers } : data;
  } catch {
    throw new Error("Invalid JSON response from GitHub API.");
  }
}

function repoEndpoint(apiBaseUrl, projectId) {
  const parts = String(projectId).split("/");
  if (parts.length !== 2 || parts.some((part) => !part || part === "." || part === "..")) {
    throw new Error("GitHub repository must be owner/repository");
  }
  return `${apiBaseUrl}/repos/${parts.map(encodeURIComponent).join("/")}`;
}

function runStatus(run) {
  if (run.status !== "completed") {
    return { queued: "pending", in_progress: "running", waiting: "waiting_for_resource", requested: "created", pending: "pending" }[run.status] || "pending";
  }
  return {
    success: "success", failure: "failed", cancelled: "canceled", timed_out: "failed",
    action_required: "manual", skipped: "skipped", neutral: "skipped", stale: "failed",
    startup_failure: "failed"
  }[run.conclusion] || "unknown";
}

async function fetchLatestPipeline({ apiBaseUrl, projectId, branch, token }) {
  const query = new URLSearchParams({ per_page: "1" });
  if (branch) query.set("branch", branch);
  const result = await requestJson(`${repoEndpoint(apiBaseUrl, projectId)}/actions/runs?${query}`, token);
  const run = result.workflow_runs?.[0];
  return run ? { id: run.id, ref: run.head_branch, status: runStatus(run), web_url: run.html_url, updated_at: run.updated_at } : null;
}

async function fetchPipelineJobs({ apiBaseUrl, projectId, pipelineId, token }) {
  const jobs = [];
  for (let page = 1; page <= 100; page += 1) {
    const query = new URLSearchParams({ filter: "latest", per_page: "100", page: String(page) });
    const endpoint = `${repoEndpoint(apiBaseUrl, projectId)}/actions/runs/${encodeURIComponent(pipelineId)}/jobs?${query}`;
    const result = await requestJson(endpoint, token, { withHeaders: true });
    const batch = result.data?.jobs;
    if (!Array.isArray(batch)) throw new Error("Invalid jobs response from GitHub API");
    jobs.push(...batch.map((job) => {
      const duration = (Date.parse(job.completed_at) - Date.parse(job.started_at)) / 1000;
      return {
        id: String(job.id), name: String(job.name || `Job ${job.id}`),
        status: runStatus(job), rawStatus: String(job.status === "completed" ? job.conclusion || "unknown" : job.status || "unknown"),
        completed: job.status === "completed",
        webUrl: String(job.html_url || ""), stage: "", allowFailure: false,
        durationSec: Number.isFinite(duration) && duration >= 0 ? duration : null
      };
    }));
    const link = result.headers.get("link");
    if (!(link ? /;\s*rel="next"/.test(link) : batch.length === 100)) return jobs;
  }
  throw new Error("Too many jobs to list from GitHub API");
}

async function fetchBranchesWithHeads({ apiBaseUrl, projectId, token }) {
  const branches = [];
  for (let page = 1; page <= 100; page += 1) {
    const batch = await requestJson(`${repoEndpoint(apiBaseUrl, projectId)}/branches?per_page=100&page=${page}`, token);
    branches.push(...batch.map((branch) => ({ name: branch.name, commitId: branch.commit?.sha || "" })));
    if (batch.length < 100) break;
  }
  return branches.sort((a, b) => a.name.localeCompare(b.name));
}

async function fetchProjectBranches(options) {
  return (await fetchBranchesWithHeads(options)).map((branch) => branch.name);
}

async function fetchProjectDetails({ apiBaseUrl, projectId, token }) {
  const project = await requestJson(repoEndpoint(apiBaseUrl, projectId), token);
  return {
    id: project.full_name, repositoryId: String(project.id || ""), name: project.full_name, shortName: project.name,
    // GitHub exposes an owner avatar, not a repository avatar. Do not reuse the
    // user's profile picture as every repository's icon.
    pathWithNamespace: project.full_name, avatarUrl: "", webUrl: project.html_url || "",
    defaultBranch: String(project.default_branch || "")
  };
}

async function fetchRepositoryListing({ apiBaseUrl, token, owner = "" }) {
  const account = normalizeGitHubOwner(owner);
  if (!account && !token) {
    throw new Error("Set a GitHub account/organization or save a token before listing repositories");
  }
  let endpoint = `${apiBaseUrl}/user/repos`;
  const query = new URLSearchParams({ per_page: "100", sort: "full_name", direction: "asc" });
  if (account) {
    const profile = await requestJson(`${apiBaseUrl}/users/${encodeURIComponent(account)}`, token);
    if (profile.type === "Organization") {
      endpoint = `${apiBaseUrl}/orgs/${encodeURIComponent(account)}/repos`;
      query.set("type", "all");
    } else {
      const currentUser = token ? await requestJson(`${apiBaseUrl}/user`, token) : null;
      if (currentUser?.login?.toLowerCase() === account.toLowerCase()) {
        // /users/:name/repos only lists public repos, even with authentication.
        query.set("affiliation", "owner");
        query.set("visibility", "all");
      } else {
        endpoint = `${apiBaseUrl}/users/${encodeURIComponent(account)}/repos`;
        query.set("type", "owner");
      }
    }
  } else {
    query.set("affiliation", "owner,collaborator,organization_member");
    query.set("visibility", "all");
  }
  const repositories = new Map();
  let pageComplete = false;
  for (let page = 1; page <= 100; page += 1) {
    query.set("page", String(page));
    const result = await requestJson(`${endpoint}?${query}`, token, { withHeaders: true });
    const batch = result.data;
    if (!Array.isArray(batch)) throw new Error("Invalid repository list from GitHub API");
    for (const repo of batch) {
      const fullName = String(repo.full_name || "");
      if (!/^[^/\s]+\/[^/\s]+$/.test(fullName)) continue;
      if (account && fullName.split("/")[0].toLowerCase() !== account.toLowerCase()) continue;
      repositories.set(fullName.toLowerCase(), {
        id: fullName,
        repositoryId: String(repo.id || ""),
        name: String(repo.name || fullName.split("/")[1]),
        fullName,
        defaultBranch: String(repo.default_branch || "main"),
        private: Boolean(repo.private),
        archived: Boolean(repo.archived)
      });
    }
    const link = result.headers.get("link");
    const more = link ? /;\s*rel="next"/.test(link) : batch.length === 100;
    if (!more) {
      pageComplete = true;
      break;
    }
  }
  if (!pageComplete) throw new Error("Too many repositories to list. Set a specific GitHub account or organization.");
  const warnings = [];
  if (!token) {
    warnings.push("No GitHub token is active: only public repositories are visible. Set GITHUB_TOKEN or save a token with access to private repositories. Your browser login is not shared with this app.");
  } else {
    warnings.push("Only repositories allowed by this token are visible. If any are missing, check its selected repositories, resource owner and organization SSO authorization.");
  }
  return {
    repositories: [...repositories.values()].sort((a, b) => a.fullName.localeCompare(b.fullName)),
    authenticated: Boolean(token), owner: account, warnings
  };
}

async function fetchRepositories(options) {
  return (await fetchRepositoryListing(options)).repositories;
}

async function fetchIconAssets({ apiBaseUrl, projectId, token, defaultBranch = "" }) {
  const endpoint = repoEndpoint(apiBaseUrl, projectId);
  const query = new URLSearchParams();
  if (defaultBranch) query.set("ref", defaultBranch);
  let paths = [];
  try {
    const files = await requestJson(`${endpoint}/contents/assets?${query}`, token);
    if (Array.isArray(files)) paths = files.filter((file) => file.type === "file").map((file) => file.path);
  } catch {
    // A repository may not have a root-level assets directory.
  }
  if (!rankIconPaths(paths).length) {
    try {
      const tree = await requestJson(`${endpoint}/git/trees/${encodeURIComponent(defaultBranch || "HEAD")}?recursive=1`, token);
      paths = (tree.tree || []).filter((file) => file.type === "blob").map((file) => file.path);
    } catch {
      return [];
    }
  }
  return rankIconPaths(paths).map((path) => ({
    path,
    url: `${endpoint}/contents/${path.split("/").map(encodeURIComponent).join("/")}?${query}`,
    accept: "application/vnd.github.raw+json"
  }));
}

async function fetchCommitGraph({ apiBaseUrl, projectId, token, branch = "", limit = 200 }) {
  const commits = [];
  const perPage = Math.min(100, limit);
  let page = 1;
  while (commits.length < limit) {
    const query = new URLSearchParams({ per_page: String(perPage), page: String(page) });
    if (branch) query.set("sha", branch);
    const batch = await requestJson(`${repoEndpoint(apiBaseUrl, projectId)}/commits?${query}`, token);
    commits.push(...batch.map((commit) => ({
      id: commit.sha, shortId: commit.sha.slice(0, 8), title: (commit.commit?.message || "").split("\n")[0],
      authorName: commit.commit?.author?.name || "", authoredDate: commit.commit?.author?.date || "",
      parentIds: (commit.parents || []).map((parent) => parent.sha)
    })));
    if (batch.length < perPage) break;
    page += 1;
  }
  return { commits: commits.slice(0, limit), branchHeads: await fetchBranchesWithHeads({ apiBaseUrl, projectId, token }), mergedMergeRequests: [] };
}

module.exports = { fetchLatestPipeline, fetchPipelineJobs, fetchProjectBranches, fetchProjectDetails, fetchRepositories, fetchRepositoryListing, fetchIconAssets, fetchCommitGraph, runStatus };
