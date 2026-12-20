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

  function escapeHtml(value) {
    return String(value).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }

  // Shared by the dashboard and the app-rendered tray dropdown.
  function jobMarkup(entry, mode) {
    if (mode === "off") return "";
    if (entry.isPaused || !entry.pipelineId) return '<span class="job-note">—</span>';
    if (entry.jobsError) return `<span class="job-note" title="${escapeHtml(entry.jobsError)}">Jobs unavailable</span>`;
    if (!entry.jobsLoaded) return '<span class="job-note">—</span>';
    if (mode === "count") {
      const { completed, total } = jobProgress(entry.jobs);
      const title = `${completed} of ${total} jobs finished (including failed, canceled and skipped jobs)`;
      return `<span class="job-count" title="${title}" aria-label="${title}">${completed}/${total}</span>`;
    }
    if (!entry.jobs?.length) return '<span class="job-note">No jobs yet</span>';
    const circles = mode === "circles";
    const bubbles = entry.jobs.map((job) => {
      const { light, symbol, animated } = jobPresentation(job.status, { circles, allowFailure: job.allowFailure });
      const status = job.rawStatus || job.status || "unknown";
      let title = `${job.name} — ${status}`;
      if (job.stage) title += ` · stage: ${job.stage}`;
      if (Number.isFinite(job.durationSec) && job.durationSec >= 0) {
        const seconds = Math.round(job.durationSec);
        title += seconds >= 60 ? ` · ${Math.floor(seconds / 60)}m ${seconds % 60}s` : ` · ${seconds}s`;
      }
      if (job.allowFailure) title += " · allowed to fail";
      const classes = `job-bubble ${light}${circles ? " job-circle" : ""}${animated ? " is-ongoing" : ""}`;
      const attributes = `class="${classes}" title="${escapeHtml(title)}" aria-label="${escapeHtml(title)}"`;
      const content = `<span class="job-symbol" aria-hidden="true">${symbol}</span>${circles ? "" : `<span class="job-name">${escapeHtml(job.name)}</span>`}`;
      const url = safeHttpUrl(job.webUrl);
      return url ? `<a ${attributes} href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${content}</a>`
        : `<span ${attributes}${circles ? ' role="img" tabindex="0"' : ""}>${content}</span>`;
    }).join("");
    return `<div class="job-list" role="group" aria-label="Pipeline jobs">${bubbles}</div>`;
  }

  const api = { projectKey, monitorEntryKey, projectName, trayLabel, jobPresentation, jobProgress, safeHttpUrl, escapeHtml, jobMarkup };
  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.MonitorPresentation = api;
  }
})(globalThis);
