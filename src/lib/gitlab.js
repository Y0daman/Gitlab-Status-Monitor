const { rankIconPaths } = require("./icon-assets");

async function requestJson(url, token, options = {}) {
  const headers = {
    "Content-Type": "application/json"
  };

  if (token) {
    headers["PRIVATE-TOKEN"] = token;
  }

  const response = await fetch(url, { headers, redirect: "error", signal: AbortSignal.timeout(20000) });
  const contentType = String(response.headers.get("content-type") || "");
  const bodyText = await response.text();

  if (!response.ok) {
    throw new Error(`GitLab API error ${response.status}. Check token, repository access and API base URL.`);
  }

  try {
    const data = JSON.parse(bodyText);
    if (options.withHeaders) {
      return { data, headers: response.headers };
    }
    return data;
  } catch {
    if (contentType.includes("text/html") || bodyText.trim().startsWith("<")) {
      throw new Error("Received HTML instead of JSON. API base URL likely wrong. Use a URL ending with /api/v4.");
    }
    throw new Error("Invalid JSON response from GitLab API.");
  }
}

function encodeProjectId(projectId) {
  return encodeURIComponent(projectId);
}

async function fetchLatestPipeline({ apiBaseUrl, projectId, branch, token }) {
  const encodedProjectId = encodeProjectId(projectId);
  const refPart = branch ? `ref=${encodeURIComponent(branch)}&` : "";
  const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}/pipelines?${refPart}per_page=1`;
  const pipelines = await requestJson(endpoint, token);

  if (!Array.isArray(pipelines) || pipelines.length === 0) {
    return null;
  }

  return pipelines[0];
}

async function fetchPipelineJobs({ apiBaseUrl, projectId, pipelineId, token }) {
  const jobs = [];
  for (let page = 1; page <= 100; page += 1) {
    const query = new URLSearchParams({ include_retried: "false", per_page: "100", page: String(page) });
    const endpoint = `${apiBaseUrl}/projects/${encodeProjectId(projectId)}/pipelines/${encodeURIComponent(pipelineId)}/jobs?${query}`;
    const result = await requestJson(endpoint, token, { withHeaders: true });
    if (!Array.isArray(result.data)) throw new Error("Invalid jobs response from GitLab API");
    jobs.push(...result.data.map((job) => ({
      id: String(job.id), name: String(job.name || `Job ${job.id}`),
      status: String(job.status || "unknown"), rawStatus: String(job.status || "unknown"),
      completed: ["success", "failed", "canceled", "skipped"].includes(job.status),
      webUrl: String(job.web_url || ""), stage: String(job.stage || ""), allowFailure: Boolean(job.allow_failure),
      durationSec: typeof job.duration === "number" && job.duration >= 0 ? job.duration : null
    })));
    if (!result.headers.get("x-next-page") && result.data.length < 100) return jobs;
    if (result.headers.has("x-next-page") && !result.headers.get("x-next-page")) return jobs;
  }
  throw new Error("Too many jobs to list from GitLab API");
}

async function fetchProjectBranches({ apiBaseUrl, projectId, token }) {
  const encodedProjectId = encodeProjectId(projectId);
  const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}/repository/branches?per_page=100`;
  const branches = await requestJson(endpoint, token);

  if (!Array.isArray(branches)) {
    return [];
  }

  return branches
    .map((branch) => branch && branch.name)
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b));
}

async function fetchProjectBranchesWithHeads({ apiBaseUrl, projectId, token }) {
  const encodedProjectId = encodeProjectId(projectId);
  const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}/repository/branches?per_page=100`;
  const branches = await requestJson(endpoint, token);

  if (!Array.isArray(branches)) {
    return [];
  }

  return branches
    .map((branch) => ({
      name: branch && branch.name ? String(branch.name) : "",
      commitId: branch && branch.commit && branch.commit.id ? String(branch.commit.id) : ""
    }))
    .filter((entry) => entry.name)
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function fetchCommitGraph({ apiBaseUrl, projectId, token, limit = 200, branch = "" }) {
  const encodedProjectId = encodeProjectId(projectId);
  const commits = [];
  let page = 1;
  const perPage = Math.min(Math.max(Number(limit) || 200, 20), 100);

  while (commits.length < limit) {
    const refPart = branch ? `&ref_name=${encodeURIComponent(branch)}` : "";
    const allPart = branch ? "all=false" : "all=true";
    const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}/repository/commits?${allPart}&with_stats=false&per_page=${perPage}&page=${page}${refPart}`;
    const result = await requestJson(endpoint, token, { withHeaders: true });
    const batch = Array.isArray(result.data) ? result.data : [];

    commits.push(...batch);

    const nextPage = result.headers.get("x-next-page");
    if (!nextPage || batch.length === 0) {
      break;
    }
    page = Number(nextPage);
    if (!Number.isFinite(page) || page <= 0) {
      break;
    }
  }

  const trimmed = commits.slice(0, limit).map((commit) => ({
    id: String(commit.id || ""),
    shortId: String(commit.short_id || "").slice(0, 8),
    title: String(commit.title || ""),
    authorName: String(commit.author_name || ""),
    authoredDate: String(commit.authored_date || ""),
    parentIds: Array.isArray(commit.parent_ids) ? commit.parent_ids.map((id) => String(id)) : []
  }));

  const branchHeads = await fetchProjectBranchesWithHeads({ apiBaseUrl, projectId, token });

  const mergedMergeRequests = await fetchMergedMergeRequests({ apiBaseUrl, projectId, token, limit: 200 });

  return {
    commits: trimmed,
    branchHeads,
    mergedMergeRequests
  };
}

