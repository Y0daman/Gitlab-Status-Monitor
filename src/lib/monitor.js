const { repositoryContext } = require("./providers");
const { projectKey, monitorEntryKey } = require("./presentation");
const { isOngoingPipeline } = require("./status");

async function collectStatuses(config) {
  const paused = new Set(config.ui.pausedEntries);
  return (await Promise.all(config.projects.map(async (project) => {
    const { provider, connection, options } = repositoryContext(config, project);
    let details = project;
    try {
      details = { ...project, ...await provider.fetchProjectDetails(options) };
    } catch {
      // A metadata/avatar failure must not hide a pipeline or stop other repos.
    }
    return Promise.all(project.branches.map(async (branch) => {
      const isPaused = paused.has(monitorEntryKey(project, branch));
      const entry = {
        connectionId: project.connectionId, connectionName: connection.name, provider: connection.provider,
        projectKey: projectKey(project), projectId: project.id, projectName: details.name,
        repositoryId: details.repositoryId || project.id,
        shortName: details.shortName, avatarUrl: details.avatarUrl, webUrl: details.webUrl,
        defaultBranch: details.defaultBranch || "",
        branch, branchDisplay: branch, pipelineStatus: isPaused ? "paused" : "unknown",
        pipelineId: null, pipelineWebUrl: "", updatedAt: "", error: "", isOngoing: false, isPaused
      };
      if (isPaused) return entry;
      try {
        const latest = branch.toLowerCase() === "latest";
        const pipeline = await provider.fetchLatestPipeline({ ...options, branch: latest ? "" : branch });
        if (pipeline) {
          if (latest && pipeline.ref) entry.branchDisplay = `latest -> ${pipeline.ref}`;
          entry.pipelineStatus = pipeline.status || "unknown";
          entry.pipelineId = pipeline.id || null;
          entry.pipelineWebUrl = pipeline.web_url || "";
          entry.updatedAt = pipeline.updated_at || "";
          entry.isOngoing = isOngoingPipeline(entry.pipelineStatus);
        }
      } catch (error) {
        entry.pipelineStatus = "error";
        entry.error = error.message;
      }
      return entry;
    }));
  }))).flat();
}

module.exports = { collectStatuses };
