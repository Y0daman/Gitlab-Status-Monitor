const { randomUUID } = require("node:crypto");
const { normalizeConfig, normalizeApiBaseUrl, looksLikeCredential } = require("./config");
const { projectKey, monitorEntryKey } = require("./presentation");

function saveConnection(config, payload) {
  if (looksLikeCredential(payload.envToken)) {
    throw new Error("The environment field expects a variable NAME such as TOKEN or GITHUB_TOKEN, not a token value. Enter token values in Personal Access Token.");
  }
  const next = structuredClone(config);
  const existing = next.connections.find((item) => item.id === payload.id);
  if (payload.id && !existing) throw new Error("Connection not found");
  if (existing && existing.provider !== payload.provider && next.projects.some((project) => project.connectionId === existing.id)) {
    throw new Error("Remove repositories before changing the connection provider");
  }
  const apiBaseUrl = normalizeApiBaseUrl(payload.apiBaseUrl, payload.provider);
  const changedServer = existing && (existing.apiBaseUrl !== apiBaseUrl || existing.provider !== payload.provider);
  const connection = {
    id: existing?.id || randomUUID(),
    name: payload.name,
    provider: payload.provider,
    owner: payload.owner ?? existing?.owner ?? "",
    apiBaseUrl,
    envToken: payload.envToken,
    token: payload.clearToken ? "" : String(payload.token || "").trim() || (changedServer ? "" : existing?.token || "")
  };
  if (existing) next.connections[next.connections.indexOf(existing)] = connection;
  else next.connections.push(connection);
  if (changedServer) {
    next.projects = next.projects.map((project) => project.connectionId === connection.id
      ? { ...project, name: "", shortName: "", repositoryId: "", pathWithNamespace: "", webUrl: "", avatarUrl: "" } : project);
  }
  return normalizeConfig(next);
}

function removeConnection(config, id) {
  if (config.projects.some((project) => project.connectionId === id)) {
    throw new Error("Remove this connection's repositories first");
  }
  return normalizeConfig({ ...config, connections: config.connections.filter((connection) => connection.id !== id) });
}

function changeProject(config, action, payload) {
  const next = structuredClone(config);
  const key = projectKey(payload);
  const existing = next.projects.find((project) => projectKey(project) === key);
  if (action === "add") {
    if (existing) existing.branches = [...new Set([...existing.branches, ...payload.branches])];
    else next.projects.push(payload);
  } else {
    if (!existing) throw new Error("Repository not found");
    if (action === "remove") next.projects = next.projects.filter((project) => projectKey(project) !== key);
    if (action === "branches") existing.branches = payload.branches;
    if (action === "pause") {
      if (!existing.branches.includes(payload.branch)) throw new Error("Branch not monitored");
      const paused = new Set(next.ui.pausedEntries);
      const entryKey = monitorEntryKey(existing, payload.branch);
      if (payload.paused) paused.add(entryKey);
      else paused.delete(entryKey);
      next.ui.pausedEntries = [...paused];
    }
  }
  return normalizeConfig(next);
}

module.exports = { saveConnection, removeConnection, changeProject };