async function fetchMergedMergeRequests({ apiBaseUrl, projectId, token, limit = 200 }) {
  const encodedProjectId = encodeProjectId(projectId);
  const perPage = 100;
  const rows = [];
  let page = 1;

  while (rows.length < limit) {
    const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}/merge_requests?state=merged&scope=all&order_by=updated_at&sort=desc&per_page=${perPage}&page=${page}`;
    const result = await requestJson(endpoint, token, { withHeaders: true });
    const batch = Array.isArray(result.data) ? result.data : [];
    if (batch.length === 0) {
      break;
    }

    rows.push(
      ...batch.map((mr) => ({
        iid: Number(mr.iid),
        title: String(mr.title || ""),
        webUrl: String(mr.web_url || ""),
        sourceBranch: String(mr.source_branch || ""),
        targetBranch: String(mr.target_branch || ""),
        mergeCommitSha: String(mr.merge_commit_sha || ""),
        squashCommitSha: String(mr.squash_commit_sha || ""),
        sha: String(mr.sha || ""),
        mergedAt: String(mr.merged_at || "")
      }))
    );

    const nextPage = result.headers.get("x-next-page");
    if (!nextPage) {
      break;
    }
    page = Number(nextPage);
    if (!Number.isFinite(page) || page <= 0) {
      break;
    }
  }

  return rows.slice(0, limit);
}

async function fetchProjectDetails({ apiBaseUrl, projectId, token }) {
  const encodedProjectId = encodeProjectId(projectId);
  const endpoint = `${apiBaseUrl}/projects/${encodedProjectId}`;
  const project = await requestJson(endpoint, token);

  return {
    id: String(project.id || projectId),
    repositoryId: String(project.id || projectId),
    name: String(project.name_with_namespace || project.name || project.path_with_namespace || projectId),
    shortName: String(project.name || project.path || ""),
    pathWithNamespace: String(project.path_with_namespace || ""),
    avatarUrl: String(project.avatar_url || ""),
    webUrl: String(project.web_url || ""),
    defaultBranch: String(project.default_branch || "")
  };
}

async function fetchIconAssets({ apiBaseUrl, projectId, token, defaultBranch = "" }) {
  const endpoint = `${apiBaseUrl}/projects/${encodeProjectId(projectId)}/repository`;
  const list = async (recursive) => {
    const paths = [];
    for (let page = 1; page <= 20; page += 1) {
      const query = new URLSearchParams({ per_page: "100", page: String(page) });
      if (defaultBranch) query.set("ref", defaultBranch);
      if (recursive) query.set("recursive", "true");
      else query.set("path", "assets");
      const result = await requestJson(`${endpoint}/tree?${query}`, token, { withHeaders: true });
      if (!Array.isArray(result.data)) break;
      paths.push(...result.data.filter((file) => file.type === "blob").map((file) => file.path));
      if (!result.headers.get("x-next-page")) break;
    }
    return paths;
  };
  let paths = [];
  try { paths = await list(false); } catch { /* No root assets directory. */ }
  if (!rankIconPaths(paths).length) {
    try { paths = await list(true); } catch { return []; }
  }
  const query = new URLSearchParams({ ref: defaultBranch || "HEAD" });
  return rankIconPaths(paths).map((path) => ({
    path, url: `${endpoint}/files/${encodeURIComponent(path)}/raw?${query}`
  }));
}

module.exports = {
  fetchLatestPipeline,
  fetchPipelineJobs,
  fetchProjectBranches,
  fetchProjectDetails,
  fetchCommitGraph,
  fetchIconAssets
};
