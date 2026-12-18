(function (root) {
  function projectKey(project) {
    return JSON.stringify([project.connectionId || "default", String(project.id || project.projectId || "")]);
  }

  function monitorEntryKey(project, branch) {
    return JSON.stringify([project.connectionId || "default", String(project.id || project.projectId || ""), branch]);
  }

  function projectName(project, showFullPath = true) {
    const fullName = project.name || project.projectName || project.pathWithNamespace || project.id || project.projectId || "";
    return showFullPath ? fullName : (project.shortName || String(fullName).split("/").pop().trim());
  }

  function trayLabel(entry, showFullPath, emoji) {
    const status = entry.error ? "error" : entry.pipelineStatus || "unknown";
    return `${emoji} ${projectName(entry, showFullPath)} (${entry.repositoryId || entry.projectId}) [${entry.branchDisplay || entry.branch}] - ${status}${entry.isOngoing ? " (ongoing)" : ""}`;
  }

  const api = { projectKey, monitorEntryKey, projectName, trayLabel };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.MonitorPresentation = api;
  }
})(globalThis);
