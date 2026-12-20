function statusToLight(status) {
  switch (status) {
    case "success":
    case "skipped":
      return "green";
    case "running":
    case "pending":
    case "created":
    case "manual":
    case "preparing":
    case "waiting_for_resource":
      return "yellow";
    case "failed":
    case "canceled":
      return "red";
    default:
      return "gray";
  }
}

const elements = {
  refreshBtn: document.getElementById("refresh-btn"),
  connectionForm: document.getElementById("connection-form"),
  connectionSelect: document.getElementById("connection-select"),
  connectionName: document.getElementById("connection-name"),
  connectionProvider: document.getElementById("connection-provider"),
  connectionOwner: document.getElementById("connection-owner"),
  connectionOwnerFields: document.getElementById("connection-owner-fields"),
  connectionEnv: document.getElementById("connection-env"),
  connectionTokenState: document.getElementById("connection-token-state"),
  removeConnectionBtn: document.getElementById("remove-connection-btn"),
  clearTokenInput: document.getElementById("clear-token"),
  projectConnection: document.getElementById("project-connection"),
  repositoryBrowser: document.getElementById("repository-browser"),
  loadRepositoriesBtn: document.getElementById("load-repositories-btn"),
  repositorySelect: document.getElementById("repository-select"),
  repositoryListStatus: document.getElementById("repository-list-status"),
  showFullPath: document.getElementById("show-full-path"),
  jobDisplay: document.getElementById("job-display"),
  jobCirclesLegend: document.getElementById("job-circles-legend"),
  overallStatus: document.getElementById("overall-status"),
  appError: document.getElementById("app-error"),
  savePollBtn: document.getElementById("save-poll-btn"),
  saveStartupBtn: document.getElementById("save-startup-btn"),
  saveUpdatePathBtn: document.getElementById("save-update-path-btn"),
  checkUpdateBtn: document.getElementById("check-update-btn"),
  installUpdateBtn: document.getElementById("install-update-btn"),
  appVersion: document.getElementById("app-version"),
  currentVersion: document.getElementById("current-version"),
  macInstallationNote: document.getElementById("mac-installation-note"),
  githubVersion: document.getElementById("github-version"),
  githubReleaseLink: document.getElementById("github-release-link"),
  updateSource: document.getElementById("update-source"),
  localUpdateControls: document.getElementById("local-update-controls"),
  localUpdateVersion: document.getElementById("local-update-version"),
  updateProgress: document.getElementById("update-progress"),
  loadBranchesBtn: document.getElementById("load-branches-btn"),
  submitProjectBtn: document.getElementById("submit-project-btn"),
  tokenInput: document.getElementById("token"),
  apiBaseInput: document.getElementById("api-base"),
  pollIntervalInput: document.getElementById("poll-interval"),
  launchOnStartupInput: document.getElementById("launch-on-startup"),
  updatePathInput: document.getElementById("update-path"),
  startupSupportNote: document.getElementById("startup-support-note"),
  updateStatus: document.getElementById("update-status"),
  lastUpdate: document.getElementById("last-update"),
  addProjectForm: document.getElementById("add-project-form"),
  projectIdInput: document.getElementById("project-id"),
  projectBranchesInput: document.getElementById("project-branches"),
  projectsTable: document.getElementById("projects-table"),
  statusTable: document.getElementById("status-table"),
  repoProjectSelect: document.getElementById("repo-project-select"),
  repoBranchSelect: document.getElementById("repo-branch-select"),
  loadTreeBtn: document.getElementById("load-tree-btn"),
  branchTreeGraph: document.getElementById("branch-tree-graph"),
  graphLimitInput: document.getElementById("graph-limit"),
  loadGraphBtn: document.getElementById("load-graph-btn"),
  copyGraphSvgBtn: document.getElementById("copy-graph-svg-btn"),
  downloadGraphSvgBtn: document.getElementById("download-graph-svg-btn"),
  commitGraph: document.getElementById("commit-graph"),
  commitGraphSvgSource: document.getElementById("commit-graph-svg-source"),
  mergeEvents: document.getElementById("merge-events"),
  appTabButtons: document.querySelectorAll(".app-tab-btn"),
  appTabPanels: document.querySelectorAll(".app-tab-panel"),
  tabButtons: document.querySelectorAll(".tab-btn"),
  tabPanels: document.querySelectorAll(".tab-panel")
};

let appState = {
  config: null,
  entries: []
};

const repoBranchesCache = new Map();
let lastCommitGraphSvg = "";
const { projectKey, monitorEntryKey, projectName, jobPresentation, jobProgress, safeHttpUrl } = window.MonitorPresentation;
let renderedConnectionState = "";
let repositoryBrowserKey = "";
let repositoryRequestId = 0;
let discoveredRepositories = [];
let updateActionPending = false;

function syncRepositoryBrowser(reset = false) {
  const connection = appState.config.connections.find((item) => item.id === elements.projectConnection.value);
  const github = connection?.provider === "github";
  elements.repositoryBrowser.hidden = !github;
  const key = github ? JSON.stringify([connection.id, connection.apiBaseUrl, connection.owner, connection.hasToken]) : "";
  if (!reset && repositoryBrowserKey === key) return;
  repositoryBrowserKey = key;
  ++repositoryRequestId;
  discoveredRepositories = [];
  elements.repositorySelect.replaceChildren(new Option("Load repositories first", ""));
  elements.repositorySelect.disabled = true;
  elements.loadRepositoriesBtn.textContent = "List GitHub Repositories";
  elements.loadRepositoriesBtn.disabled = !github || (!connection.hasToken && !connection.owner);
  elements.repositoryListStatus.textContent = !github ? "" : connection.owner
    ? `Browse repositories owned by ${connection.owner}. Private repositories require a token with access.`
    : connection.hasToken ? "Browse repositories accessible to this connection's token."
      : "Set a GitHub account/organization or token under Connections, then save the connection.";
}

async function loadRepositories() {
  const connectionId = elements.projectConnection.value;
  const key = repositoryBrowserKey;
  const request = ++repositoryRequestId;
  elements.loadRepositoriesBtn.disabled = true;
  elements.loadRepositoriesBtn.textContent = "Loading…";
  elements.repositorySelect.disabled = true;
  elements.repositorySelect.replaceChildren(new Option("Loading repositories…", ""));
  discoveredRepositories = [];
  elements.repositoryListStatus.textContent = "Loading repositories…";
  try {
    const result = await window.monitorApi.listRepositories(connectionId);
    if (request !== repositoryRequestId || key !== repositoryBrowserKey) return;
    discoveredRepositories = result.repositories || [];
    elements.repositorySelect.replaceChildren(new Option("Choose a repository…", ""));
    for (const repo of discoveredRepositories) {
      elements.repositorySelect.add(new Option(`${repo.fullName}${repo.private ? " (private)" : ""}${repo.archived ? " (archived)" : ""}`, repo.id));
    }
    elements.repositorySelect.disabled = !discoveredRepositories.length;
    const count = discoveredRepositories.length === 1 ? "1 repository found." : `${discoveredRepositories.length} repositories found.`;
    elements.repositoryListStatus.textContent = [
      discoveredRepositories.length ? `${count} Choose one to load its branches, then click Add.`
        : "No repositories found. Check the account and token's repository access.",
      `Authentication: ${result.authenticated ? `token active (${result.tokenSource})` : "none — public repositories only"}.`,
      ...(result.warnings || [])
    ].join(" ");
  } catch (error) {
    if (request !== repositoryRequestId || key !== repositoryBrowserKey) return;
    elements.repositorySelect.replaceChildren(new Option("Could not load repositories", ""));
    elements.repositoryListStatus.textContent = error.message || String(error);
  } finally {
    if (request === repositoryRequestId && key === repositoryBrowserKey) {
      elements.loadRepositoriesBtn.disabled = false;
      elements.loadRepositoriesBtn.textContent = "List GitHub Repositories";
    }
  }
}

