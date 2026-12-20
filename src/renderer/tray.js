const { escapeHtml, jobMarkup, projectName, safeHttpUrl } = window.MonitorPresentation;
const byId = (id) => document.getElementById(id);
let state;
const lightForStatus = (status) => status === "success" || status === "skipped" ? "green"
  : ["failed", "canceled"].includes(status) ? "red"
    : ["running", "pending", "created", "manual", "preparing", "waiting_for_resource"].includes(status) ? "yellow" : "gray";

function renderTray(next) {
  state = next;
  byId("overall").textContent = `Overall: ${state.aggregate.toUpperCase()} · ${state.appVersion}`;
  byId("expanded").checked = state.ui.expandedTray;
  byId("full-path").checked = state.ui.showFullPath;
  byId("job-display").value = state.ui.jobDisplay;
  byId("update").hidden = !state.update.available;
  byId("update").textContent = `Update available: ${state.update.latestVersion}`;
  if (!state.ui.expandedTray) {
    byId("entries").innerHTML = '<p class="empty">Enable “Show projects and branches” to see individual pipelines and jobs.</p>';
    return;
  }
  const entries = [...state.entries].sort((a, b) => `${a.connectionName}:${a.projectId}:${a.branch}`.localeCompare(`${b.connectionName}:${b.projectId}:${b.branch}`));
  byId("entries").innerHTML = entries.map((entry) => {
    const name = projectName(entry, state.ui.showFullPath);
    const title = `${name} (${entry.repositoryId || entry.projectId})`;
    const url = safeHttpUrl(entry.pipelineWebUrl);
    const heading = url ? `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer">${escapeHtml(title)}</a>` : escapeHtml(title);
    const iconSource = /^data:image\/png;base64,/.test(entry.iconDataUrl || "") ? entry.iconDataUrl
      : `../assets/${entry.provider === "github" ? "github" : "gitlab"}.svg`;
    const icon = `<img class="repository-icon" src="${escapeHtml(iconSource)}" alt="${entry.provider === "github" ? "GitHub" : "GitLab"} repository" />`;
    const status = `${entry.error ? "error" : entry.pipelineStatus || "unknown"}${entry.isOngoing ? " (ongoing)" : ""}`;
    return `<article class="tray-entry">
      <div class="entry-heading">${icon}<strong class="entry-title" title="${escapeHtml(title)}">${heading}</strong><span class="pill ${lightForStatus(entry.pipelineStatus)}">${escapeHtml(status)}</span></div>
      <p class="entry-meta">${escapeHtml(entry.connectionName)} · [${escapeHtml(entry.branchDisplay || entry.branch)}]</p>
      ${entry.error ? `<p class="entry-meta">${escapeHtml(entry.error)}</p>` : ""}
      ${jobMarkup(entry, state.ui.jobDisplay)}
    </article>`;
  }).join("") || '<p class="empty">No monitored projects. Add one in the dashboard.</p>';
}

async function action(name, value) {
  byId("tray-error").hidden = true;
  try {
    const next = await window.trayApi.action(name, value);
    if (next) renderTray(next);
  } catch (error) {
    byId("tray-error").textContent = error.message || "Action failed";
    byId("tray-error").hidden = false;
  }
}
for (const name of ["close", "dashboard", "quit", "system-menu"]) byId(name).addEventListener("click", () => action(name));
byId("update").addEventListener("click", () => action("dashboard"));
byId("expanded").addEventListener("change", (event) => action("set-expanded", event.target.checked));
byId("full-path").addEventListener("change", (event) => action("set-full-path", event.target.checked));
byId("job-display").addEventListener("change", (event) => action("set-job-display", event.target.value));
byId("refresh").addEventListener("click", async () => {
  byId("refresh").disabled = true;
  await action("refresh");
  byId("refresh").disabled = false;
});
document.addEventListener("click", (event) => {
  const link = event.target.closest("a[href]");
  if (!link) return;
  event.preventDefault();
  action("open-link", link.href);
});
window.trayApi.onState(renderTray);
const trayReady = window.trayApi.getState().then(renderTray).catch((error) => {
  byId("tray-error").textContent = error.message;
  byId("tray-error").hidden = false;
});
