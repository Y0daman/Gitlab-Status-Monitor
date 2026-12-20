const fs = require("node:fs/promises");
const path = require("node:path");
const { projectKey, monitorEntryKey } = require("./presentation");

const DEFAULT_CONNECTION = {
  id: "default",
  name: "GitLab",
  provider: "gitlab",
  apiBaseUrl: "https://gitlab.com/api/v4",
  token: "",
  envToken: "TOKEN"
};
const DEFAULT_CONFIG = {
  version: 3,
  pollIntervalSec: 60,
  connections: [DEFAULT_CONNECTION],
  ui: {
    expandedTray: false,
    showFullPath: true,
    jobDisplay: "off",
    launchOnStartup: false,
    pausedEntries: [],
    updateSource: "github",
    updatePath: "/Volumes/CEVAULT512/git/Gitlab-Status-Monitor/dist"
  },
  projects: []
};

function normalizeApiBaseUrl(value, provider = "gitlab") {
  const url = new URL(String(value || (provider === "github" ? "https://api.github.com" : DEFAULT_CONNECTION.apiBaseUrl)).trim());
  if (!["https:", "http:"].includes(url.protocol) || url.username || url.password || url.search || url.hash) {
    throw new Error("Use an HTTP(S) API URL without credentials, query, or fragment");
  }
  let base = url.href.replace(/\/+$/, "");
  if (provider === "github") {
    if (url.hostname === "github.com" || url.hostname === "api.github.com") {
      return "https://api.github.com";
    }
    return /\/api\/v3$/.test(base) ? base : `${base}/api/v3`;
  }
  return base.includes("/api/") ? base : `${base}/api/v4`;
}

function createConfigPath(userDataPath) {
  return path.join(userDataPath, "config.json");
}

function normalizeGitHubOwner(value) {
  const owner = String(value || "").trim().replace(/^@/, "");
  if (owner && !/^[a-z\d][a-z\d_-]{0,99}$/i.test(owner)) {
    throw new Error("Enter a GitHub username or organization, not a URL or repository path");
  }
  return owner;
}

function looksLikeCredential(value) {
  return /^(github_pat_|gh[pousr]_|glpat-)/i.test(String(value || "").trim());
}

function normalizeConfig(input = {}) {
  const legacy = !Array.isArray(input.connections);
  const connections = legacy
    ? [{ ...DEFAULT_CONNECTION, ...(input.gitlab || {}), id: "default", provider: "gitlab" }]
    : input.connections;
  const ids = new Set();
  const normalizedConnections = connections.map((connection) => {
    const id = String(connection.id || "").trim();
    if (!id || ids.has(id)) {
      throw new Error("Connections must have unique, non-empty IDs");
    }
    ids.add(id);
    if (!["gitlab", "github"].includes(connection.provider)) {
      throw new Error("Unsupported provider");
    }
    if (connection.envToken && !looksLikeCredential(connection.envToken) && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(connection.envToken)) {
      throw new Error("Invalid environment variable name");
    }
    // Older versions saved an empty environment field by default. Adopt the
    // standard provider variable once; in v3, an explicit empty field disables it.
    const defaultEnvironment = looksLikeCredential(connection.envToken) || connection.envToken === undefined
      || (Number(input.version || 1) < 3 && !connection.envToken && !connection.token);
    return {
      id,
      name: String(connection.name || id).trim(),
      provider: connection.provider,
      owner: connection.provider === "github" ? normalizeGitHubOwner(connection.owner) : "",
      apiBaseUrl: normalizeApiBaseUrl(connection.apiBaseUrl, connection.provider),
      token: String(connection.token || "").trim(),
      envToken: defaultEnvironment ? (connection.provider === "github" ? "GITHUB_TOKEN" : "TOKEN")
        : String(connection.envToken || "").trim()
    };
  });
  const config = {
    version: 3,
    pollIntervalSec: Math.max(15, Number(input.pollIntervalSec) || 60),
    connections: normalizedConnections,
    ui: { ...DEFAULT_CONFIG.ui, ...(input.ui || {}) },
    projects: []
  };
  const seen = new Set();
  for (const project of Array.isArray(input.projects) ? input.projects : []) {
    if (!project || !String(project.id || "").trim()) continue;
    const normalized = {
      id: String(project.id).trim(),
      connectionId: String(project.connectionId || normalizedConnections[0]?.id || "default"),
      repositoryId: String(project.repositoryId || "").trim(),
      name: String(project.name || "").trim(),
      shortName: String(project.shortName || "").trim(),
      pathWithNamespace: String(project.pathWithNamespace || "").trim(),
      avatarUrl: String(project.avatarUrl || "").trim(),
      webUrl: String(project.webUrl || "").trim(),
      branches: [...new Set((Array.isArray(project.branches) ? project.branches : ["main"])
        .map((branch) => String(branch).trim()).filter(Boolean))]
    };
    if (!ids.has(normalized.connectionId)) throw new Error("Project references an unknown connection");
    if (!normalized.branches.length) normalized.branches = ["main"];
    const key = projectKey(normalized);
    if (seen.has(key)) throw new Error("Duplicate repository on the same connection");
    seen.add(key);
    config.projects.push(normalized);
  }
  const paused = Array.isArray(config.ui.pausedEntries) ? config.ui.pausedEntries.map(String) : [];
  config.ui.pausedEntries = [...new Set(config.projects.flatMap((project) =>
    project.branches.filter((branch) => paused.includes(monitorEntryKey(project, branch))
      || (legacy && paused.includes(`${project.id}::${branch}`)))
      .map((branch) => monitorEntryKey(project, branch))
  ))];
  config.ui.showFullPath = config.ui.showFullPath !== false;
  config.ui.jobDisplay = ["off", "bubbles", "circles", "count"].includes(config.ui.jobDisplay) ? config.ui.jobDisplay : "off";
  config.ui.updateSource = ["github", "local"].includes(config.ui.updateSource) ? config.ui.updateSource : "github";
  config.ui.updatePath = String(config.ui.updatePath || DEFAULT_CONFIG.ui.updatePath).trim();
  return config;
}