function projectDisplayName(project) {
  const entry = appState.entries.find((item) => item.projectKey === projectKey(project));
  return projectName(entry || project, appState.config?.ui.showFullPath !== false);
}

function referenceFromKey(key) {
  const [connectionId, id] = JSON.parse(key);
  return { connectionId, id };
}

function showError(error) {
  elements.appError.textContent = error?.message || String(error);
  elements.appError.hidden = false;
}

window.addEventListener("unhandledrejection", (event) => {
  event.preventDefault();
  showError(event.reason);
});

function cachedBranches(reference) {
  const connection = appState.config.connections.find((item) => item.id === reference.connectionId);
  const key = JSON.stringify([projectKey(reference), connection?.apiBaseUrl, connection?.provider]);
  if (!repoBranchesCache.has(key)) {
    repoBranchesCache.set(key, window.monitorApi.listBranches(reference).then((result) => result.branches || []).catch((error) => {
      repoBranchesCache.delete(key);
      throw error;
    }));
  }
  return repoBranchesCache.get(key);
}

function repoIcon(project) {
  const entry = appState.entries.find((item) => item.projectKey === projectKey(project));
  const data = entry?.iconDataUrl || project.iconDataUrl || "";
  const provider = project.provider || appState.config.connections.find((item) => item.id === project.connectionId)?.provider;
  const providerName = provider === "github" ? "GitHub" : "GitLab";
  const source = /^data:image\/png;base64,/.test(data) ? data : `../assets/${provider === "github" ? "github" : "gitlab"}.svg`;
  const icon = entry || project;
  const description = icon.iconSource === "repository-asset" ? `${providerName}: ${icon.iconPath}`
    : icon.iconSource === "project-avatar" ? `${providerName}: project avatar` : `${providerName}: provider logo`;
  return `<img class="repo-icon" src="${escapeHtml(source)}" alt="${providerName} repository" title="${escapeHtml(description)}" />`;
}

function connectionName(connectionId) {
  const connection = appState.config.connections.find((item) => item.id === connectionId);
  return connection ? `${connection.name} (${connection.provider})` : connectionId;
}

function pausedEntrySet() {
  const pausedEntries = appState && appState.config && appState.config.ui && Array.isArray(appState.config.ui.pausedEntries)
    ? appState.config.ui.pausedEntries
    : [];
  return new Set(pausedEntries);
}

function renderUpdateOffer(offer) {
  const info = offer || {};
  const macInstallation = appState.macInstallation;
  elements.macInstallationNote.hidden = !macInstallation;
  elements.macInstallationNote.textContent = macInstallation
    ? `PKG destination: ${macInstallation.targetPath}. Running app: ${macInstallation.runningPath || "development build (not installed)"}. New PKG installers ask you to close the app and reopen the installed copy after installation. DMG and older PKG installers require a manual restart.`
    : "";
  const busy = updateActionPending || ["checking", "downloading"].includes(info.status);
  const github = info.source !== "local";
  elements.installUpdateBtn.disabled = busy || !info.available || Boolean(info.error);
  elements.installUpdateBtn.textContent = github ? "Download & Open Installer" : "Open Local Installer";
  elements.checkUpdateBtn.disabled = busy;
  elements.updateSource.disabled = busy;
  elements.saveUpdatePathBtn.disabled = busy;
  elements.updatePathInput.disabled = busy;
  elements.localUpdateControls.hidden = github;
  elements.githubVersion.textContent = info.githubVersion
    ? `${info.githubVersion}${github && info.status === "error" ? " (last known)" : ""}`
    : github && info.status === "checking" ? "Checking…" : github && info.error ? "Unavailable" : "Not checked";
  elements.githubReleaseLink.href = safeHttpUrl(info.githubReleaseUrl) || "https://github.com/Y0daman/Gitlab-Status-Monitor/releases";
  elements.localUpdateVersion.textContent = !github && info.latestVersion ? info.latestVersion : "Not checked";
  elements.updateProgress.hidden = info.status !== "downloading";
  elements.updateProgress.value = Number(info.progress) || 0;
  let message = "Updates have not been checked yet.";
  if (info.status === "checking") message = "Checking for updates…";
  else if (info.status === "downloading") message = `Downloading and verifying installer: ${info.progress || 0}%`;
  else if (info.error) message = `Update error: ${info.error}`;
  else if (info.status === "opened") message = "Installer opened. Follow its instructions to complete the update.";
  else if (info.status === "downloaded") message = `AppImage downloaded: ${info.filePath}. Quit the app and replace your existing AppImage manually.`;
  else if (info.available) message = `Update available: ${info.latestVersion} (${info.fileName})`;
  else if (info.latestVersion) message = "No newer version available.";
  else if (info.status === "ready") message = "No compatible installer found in the local folder.";
  elements.updateStatus.textContent = message;
}

async function runUpdateAction(action) {
  updateActionPending = true;
  renderUpdateOffer(appState.updateOffer);
  let error;
  try {
    await action();
  } catch (failure) {
    error = failure.message || "Update operation failed";
  } finally {
    updateActionPending = false;
    await refreshState();
  }
  if (error) elements.updateStatus.textContent = `Update error: ${error}`;
}

