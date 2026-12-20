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

  function jobPresentation(status, { circles = false, allowFailure = false } = {}) {
    if (circles) {
      switch (status) {
        case "success": return { light: "green", symbol: "✓", animated: false };
        case "failed": return { light: allowFailure ? "yellow" : "red", symbol: "X", animated: false };
        case "canceled": return { light: "red", symbol: "X", animated: false };
        case "running":
        case "canceling": return { light: "blue", symbol: "−", animated: true };
        case "pending":
        case "created":
        case "preparing":
        case "waiting":
        case "waiting_for_resource":
        case "scheduled": return { light: "white", symbol: "−", animated: false };
        case "manual":
        case "skipped": return { light: "gray", symbol: "−", animated: false };
        default: return { light: "gray", symbol: "?", animated: false };
      }
    }
    switch (status) {
      case "success": return { light: "green", symbol: "✓" };
      case "failed":
      case "canceled": return { light: "red", symbol: "×" };
      case "running": return { light: "yellow", symbol: "●" };
      case "pending":
      case "created":
      case "preparing":
      case "waiting":
      case "waiting_for_resource":
      case "scheduled":
      case "canceling":
      case "manual": return { light: "yellow", symbol: "○" };
      case "skipped": return { light: "gray", symbol: "−" };
      default: return { light: "gray", symbol: "?" };
    }
  }

  function safeHttpUrl(value) {
    try {
      const url = new URL(value);
      return ["https:", "http:"].includes(url.protocol) && !url.username && !url.password ? url.href : "";
    } catch {
      return "";
    }
  }

  function jobProgress(jobs = []) {
    return { completed: jobs.filter((job) => job.completed).length, total: jobs.length };
  }

  const api = { projectKey, monitorEntryKey, projectName, trayLabel, jobPresentation, jobProgress, safeHttpUrl };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.MonitorPresentation = api;
  }
})(globalThis);