function resolveConnectionTokenInfo(connection, env = process.env) {
  const saved = String(connection.token || "").trim();
  const variable = String(connection.envToken || "");
  const fromEnv = variable ? String(env[variable] || "").trim() : "";
  // Only the migrated/default connection retains the historical fallback.
  const fallback = connection.id === "default" && connection.provider === "gitlab" && variable === "TOKEN"
    ? String(env.GITLAB_TOKEN || "").trim() : "";
  return {
    token: saved || fromEnv || fallback,
    source: saved ? "config" : fromEnv ? variable : fallback ? "GITLAB_TOKEN" : "none",
    hasEnvToken: Boolean(fromEnv),
    hasEnvGitLabToken: Boolean(fallback)
  };
}

function resolveTokenInfo(config, env = process.env) {
  return resolveConnectionTokenInfo(config.connections?.[0] || { ...DEFAULT_CONNECTION, ...config.gitlab }, env);
}

function resolveToken(config, env = process.env) {
  return resolveTokenInfo(config, env).token;
}

function sanitizeConfigForRenderer(config) {
  return {
    ...config,
    connections: config.connections.map((connection) => {
      const { token, ...safe } = connection;
      const info = resolveConnectionTokenInfo(connection);
      return { ...safe, hasToken: Boolean(info.token), tokenSource: info.source, hasSavedToken: Boolean(token) };
    })
  };
}

async function loadConfig(userDataPath) {
  try {
    return normalizeConfig(JSON.parse(await fs.readFile(createConfigPath(userDataPath), "utf8")));
  } catch (error) {
    if (error.code === "ENOENT") return normalizeConfig(DEFAULT_CONFIG);
    throw error;
  }
}

async function saveConfig(userDataPath, config) {
  const filePath = createConfigPath(userDataPath);
  const normalized = normalizeConfig(config);
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, JSON.stringify(normalized, null, 2), { mode: 0o600 });
  await fs.chmod(filePath, 0o600);
  return normalized;
}

module.exports = {
  DEFAULT_CONFIG, normalizeApiBaseUrl, normalizeGitHubOwner, looksLikeCredential, createConfigPath, normalizeConfig,
  resolveToken, resolveTokenInfo, resolveConnectionTokenInfo, sanitizeConfigForRenderer, loadConfig, saveConfig
};