function renderBranchTreeSvg(branches) {
  const root = { key: "root", label: "root", fullPath: "", terminal: false, children: [] };
  const byPath = new Map([["", root]]);
  const colorByFamily = new Map();
  const palette = ["#d43f3a", "#2574a9", "#2c9f45", "#9c27b0", "#ff9800", "#009688", "#607d8b", "#6a4c93", "#b5651d", "#0f766e"];
  let colorIndex = 0;

  const getFamilyColor = (family) => {
    const key = family || "default";
    if (!colorByFamily.has(key)) {
      colorByFamily.set(key, palette[colorIndex % palette.length]);
      colorIndex += 1;
    }
    return colorByFamily.get(key);
  };

  (branches || []).forEach((branch) => {
    const full = String(branch || "").trim();
    if (!full) {
      return;
    }

    const parts = full.split("/").filter(Boolean);
    let parentPath = "";
    const family = parts[0] || "default";

    parts.forEach((part, index) => {
      const currentPath = parentPath ? `${parentPath}/${part}` : part;
      if (!byPath.has(currentPath)) {
        const node = {
          key: currentPath,
          label: part,
          fullPath: currentPath,
          family,
          terminal: false,
          children: []
        };
        byPath.set(currentPath, node);
        byPath.get(parentPath).children.push(node);
      }

      if (index === parts.length - 1) {
        byPath.get(currentPath).terminal = true;
      }

      parentPath = currentPath;
    });
  });

  if (root.children.length === 0) {
    return "No branches found.";
  }

  const verticalStep = 30;
  const horizontalStep = 170;
  let leafIndex = 0;
  let maxDepth = 0;

  const assignPositions = (node, depth) => {
    maxDepth = Math.max(maxDepth, depth);
    if (!node.children || node.children.length === 0) {
      node.x = depth * horizontalStep + 20;
      node.y = leafIndex * verticalStep + 26;
      leafIndex += 1;
      return node.y;
    }

    node.children.sort((a, b) => a.label.localeCompare(b.label));
    const childYs = node.children.map((child) => assignPositions(child, depth + 1));
    node.x = depth * horizontalStep + 20;
    node.y = childYs.reduce((sum, y) => sum + y, 0) / childYs.length;
    return node.y;
  };

  assignPositions(root, 0);

  const nodes = [];
  const edges = [];
  const labels = [];

  const walk = (node) => {
    node.children.forEach((child) => {
      const cx = child.x;
      const cy = child.y;
      const nx = node.x;
      const ny = node.y;
      const branchColor = getFamilyColor(child.family);
      edges.push(`<path d="M ${nx + 8} ${ny} C ${(nx + cx) / 2} ${ny}, ${(nx + cx) / 2} ${cy}, ${cx - 8} ${cy}" stroke="${branchColor}" stroke-width="1.8" fill="none" />`);
      walk(child);
    });

    if (node !== root) {
      const branchColor = getFamilyColor(node.family);
      const fillColor = node.terminal ? branchColor : "#ffffff";
      nodes.push(`<circle cx="${node.x}" cy="${node.y}" r="6" fill="${fillColor}" stroke="${branchColor}" stroke-width="2" />`);
      const label = escapeHtml(node.label);
      const extra = node.terminal ? ` <tspan fill="#6b7280">(${escapeHtml(node.fullPath)})</tspan>` : "";
      labels.push(`<text x="${node.x + 12}" y="${node.y + 4}" font-family="IBM Plex Mono, Menlo, monospace" font-size="12" fill="#1e293b">${label}${extra}</text>`);
    }
  };

  walk(root);

  const width = Math.max(920, (maxDepth + 1) * horizontalStep + 500);
  const height = Math.max(220, leafIndex * verticalStep + 20);
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${edges.join("")}${nodes.join("")}${labels.join("")}</svg>`;
}

function normalizeCommits(commits) {
  const seen = new Set();
  const result = [];
  for (const commit of commits || []) {
    const id = String((commit && commit.id) || "");
    if (!id || seen.has(id)) {
      continue;
    }
    seen.add(id);
    result.push(commit);
  }
  return result;
}

function compactLaneAssignments(laneByCommit, rowByCommit, preferredCommitId = "") {
  const intervalsByLane = new Map();

  for (const [commitId, lane] of laneByCommit.entries()) {
    const row = rowByCommit.get(commitId);
    if (row === undefined) {
      continue;
    }
    if (!intervalsByLane.has(lane)) {
      intervalsByLane.set(lane, { start: row, end: row });
    } else {
      const interval = intervalsByLane.get(lane);
      interval.start = Math.min(interval.start, row);
      interval.end = Math.max(interval.end, row);
    }
  }

  const preferredLane = preferredCommitId ? laneByCommit.get(preferredCommitId) : undefined;

  const lanes = Array.from(intervalsByLane.entries())
    .map(([lane, interval]) => ({
      lane,
      start: interval.start,
      end: interval.end,
      span: interval.end - interval.start + 1
    }));

  const oldToNew = new Map();
  const columnIntervals = [];
  const intervalsOverlap = (a, b) => a.start <= b.end && b.start <= a.end;

  const canPlaceInColumn = (col, laneInterval) => {
    const occupied = columnIntervals[col] || [];
    return occupied.every((existing) => !intervalsOverlap(existing, laneInterval));
  };

  const placeInColumn = (col, laneInterval) => {
    if (!columnIntervals[col]) {
      columnIntervals[col] = [];
    }
    columnIntervals[col].push(laneInterval);
    oldToNew.set(laneInterval.lane, col);
  };

  if (preferredLane !== undefined && intervalsByLane.has(preferredLane)) {
    const interval = intervalsByLane.get(preferredLane);
    placeInColumn(0, {
      lane: preferredLane,
      start: interval.start,
      end: interval.end,
      span: interval.end - interval.start + 1
    });
  }

  const remaining = lanes
    .filter((item) => !oldToNew.has(item.lane))
    .sort((a, b) => (a.span - b.span) || (a.start - b.start) || (a.end - b.end) || (a.lane - b.lane));

  for (const item of remaining) {
    const startColumn = preferredLane !== undefined ? 1 : 0;
    let placed = false;

    for (let col = startColumn; col < columnIntervals.length; col += 1) {
      if (!canPlaceInColumn(col, item)) {
        continue;
      }
      placeInColumn(col, item);
      placed = true;
      break;
    }

    if (!placed) {
      placeInColumn(columnIntervals.length, item);
    }
  }

  const compactLaneByCommit = new Map();
  for (const [commitId, lane] of laneByCommit.entries()) {
    compactLaneByCommit.set(commitId, oldToNew.get(lane) ?? lane);
  }

  return compactLaneByCommit;
}

function assignLanes(commits, preferredHeadCommitId = "") {
  const rowByCommit = new Map();
  const laneByCommit = new Map();
  const commitIdSet = new Set((commits || []).map((commit) => commit.id));

  commits.forEach((commit, index) => {
    rowByCommit.set(commit.id, index);
  });

  const activeLanes = [];
  if (preferredHeadCommitId && commitIdSet.has(preferredHeadCommitId)) {
    activeLanes[0] = preferredHeadCommitId;
  }

  const findOrCreateLaneForCommit = (commitId) => {
    let lane = activeLanes.findIndex((id) => id === commitId);
    if (lane >= 0) {
      return lane;
    }

    lane = activeLanes.findIndex((id) => !id);
    if (lane < 0) {
      lane = activeLanes.length;
    }

    activeLanes[lane] = commitId;
    return lane;
  };

  const reserveFreeLane = () => {
    const lane = activeLanes.findIndex((id) => !id);
    if (lane >= 0) {
      return lane;
    }
    return activeLanes.length;
  };

  commits.forEach((commit) => {
    const lane = findOrCreateLaneForCommit(commit.id);
    laneByCommit.set(commit.id, lane);

    const parents = Array.isArray(commit.parentIds) ? commit.parentIds.filter((id) => commitIdSet.has(id)) : [];

    if (parents.length > 0) {
      activeLanes[lane] = parents[0];
      if (!laneByCommit.has(parents[0])) {
        laneByCommit.set(parents[0], lane);
      }

      for (let i = 1; i < parents.length; i += 1) {
        const parentId = parents[i];
        if (laneByCommit.has(parentId)) {
          continue;
        }
        const parentLane = reserveFreeLane();
        activeLanes[parentLane] = parentId;
        laneByCommit.set(parentId, parentLane);
      }
    } else {
      activeLanes[lane] = "";
    }

    for (let i = activeLanes.length - 1; i >= 0; i -= 1) {
      if (activeLanes[i]) {
        break;
      }
      activeLanes.pop();
    }
  });

  return { laneByCommit, rowByCommit };
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function toRelativeTime(input) {
  if (!input) {
    return "unknown";
  }
  const ts = new Date(input).getTime();
  if (!Number.isFinite(ts)) {
    return "unknown";
  }

  const deltaSec = Math.floor((Date.now() - ts) / 1000);
  if (deltaSec < 60) {
    return `${deltaSec}s ago`;
  }
  const deltaMin = Math.floor(deltaSec / 60);
  if (deltaMin < 60) {
    return `${deltaMin}m ago`;
  }
  const deltaH = Math.floor(deltaMin / 60);
  if (deltaH < 24) {
    return `${deltaH}h ago`;
  }
  const deltaD = Math.floor(deltaH / 24);
  if (deltaD < 30) {
    return `${deltaD}d ago`;
  }
  const deltaMo = Math.floor(deltaD / 30);
  if (deltaMo < 12) {
    return `${deltaMo}mo ago`;
  }
  return `${Math.floor(deltaMo / 12)}y ago`;
}

function activateTab(panelId) {
  elements.tabButtons.forEach((button) => {
    const active = button.dataset.tabTarget === panelId;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });

  elements.tabPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.id === panelId);
  });
}

function activateAppTab(panelId) {
  elements.appTabButtons.forEach((button) => {
    const active = button.dataset.appTabTarget === panelId;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });

  elements.appTabPanels.forEach((panel) => {
    panel.classList.toggle("active", panel.id === panelId);
  });
}

function renderCommitGraphSvg(commits, branchHeads, mergeRequests = [], preferredBranch = "") {
  const normalizedCommits = normalizeCommits(commits);
  if (!normalizedCommits || normalizedCommits.length === 0) {
    return "No commits found.";
  }

  const preferredHead = (branchHeads || []).find((head) => head && head.name === preferredBranch);
  const preferredHeadCommitId = preferredHead ? preferredHead.commitId : "";
  const { laneByCommit, rowByCommit } = assignLanes(normalizedCommits, preferredHeadCommitId);
  const compactLaneByCommit = compactLaneAssignments(laneByCommit, rowByCommit, preferredHeadCommitId);
  const lanePalette = ["#d43f3a", "#2574a9", "#2c9f45", "#9c27b0", "#ff9800", "#009688", "#607d8b", "#795548"];
  const rowGap = 28;
  const laneGap = 26;
  const topPad = 48;
  const leftPad = 26;
  const labelX = 220;

  const maxLane = normalizedCommits.reduce((max, commit) => Math.max(max, compactLaneByCommit.get(commit.id) || 0), 0);
  const width = Math.max(980, labelX + 680, leftPad + (maxLane + 1) * laneGap + 120);
  const height = topPad + normalizedCommits.length * rowGap + 30;

  const branchLabelByCommit = new Map();
  (branchHeads || []).forEach((head) => {
    if (!head || !head.commitId) {
      return;
    }
    if (!branchLabelByCommit.has(head.commitId)) {
      branchLabelByCommit.set(head.commitId, []);
    }
    branchLabelByCommit.get(head.commitId).push(head.name);
  });

  const mrByCommit = new Map();
  (mergeRequests || []).forEach((mr) => {
    const key = mr.mergeCommitSha || mr.squashCommitSha || mr.sha;
    if (!key) {
      return;
    }
    if (!mrByCommit.has(key)) {
      mrByCommit.set(key, []);
    }
    mrByCommit.get(key).push(mr);
  });

  const laneLines = [];
  for (let lane = 0; lane <= maxLane; lane += 1) {
    const x = leftPad + lane * laneGap;
    laneLines.push(`<line x1="${x}" y1="8" x2="${x}" y2="${height - 10}" stroke="#e2e8f3" stroke-width="1" />`);
  }

  const edges = [];
  const nodes = [];
  const labels = [];

  labels.push(`<text x="12" y="16" font-family="IBM Plex Sans, Segoe UI, sans-serif" font-size="12" fill="#334155">Legend: solid = first parent, dashed = merge parent, double-ring = merge commit, branch-head names are shown near graph nodes</text>`);

  normalizedCommits.forEach((commit, row) => {
    const x = leftPad + (compactLaneByCommit.get(commit.id) || 0) * laneGap;
    const y = topPad + row * rowGap;
    const color = lanePalette[(compactLaneByCommit.get(commit.id) || 0) % lanePalette.length];
    const parents = Array.isArray(commit.parentIds) ? commit.parentIds : [];

    parents.forEach((parentId, parentIndex) => {
      const parentRow = rowByCommit.get(parentId);
      const parentLane = compactLaneByCommit.get(parentId);
      if (parentRow === undefined || parentLane === undefined) {
        if (parentIndex > 0) {
          const offX = x + 36 + parentIndex * 10;
          const offY = y + 12;
          edges.push(`<path d="M ${x} ${y} C ${x + 18} ${y}, ${offX - 8} ${offY}, ${offX} ${offY}" stroke="#b91c1c" stroke-width="2" fill="none" stroke-dasharray="4 4" />`);
          labels.push(`<text x="${offX + 5}" y="${offY + 4}" font-family="IBM Plex Mono, Menlo, monospace" font-size="11" fill="#b91c1c">merge parent not in window</text>`);
        }
        return;
      }

      const px = leftPad + parentLane * laneGap;
      const py = topPad + parentRow * rowGap;
      const edgeColor = lanePalette[parentLane % lanePalette.length];
      const dash = parentIndex > 0 ? " stroke-dasharray=\"5 4\"" : "";
      edges.push(`<path d="M ${x} ${y} C ${x} ${(y + py) / 2}, ${px} ${(y + py) / 2}, ${px} ${py}" stroke="${edgeColor}" stroke-width="2" fill="none"${dash} />`);
    });

    const isMergeCommit = parents.length > 1;
    nodes.push(`<circle cx="${x}" cy="${y}" r="5" fill="${color}" />`);
    if (isMergeCommit) {
      nodes.push(`<circle cx="${x}" cy="${y}" r="8" fill="none" stroke="${color}" stroke-width="1.5" />`);
    }

    const title = escapeHtml(commit.title || "");
    const shortId = escapeHtml(commit.shortId || "");
    const authored = commit.authoredDate ? new Date(commit.authoredDate).toLocaleString() : "";
    const author = escapeHtml(commit.authorName || "");

    let branchBadges = "";
    const headBranches = branchLabelByCommit.get(commit.id) || [];
    if (headBranches.length > 0) {
      branchBadges = ` [${escapeHtml(headBranches.join(", "))}]`;
      const branchInline = headBranches.slice(0, 2).join(", ");
      const extraCount = headBranches.length > 2 ? ` +${headBranches.length - 2}` : "";
      labels.push(
        `<text x="${x + 10}" y="${y - 7}" font-family="IBM Plex Sans, Segoe UI, sans-serif" font-size="10" fill="${color}">${escapeHtml(branchInline + extraCount)}</text>`
      );
    }

    const commitMrs = mrByCommit.get(commit.id) || [];
    const mrBadges = commitMrs.length > 0
      ? ` [${escapeHtml(commitMrs.map((mr) => `!${mr.iid} ${mr.sourceBranch}->${mr.targetBranch}`).join(", "))}]`
      : "";

    const relative = toRelativeTime(commit.authoredDate);
    const authorPart = author ? ` <${author}>` : "";

    labels.push(
      `<text x="${labelX}" y="${y + 4}" font-family="IBM Plex Mono, Menlo, monospace" font-size="12" fill="#1e293b">${shortId} -${branchBadges}${mrBadges} ${title} (${escapeHtml(relative)})${authorPart}${isMergeCommit ? " [merge]" : ""}</text>`
    );
  });

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">${laneLines.join("")}${edges.join("")}${nodes.join("")}${labels.join("")}</svg>`;
}

