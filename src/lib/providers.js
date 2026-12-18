const gitlab = require("./gitlab");
const github = require("./github");
const { resolveConnectionTokenInfo } = require("./config");

function connectionContext(config, connectionId) {
  const connection = config.connections.find((item) => item.id === connectionId);
  if (!connection) throw new Error("Connection not found");
  const provider = connection.provider === "github" ? github : gitlab;
  return {
    connection, provider,
    options: { apiBaseUrl: connection.apiBaseUrl, token: resolveConnectionTokenInfo(connection).token }
  };
}

function repositoryContext(config, reference) {
  const id = String(reference.id || reference.projectId || "").trim();
  if (!id) throw new Error("Repository id/path is required");
  const context = connectionContext(config, reference.connectionId || config.connections[0]?.id);
  return { ...context, options: { ...context.options, projectId: id } };
}

module.exports = { repositoryContext, connectionContext };