function renderCommitGraphText(commits, branchHeads, mergeRequests = []) {
  if (!commits || commits.length === 0) {
    return "No commits found.";
  }

  const { laneByCommit, rowByCommit } = assignLanes(commits);
  const maxLane = commits.reduce((max, commit) => Math.max(max, laneByCommit.get(commit.id) || 0), 0);

  const branchLabelByCommit = new Map();
  (branchHeads || []).forEach((head) => {
    if (!head || !head.commitId) {
      return;
    }
    if (!branchLabelByCommit.has(head.commitId)) {
      branchLabelByCommit.set(head.commitId, []);
    }
    branchLabelByCommit.get(head.commitId).push(head.name);
  });

  const mrByCommit = new Map();
  (mergeRequests || []).forEach((mr) => {
    const key = mr.mergeCommitSha || mr.squashCommitSha || mr.sha;
    if (!key) {
      return;
    }
    if (!mrByCommit.has(key)) {
      mrByCommit.set(key, []);
    }
    mrByCommit.get(key).push(mr);
  });

  const lines = [];

  const graphPrefix = (chars) => chars.join(" ");

  commits.forEach((commit) => {
    const lane = laneByCommit.get(commit.id) || 0;
    const parents = Array.isArray(commit.parentIds) ? commit.parentIds : [];

    const nodeChars = Array(maxLane + 1).fill(" ");
    for (let col = 0; col <= maxLane; col += 1) {
      nodeChars[col] = "|";
    }
    nodeChars[lane] = "*";

    const heads = (branchLabelByCommit.get(commit.id) || []).slice().sort((a, b) => a.localeCompare(b));
    const mrItems = (mrByCommit.get(commit.id) || []).map((mr) => `!${mr.iid}`);
    const decorations = [...heads, ...mrItems];
    const decoText = decorations.length > 0 ? `(${decorations.join(", ")}) ` : "";
    const relative = toRelativeTime(commit.authoredDate);
    const title = commit.title || "";
    const author = commit.authorName || "";

    lines.push(`${graphPrefix(nodeChars)} ${commit.shortId || commit.id.slice(0, 8)} - ${decoText}${title} (${relative}) <${author}>`);

    if (parents.length > 0) {
      const connectorChars = Array(maxLane + 1).fill(" ");
      for (let col = 0; col <= maxLane; col += 1) {
        connectorChars[col] = "|";
      }

      parents.forEach((parentId, index) => {
        const pLane = rowByCommit.has(parentId) ? (laneByCommit.get(parentId) || lane) : lane;
        if (index === 0) {
          connectorChars[lane] = "|";
          if (pLane !== lane) {
            connectorChars[lane] = pLane > lane ? "\\" : "/";
          }
          return;
        }

        if (pLane > lane) {
          connectorChars[lane] = "\\";
          for (let col = lane + 1; col < pLane; col += 1) {
            connectorChars[col] = "_";
          }
          connectorChars[pLane] = "/";
        } else if (pLane < lane) {
          connectorChars[lane] = "/";
          for (let col = pLane + 1; col < lane; col += 1) {
            connectorChars[col] = "_";
          }
          connectorChars[pLane] = "\\";
        }
      });

      lines.push(graphPrefix(connectorChars));
    }
  });

  return lines.join("\n");
}

function renderMergeEvents(mergeRequests) {
  if (!mergeRequests || mergeRequests.length === 0) {
    elements.mergeEvents.innerHTML = "<strong>Merge Requests in graph window</strong><div>No merged MRs matched the currently loaded commits.</div>";
    return;
  }

  const items = mergeRequests
    .slice(0, 40)
    .map((mr) => {
      const source = escapeHtml(mr.sourceBranch || "?");
      const target = escapeHtml(mr.targetBranch || "?");
      const title = escapeHtml(mr.title || "");
      const iid = Number(mr.iid);
      const mergedAt = mr.mergedAt ? new Date(mr.mergedAt).toLocaleString() : "";
      const link = mr.webUrl
        ? `<a href="${escapeHtml(mr.webUrl)}" target="_blank" rel="noreferrer">!${iid}</a>`
        : `!${iid}`;
      return `<li>${link} ${source} -> ${target} - ${title}${mergedAt ? ` (${escapeHtml(mergedAt)})` : ""}</li>`;
    })
    .join("");

  elements.mergeEvents.innerHTML = `<strong>Merge Requests in graph window</strong><ul>${items}</ul>`;
}

function setCommitGraphOutput(content) {
  const text = String(content || "");
  const isSvg = text.trimStart().startsWith("<svg");

  if (isSvg) {
    lastCommitGraphSvg = text;
    elements.commitGraph.innerHTML = text;
    elements.commitGraphSvgSource.value = text;
    elements.copyGraphSvgBtn.disabled = false;
    elements.downloadGraphSvgBtn.disabled = false;
    return;
  }

  lastCommitGraphSvg = "";
  elements.commitGraph.textContent = text || "No graph output.";
  elements.commitGraphSvgSource.value = "";
  elements.copyGraphSvgBtn.disabled = true;
  elements.downloadGraphSvgBtn.disabled = true;
}

function renderTreeProjectOptions(projects) {
  const previous = elements.repoProjectSelect.value;
  const previousBranch = elements.repoBranchSelect.value;
  elements.repoProjectSelect.innerHTML = "";

  if (!projects || projects.length === 0) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "No projects available";
    elements.repoProjectSelect.appendChild(option);
    elements.repoProjectSelect.disabled = true;
    elements.repoBranchSelect.innerHTML = "";
    elements.repoBranchSelect.disabled = true;
    elements.loadTreeBtn.disabled = true;
    elements.loadGraphBtn.disabled = true;
    return;
  }

  elements.repoProjectSelect.disabled = false;
  elements.loadTreeBtn.disabled = false;
  elements.loadGraphBtn.disabled = false;

  projects.forEach((project) => {
    const option = document.createElement("option");
    option.value = projectKey(project);
    const entry = appState.entries.find((item) => item.projectKey === projectKey(project));
    option.textContent = `${projectDisplayName(project)} (${entry?.repositoryId || project.repositoryId || project.id}) — ${connectionName(project.connectionId)}`;
    elements.repoProjectSelect.appendChild(option);
  });

  if (previous && projects.some((project) => projectKey(project) === previous)) {
    elements.repoProjectSelect.value = previous;
  }

  updateRepoBranchSelect(previous === elements.repoProjectSelect.value ? previousBranch : "");
}

async function updateRepoBranchSelect(preselected = "") {
  const projectId = String(elements.repoProjectSelect.value || "").trim();
  elements.repoBranchSelect.innerHTML = "";

  if (!projectId) {
    elements.repoBranchSelect.disabled = true;
    return;
  }

  elements.repoBranchSelect.disabled = true;

  try {
    const branches = await cachedBranches(referenceFromKey(projectId));
    if (elements.repoProjectSelect.value !== projectId) return;

    const preferred = branches.includes(preselected) ? preselected
      : branches.includes("main") ? "main" : branches.includes("master") ? "master" : (branches[0] || "");
    const ordered = preferred ? [preferred, ...branches.filter((item) => item !== preferred)] : branches;

    ordered.forEach((branch) => {
      const option = document.createElement("option");
      option.value = branch;
      option.textContent = branch;
      elements.repoBranchSelect.appendChild(option);
    });

    if (ordered.length === 0) {
      const fallback = document.createElement("option");
      fallback.value = "";
      fallback.textContent = "No branches found";
      elements.repoBranchSelect.appendChild(fallback);
      elements.repoBranchSelect.disabled = true;
    } else {
      elements.repoBranchSelect.value = preferred;
      elements.repoBranchSelect.disabled = false;
    }
  } catch (error) {
    showError(error);
    elements.repoBranchSelect.disabled = true;
  }
}

async function loadBranchesForProject(reference, preferredBranch = "") {
  elements.loadBranchesBtn.disabled = true;
  try {
    const branches = await cachedBranches(reference);
    if (reference.id !== elements.projectIdInput.value.trim() || reference.connectionId !== elements.projectConnection.value) return;
    elements.projectBranchesInput.replaceChildren();
    for (const branch of [...new Set(["latest", ...branches])]) {
      elements.projectBranchesInput.add(new Option(branch === "latest" ? "latest (all branches)" : branch, branch));
    }
    elements.projectBranchesInput.value = branches.includes(preferredBranch) ? preferredBranch
      : branches.includes("main") ? "main" : "latest";
  } finally {
    elements.loadBranchesBtn.disabled = false;
  }
}

function branchControl(reference, branch) {
  return `<select data-branch-select="1" data-project-key="${escapeHtml(projectKey(reference))}" data-current-branch="${escapeHtml(branch)}" aria-label="Change monitored branch">
    <option value="${escapeHtml(branch)}">${escapeHtml(branch)}</option></select>`;
}

function pauseControl(reference, branch) {
  const paused = pausedEntrySet().has(monitorEntryKey(reference, branch));
  return `<button data-action="pause" data-project-key="${escapeHtml(projectKey(reference))}" data-branch="${escapeHtml(branch)}" data-paused="${paused}">${paused ? "Resume" : "Pause"}</button>`;
}

function statusText(entry) {
  return `${entry.error ? "error" : entry.pipelineStatus || "unknown"}${entry.isOngoing ? " (ongoing)" : ""}`;
}

function renderJobs(entry, mode = appState.config.ui.jobDisplay) {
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

function fillBranchSelectors(table) {
  table.querySelectorAll("select[data-branch-select]").forEach(async (select) => {
    try {
      const branches = await cachedBranches(referenceFromKey(select.dataset.projectKey));
      if (!select.isConnected) return;
      const current = select.dataset.currentBranch;
      select.replaceChildren();
      for (const branch of [...new Set([current, "latest", ...branches])]) {
        select.add(new Option(branch === "latest" ? "latest (all branches)" : branch, branch));
      }
      select.value = current;
    } catch (error) {
      select.title = error.message;
      // Keep the selected branch on API failure rather than silently switching.
    }
  });
}

function renderProjects(projects) {
  const showJobs = appState.config.ui.jobDisplay !== "off";
  elements.projectsTable.innerHTML = "";
  for (const project of projects) {
    for (const branch of project.branches) {
      const entry = appState.entries.find((item) => item.projectKey === projectKey(project) && item.branch === branch) || {};
      const light = statusToLight(entry.pipelineStatus);
      const row = document.createElement("tr");
      row.innerHTML = `
        <td>${repoIcon(project)}</td>
        <td><span class="pill ${light}">${light.toUpperCase()}</span></td>
        <td class="break" title="${escapeHtml(entry.projectName || project.name || project.id)}">${escapeHtml(projectDisplayName(project))}</td>
        <td class="break" title="${escapeHtml(project.id)}">${escapeHtml(entry.repositoryId || project.repositoryId || project.id)}</td>
        <td class="break">${escapeHtml(connectionName(project.connectionId))}</td>
        <td>${escapeHtml(entry.branchDisplay || branch)}</td>
        <td title="${escapeHtml(entry.error || "")}">${escapeHtml(statusText(entry))}</td>
        ${showJobs ? `<td data-jobs-cell>${renderJobs(entry)}</td>` : ""}
        <td><div class="action-controls">${branchControl(project, branch)}${pauseControl(project, branch)}
          <button data-action="remove" data-project-key="${escapeHtml(projectKey(project))}" data-branch="${escapeHtml(branch)}">Remove</button>
        </div></td>`;
      elements.projectsTable.appendChild(row);
    }
  }
  if (!projects.length) elements.projectsTable.innerHTML = `<tr><td colspan="${showJobs ? 9 : 8}">No projects configured yet.</td></tr>`;
  fillBranchSelectors(elements.projectsTable);
}

function renderStatuses(entries) {
  const showJobs = appState.config.ui.jobDisplay !== "off";
  elements.statusTable.innerHTML = "";
  for (const entry of entries.slice().sort((a, b) => `${a.connectionName}:${a.projectId}:${a.branch}`.localeCompare(`${b.connectionName}:${b.projectId}:${b.branch}`))) {
    const light = statusToLight(entry.pipelineStatus);
    const reference = { connectionId: entry.connectionId, id: entry.projectId };
    const row = document.createElement("tr");
    const safeUrl = /^https?:\/\//i.test(entry.pipelineWebUrl || "") ? escapeHtml(entry.pipelineWebUrl) : "";
    const details = entry.isPaused ? "Monitoring paused" : entry.error ? `Error: ${escapeHtml(entry.error)}`
      : safeUrl ? `<a href="${safeUrl}" target="_blank" rel="noreferrer">${entry.provider === "github" ? "Actions run" : "Pipeline"} #${escapeHtml(entry.pipelineId || "?")}</a>` : "No pipeline found";
    row.innerHTML = `
      <td>${repoIcon(entry)}</td>
      <td><span class="pill ${light}">${light.toUpperCase()}</span></td>
      <td class="break" title="${escapeHtml(entry.projectName || entry.projectId)}">${escapeHtml(projectName(entry, appState.config.ui.showFullPath))}</td>
      <td class="break" title="${escapeHtml(entry.projectId)}">${escapeHtml(entry.repositoryId || entry.projectId)}</td>
      <td class="break">${escapeHtml(connectionName(entry.connectionId))}</td>
      <td>${branchControl(reference, entry.branch)}${entry.branchDisplay !== entry.branch ? `<div class="subnote">${escapeHtml(entry.branchDisplay)}</div>` : ""}</td>
      <td>${escapeHtml(statusText(entry))}</td>
      ${showJobs ? `<td data-jobs-cell>${renderJobs(entry)}</td>` : ""}
      <td>${entry.updatedAt ? escapeHtml(new Date(entry.updatedAt).toLocaleString()) : "-"}</td>
      <td>${pauseControl(reference, entry.branch)}</td>
      <td class="break">${details}</td>`;
    elements.statusTable.appendChild(row);
  }
  if (!entries.length) elements.statusTable.innerHTML = `<tr><td colspan="${showJobs ? 11 : 10}">No project branches to monitor.</td></tr>`;
  fillBranchSelectors(elements.statusTable);
}

function renderConnectionForm() {
  const connection = appState.config.connections.find((item) => item.id === elements.connectionSelect.value);
  elements.connectionName.value = connection?.name || "";
  elements.connectionProvider.value = connection?.provider || "gitlab";
  elements.connectionOwner.value = connection?.owner || "";
  elements.connectionOwnerFields.hidden = elements.connectionProvider.value !== "github";
  elements.apiBaseInput.value = connection?.apiBaseUrl || "https://gitlab.com/api/v4";
  elements.connectionEnv.value = connection ? connection.envToken : "TOKEN";
  elements.tokenInput.value = "";
  elements.clearTokenInput.checked = false;
  elements.removeConnectionBtn.disabled = !connection;
  elements.connectionTokenState.textContent = connection
    ? `Token active: ${connection.hasToken ? "Yes" : "No"} · source: ${connection.tokenSource}. Blank token keeps the saved value on the same server.`
    : "New connection: token is optional for public repositories.";
}

function renderConnections(connections) {
  const signature = JSON.stringify(connections);
  if (signature === renderedConnectionState) return;
  const firstRender = !renderedConnectionState;
  renderedConnectionState = signature;
  for (const select of [elements.connectionSelect, elements.projectConnection]) {
    const previous = select.value;
    select.replaceChildren();
    if (select === elements.connectionSelect) select.add(new Option("New connection…", ""));
    for (const connection of connections) select.add(new Option(`${connection.name} (${connection.provider})`, connection.id));
    if (connections.some((item) => item.id === previous)) select.value = previous;
    else if (firstRender && connections.length) select.value = connections[0].id;
  }
  elements.submitProjectBtn.disabled = !connections.length;
  elements.loadBranchesBtn.disabled = !connections.length;
  renderConnectionForm();
  syncRepositoryBrowser();
}

function renderState(payload) {
  appState = payload;
  const { config, entries, generatedAt, autoLaunchSupported, updateOffer } = payload;
  renderConnections(config.connections);
  if (document.activeElement !== elements.pollIntervalInput) elements.pollIntervalInput.value = String(config.pollIntervalSec);
  elements.showFullPath.checked = config.ui.showFullPath;
  const version = payload.appVersion || updateOffer?.currentVersion || "Unknown";
  elements.appVersion.textContent = `Version ${version}${payload.isPackaged === false ? " (development)" : ""}`;
  elements.currentVersion.textContent = version;
  elements.updateSource.value = config.ui.updateSource;
  elements.jobDisplay.value = config.ui.jobDisplay;
  elements.jobCirclesLegend.hidden = config.ui.jobDisplay !== "circles";
  document.querySelectorAll("th[data-jobs-column]").forEach((header) => { header.hidden = config.ui.jobDisplay === "off"; });
  const aggregate = payload.aggregate || "gray";
  elements.overallStatus.className = `pill ${aggregate}`;
  elements.overallStatus.textContent = `Overall: ${aggregate.toUpperCase()}`;
  elements.launchOnStartupInput.checked = Boolean(config.ui && config.ui.launchOnStartup);
  if (document.activeElement !== elements.updatePathInput) elements.updatePathInput.value = String((config.ui && config.ui.updatePath) || "");
  elements.launchOnStartupInput.disabled = !autoLaunchSupported;
  elements.saveStartupBtn.disabled = !autoLaunchSupported;
  elements.startupSupportNote.textContent = autoLaunchSupported
    ? ""
    : "Auto launch is available in packaged builds on macOS and Windows.";
  elements.lastUpdate.textContent = generatedAt ? new Date(generatedAt).toLocaleString() : "-";
  renderUpdateOffer(updateOffer);

  renderProjects(config.projects);
  renderTreeProjectOptions(config.projects);
  renderStatuses(entries);
}

async function refreshState() {
  const payload = await window.monitorApi.getState();
  renderState(payload);
}

elements.refreshBtn.addEventListener("click", async () => {
  await window.monitorApi.refresh();
  await refreshState();
});

elements.connectionSelect.addEventListener("change", renderConnectionForm);
elements.connectionProvider.addEventListener("change", () => {
  elements.connectionOwnerFields.hidden = elements.connectionProvider.value !== "github";
  elements.apiBaseInput.value = elements.connectionProvider.value === "github"
    ? "https://api.github.com" : "https://gitlab.com/api/v4";
  elements.connectionEnv.value = elements.connectionProvider.value === "github" ? "GITHUB_TOKEN" : "TOKEN";
});
elements.connectionForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.appError.hidden = true;
  const selected = elements.connectionSelect.value;
  const result = await window.monitorApi.saveConnection({
    id: selected, name: elements.connectionName.value, provider: elements.connectionProvider.value,
    owner: elements.connectionOwner.value,
    apiBaseUrl: elements.apiBaseInput.value, token: elements.tokenInput.value,
    clearToken: elements.clearTokenInput.checked, envToken: elements.connectionEnv.value.trim()
  });
  elements.tokenInput.value = "";
  repoBranchesCache.clear();
  syncRepositoryBrowser(true);
  await refreshState();
  elements.connectionSelect.value = selected || result.connections.at(-1).id;
  renderConnectionForm();
});
elements.removeConnectionBtn.addEventListener("click", async () => {
  elements.appError.hidden = true;
  await window.monitorApi.removeConnection(elements.connectionSelect.value);
  repoBranchesCache.clear();
  await refreshState();
});
elements.showFullPath.addEventListener("change", async () => {
  await window.monitorApi.setShowFullPath(elements.showFullPath.checked);
  await refreshState();
});

elements.jobDisplay.addEventListener("change", async () => {
  elements.jobDisplay.disabled = true;
  try {
    await window.monitorApi.setJobDisplay(elements.jobDisplay.value);
  } catch (error) {
    elements.appError.textContent = error.message || "Failed to save job display setting";
    elements.appError.hidden = false;
  } finally {
    await refreshState();
    elements.jobDisplay.disabled = false;
  }
});

for (const table of [elements.projectsTable, elements.statusTable]) {
  table.addEventListener("change", async (event) => {
    const select = event.target.closest("select[data-branch-select]");
    if (!select) return;
    const reference = referenceFromKey(select.dataset.projectKey);
    const project = appState.config.projects.find((item) => projectKey(item) === projectKey(reference));
    const branches = [...new Set(project.branches.map((branch) => branch === select.dataset.currentBranch ? select.value : branch))];
    select.disabled = true;
    try {
      await window.monitorApi.setProjectBranches({ ...reference, branches });
      await refreshState();
    } finally {
      select.disabled = false;
    }
  });
  table.addEventListener("click", async (event) => {
    const button = event.target.closest("button[data-action]");
    if (!button) return;
    const reference = referenceFromKey(button.dataset.projectKey);
    const branch = button.dataset.branch;
    button.disabled = true;
    try {
      if (button.dataset.action === "pause") {
        await window.monitorApi.setBranchPaused({ ...reference, branch, paused: button.dataset.paused !== "true" });
      } else {
        const project = appState.config.projects.find((item) => projectKey(item) === projectKey(reference));
        const remaining = project.branches.filter((item) => item !== branch);
        if (remaining.length) await window.monitorApi.setProjectBranches({ ...reference, branches: remaining });
        else await window.monitorApi.removeProject(reference);
      }
      await refreshState();
    } finally {
      button.disabled = false;
    }
  });
}

elements.savePollBtn.addEventListener("click", async () => {
  await window.monitorApi.setPollInterval(Number(elements.pollIntervalInput.value));
  await refreshState();
});

elements.saveStartupBtn.addEventListener("click", async () => {
  await window.monitorApi.setLaunchOnStartup(Boolean(elements.launchOnStartupInput.checked));
  await refreshState();
});

elements.saveUpdatePathBtn.addEventListener("click", async () => {
  await runUpdateAction(() => window.monitorApi.setUpdatePath(elements.updatePathInput.value));
});

elements.updateSource.addEventListener("change", async () => {
  await runUpdateAction(() => window.monitorApi.setUpdateSource(elements.updateSource.value));
});

elements.checkUpdateBtn.addEventListener("click", async () => {
  await runUpdateAction(() => window.monitorApi.checkUpdate());
});

elements.installUpdateBtn.addEventListener("click", async () => {
  await runUpdateAction(() => window.monitorApi.installUpdate());
});

elements.addProjectForm.addEventListener("submit", async (event) => {
  event.preventDefault();

  const selectedBranch = String(elements.projectBranchesInput.value || "").trim();

  const payload = {
    connectionId: elements.projectConnection.value,
    id: elements.projectIdInput.value,
    branches: [selectedBranch || "main"]
  };

  await window.monitorApi.addProject(payload);

  elements.projectIdInput.value = "";
  elements.repositorySelect.value = "";
  resetAddBranches();
  elements.submitProjectBtn.textContent = "Add";
  await refreshState();
});

elements.loadBranchesBtn.addEventListener("click", async () => {
  const projectId = elements.projectIdInput.value.trim();
  if (!projectId) {
    return;
  }
  await loadBranchesForProject({ id: projectId, connectionId: elements.projectConnection.value });
});

function resetAddBranches(branch = "main") {
  elements.projectBranchesInput.replaceChildren(new Option(branch, branch));
}
elements.projectConnection.addEventListener("change", () => {
  elements.projectIdInput.value = "";
  resetAddBranches();
  syncRepositoryBrowser();
});
elements.projectIdInput.addEventListener("input", () => {
  elements.repositorySelect.value = "";
  resetAddBranches();
});
elements.loadRepositoriesBtn.addEventListener("click", loadRepositories);
elements.repositorySelect.addEventListener("change", async () => {
  const repo = discoveredRepositories.find((item) => item.id === elements.repositorySelect.value);
  if (!repo) return;
  elements.projectIdInput.value = repo.id;
  resetAddBranches(repo.defaultBranch || "main");
  await loadBranchesForProject({ id: repo.id, connectionId: elements.projectConnection.value }, repo.defaultBranch);
});
elements.repoProjectSelect.addEventListener("change", async () => {
  await updateRepoBranchSelect();
  elements.branchTreeGraph.textContent = "Project changed. Click Load Branch Tree.";
  setCommitGraphOutput("Project changed. Click Load Commit Graph.");
  elements.mergeEvents.textContent = "";
});

elements.loadTreeBtn.addEventListener("click", async () => {
  const projectId = String(elements.repoProjectSelect.value || "").trim();
  const selectedBranch = String(elements.repoBranchSelect.value || "").trim();
  if (!projectId) {
    elements.branchTreeGraph.textContent = "No project selected.";
    return;
  }

  elements.loadTreeBtn.disabled = true;
  elements.loadTreeBtn.textContent = "Loading...";

  try {
    const result = await window.monitorApi.listBranches(referenceFromKey(projectId));
    const allBranches = result.branches || [];
    let filteredBranches = allBranches;

    if (selectedBranch) {
      if (selectedBranch.includes("/")) {
        const family = selectedBranch.split("/")[0];
        filteredBranches = allBranches.filter((branch) => branch === selectedBranch || branch.startsWith(`${family}/`));
      } else {
        filteredBranches = allBranches;
      }

      if (filteredBranches.length === 0) {
        filteredBranches = [selectedBranch];
      }
    }

    elements.branchTreeGraph.innerHTML = renderBranchTreeSvg(filteredBranches);
  } catch (error) {
    elements.branchTreeGraph.textContent = `Failed to load branch tree: ${error.message || error}`;
  } finally {
    elements.loadTreeBtn.disabled = false;
    elements.loadTreeBtn.textContent = "Load Branch Tree";
  }
});

elements.loadGraphBtn.addEventListener("click", async () => {
  const projectId = String(elements.repoProjectSelect.value || "").trim();
  const selectedBranch = String(elements.repoBranchSelect.value || "").trim();
  if (!projectId) {
    setCommitGraphOutput("No project selected.");
    return;
  }

  const limit = Math.max(20, Math.min(300, Number(elements.graphLimitInput.value) || 160));
  elements.loadGraphBtn.disabled = true;
  elements.loadGraphBtn.textContent = "Loading...";

  try {
    const result = await window.monitorApi.getCommitGraph({ ...referenceFromKey(projectId), limit, branch: selectedBranch });

    const commitIds = new Set((result.commits || []).map((commit) => commit.id));
    const matchedMergeRequests = (result.mergedMergeRequests || []).filter((mr) =>
      commitIds.has(mr.mergeCommitSha) || commitIds.has(mr.squashCommitSha) || commitIds.has(mr.sha)
    );

    setCommitGraphOutput(renderCommitGraphSvg(
      result.commits || [],
      result.branchHeads || [],
      matchedMergeRequests,
      selectedBranch
    ));

    renderMergeEvents(matchedMergeRequests);
  } catch (error) {
    setCommitGraphOutput(`Failed to load commit graph: ${error.message || error}`);
    elements.mergeEvents.textContent = "";
  } finally {
    elements.loadGraphBtn.disabled = false;
    elements.loadGraphBtn.textContent = "Load Commit Graph";
  }
});

elements.copyGraphSvgBtn.addEventListener("click", async () => {
  if (!lastCommitGraphSvg) {
    return;
  }

  try {
    await navigator.clipboard.writeText(lastCommitGraphSvg);
    elements.copyGraphSvgBtn.textContent = "Copied";
    setTimeout(() => {
      elements.copyGraphSvgBtn.textContent = "Copy SVG";
    }, 1200);
  } catch {
    elements.copyGraphSvgBtn.textContent = "Copy failed";
    setTimeout(() => {
      elements.copyGraphSvgBtn.textContent = "Copy SVG";
    }, 1500);
  }
});

elements.downloadGraphSvgBtn.addEventListener("click", () => {
  if (!lastCommitGraphSvg) {
    return;
  }

  const blob = new Blob([lastCommitGraphSvg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "commit-graph.svg";
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
});

elements.tabButtons.forEach((button) => {
  button.addEventListener("click", () => {
    activateTab(button.dataset.tabTarget);
  });
});

elements.appTabButtons.forEach((button) => {
  button.addEventListener("click", () => {
    activateAppTab(button.dataset.appTabTarget);
  });
});

elements.copyGraphSvgBtn.disabled = true;
elements.downloadGraphSvgBtn.disabled = true;

window.monitorApi.onStatusUpdate((payload) => {
  renderState(payload);
});

refreshState();
