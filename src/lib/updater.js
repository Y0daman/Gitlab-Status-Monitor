const fs = require("node:fs/promises");
const path = require("node:path");
const { createHash } = require("node:crypto");
const semver = require("semver");

const REPOSITORY = "Y0daman/Gitlab-Status-Monitor";
const RELEASES_URL = `https://github.com/${REPOSITORY}/releases`;
const LATEST_RELEASE_API = `https://api.github.com/repos/${REPOSITORY}/releases/latest`;
const CHECK_INTERVAL_MS = 30 * 60 * 1000;
const MAX_DOWNLOAD_BYTES = 512 * 1024 * 1024;
const CDN_HOSTS = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com", "github-releases.githubusercontent.com"]);

function releaseVersion(tag) {
  return semver.valid(String(tag || "").replace(/^v/, ""));
}

function installerNames(version, platform, arch) {
  if (platform === "darwin" && ["arm64", "x64"].includes(arch)) {
    const base = `GitLab.Status.Monitor-${version}${arch === "arm64" ? "-arm64" : ""}`;
    return [`${base}.pkg`, `${base}.dmg`];
  }
  if (platform === "win32" && arch === "x64") return [`GitLab.Status.Monitor.Setup.${version}.exe`];
  if (platform === "linux" && arch === "x64") {
    return [`GitLab.Status.Monitor-${version}.AppImage`, `gitlab-status-monitor_${version}_amd64.deb`];
  }
  return [];
}

function trustedAssetUrl(value, tag, name) {
  try {
    const url = new URL(value);
    return url.origin === "https://github.com" && !url.username && !url.password && !url.search && !url.hash
      && decodeURIComponent(url.pathname) === `/${REPOSITORY}/releases/download/${tag}/${name}` ? url.href : "";
  } catch {
    return "";
  }
}

function selectReleaseAsset(release, platform, arch) {
  const version = releaseVersion(release.tag_name);
  const assets = Array.isArray(release.assets) ? release.assets : [];
  for (const name of installerNames(version, platform, arch)) {
    const asset = assets.find((item) => item?.name === name && item.state === "uploaded");
    if (!asset) continue;
    const url = trustedAssetUrl(asset.browser_download_url, release.tag_name, name);
    if (!url || !Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_DOWNLOAD_BYTES) {
      throw new Error("Invalid GitHub installer URL or size");
    }
    if (!/^sha256:[a-f0-9]{64}$/i.test(asset.digest || "")) {
      throw new Error("GitHub installer is missing a SHA-256 digest. Use the release page for a manual download.");
    }
    return { name, url, size: asset.size, digest: asset.digest.toLowerCase() };
  }
  return null;
}

async function fetchGitHubRelease({ currentVersion, platform, arch, fetchImpl }) {
  const response = await fetchImpl(LATEST_RELEASE_API, {
    headers: { Accept: "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28" },
    redirect: "error", signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) {
    if ([403, 429].includes(response.status)) throw new Error("GitHub release check was rate-limited or denied. Try again later.");
    if (response.status === 404) throw new Error("No published GitHub release found");
    throw new Error(`GitHub release check failed (HTTP ${response.status})`);
  }
  let release;
  try {
    release = await response.json();
  } catch {
    throw new Error("Invalid JSON in GitHub release response");
  }
  const version = releaseVersion(release?.tag_name);
  if (!version || semver.prerelease(version) || release.draft || release.prerelease) {
    throw new Error("GitHub did not return a stable published release");
  }
  const releaseUrl = `${RELEASES_URL}/tag/${encodeURIComponent(release.tag_name)}`;
  const base = { latestVersion: version, releaseUrl };
  // Show the remote version even when this build is current or newer.
  if (!semver.gt(version, currentVersion)) return { ...base, available: false };
  let asset;
  try {
    asset = selectReleaseAsset(release, platform, arch);
  } catch (error) {
    return { ...base, available: false, error: error.message };
  }
  if (!asset) return { ...base, available: false, error: `No installer for ${platform}/${arch}. See the release page.` };
  return { ...base, available: true, fileName: asset.name, asset };
}

function localInstallerPriority(name, platform, arch) {
  const lower = name.toLowerCase();
  if (!["x64", "arm64"].includes(arch) || (platform !== "darwin" && arch !== "x64")) return -1;
  const arm = /(?:^|[-_.])(arm64|aarch64)(?=[-_.]|$)/i.test(name);
  if (arm !== (arch === "arm64") || /(?:^|[-_.])(ia32|x86|armv7l)(?=[-_.]|$)/i.test(name)) return -1;
  const extensions = { darwin: [".pkg", ".dmg"], win32: [".exe", ".msi"], linux: [".appimage", ".deb"] }[platform] || [];
  return extensions.findIndex((extension) => lower.endsWith(extension));
}

async function findLocalUpdate({ currentVersion, platform, arch, updatePath }) {
  if (!updatePath) throw new Error("Update path is not configured");
  let entries;
  try {
    entries = await fs.readdir(updatePath, { withFileTypes: true });
  } catch {
    throw new Error("Cannot read the local installer update path");
  }
  const candidates = entries.filter((entry) => entry.isFile()).map(({ name }) => ({
    name, version: semver.coerce(name)?.version, priority: localInstallerPriority(name, platform, arch)
  })).filter((item) => item.version && item.priority >= 0);
  candidates.sort((a, b) => semver.rcompare(a.version, b.version) || a.priority - b.priority);
  const best = candidates[0];
  return best ? {
    latestVersion: best.version, available: semver.gt(best.version, currentVersion),
    fileName: best.name, filePath: path.join(updatePath, best.name)
  } : { available: false };
}

async function downloadInstaller(asset, { directory, fetchImpl, onProgress = () => {} }) {
  if (!Number.isSafeInteger(asset.size) || asset.size <= 0 || asset.size > MAX_DOWNLOAD_BYTES
    || !/^sha256:[a-f0-9]{64}$/.test(asset.digest)
    || !/^[a-z0-9][a-z0-9._-]+$/i.test(asset.name) || path.basename(asset.name) !== asset.name) {
    throw new Error("Invalid installer download metadata");
  }
  // Only release URLs in this repository can start a download. Redirects are
  // followed anonymously and only to GitHub's HTTPS release-asset hosts.
  const initial = new URL(asset.url);
  const prefix = `/${REPOSITORY}/releases/download/`;
  if (initial.origin !== "https://github.com" || initial.username || initial.password || initial.search || initial.hash
    || !initial.pathname.startsWith(prefix) || decodeURIComponent(initial.pathname.split("/").pop()) !== asset.name) {
    throw new Error("Untrusted installer download URL");
  }
  const signal = AbortSignal.timeout(10 * 60 * 1000);
  let url = initial;
  let response;
  for (let redirects = 0; redirects <= 5; redirects += 1) {
    response = await fetchImpl(url.href, { redirect: "manual", signal, headers: { Accept: "application/octet-stream" } });
    if (![301, 302, 303, 307, 308].includes(response.status)) break;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location || redirects === 5) throw new Error("Invalid installer download redirect");
    const next = new URL(location, url);
    if (next.protocol !== "https:" || next.port || next.username || next.password
      || (!CDN_HOSTS.has(next.hostname) && next.origin !== initial.origin)
      || (next.origin === initial.origin && next.pathname !== initial.pathname)) {
      throw new Error("Untrusted installer download redirect");
    }
    url = next;
  }
  if (!response.ok || !response.body) throw new Error(`Installer download failed (HTTP ${response.status})`);
  if (/text\/html|application\/json/i.test(response.headers.get("content-type") || "")) {
    await response.body.cancel();
    throw new Error("GitHub returned a page instead of an installer");
  }
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null && Number(contentLength) !== asset.size) {
    await response.body.cancel();
    throw new Error("Installer size does not match GitHub release metadata");
  }
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const downloadDir = await fs.mkdtemp(path.join(directory, "download-"));
  const destination = path.join(downloadDir, asset.name);
  const partial = `${destination}.part`;
  let file;
  let bytes = 0;
  const hash = createHash("sha256");
  try {
    file = await fs.open(partial, "wx", 0o600);
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > asset.size || bytes > MAX_DOWNLOAD_BYTES) throw new Error("Installer exceeds its expected size");
      hash.update(chunk);
      await file.writeFile(chunk);
      onProgress(bytes, asset.size);
    }
    if (bytes !== asset.size) throw new Error("Installer download was incomplete");
    if (`sha256:${hash.digest("hex")}` !== asset.digest) throw new Error("Installer SHA-256 verification failed");
    await file.close();
    file = null;
    await fs.rename(partial, destination);
    return destination;
  } catch (error) {
    await file?.close().catch(() => {});
    await fs.unlink(partial).catch(() => {});
    throw error;
  }
}

class UpdateManager {
  constructor({ currentVersion, platform = process.platform, arch = process.arch, directory, openPath, showItemInFolder,
    fetchImpl = (...args) => fetch(...args), onChange = () => {}, now = Date.now }) {
    this.options = { currentVersion, platform, arch, directory, openPath, showItemInFolder, fetchImpl };
    this.onChange = onChange;
    this.now = now;
    this.revision = 0;
    this.lastCheck = -Infinity;
    this.configure({ source: "github", updatePath: "" });
  }

  configure({ source, updatePath }) {
    if (!["github", "local"].includes(source)) throw new Error("Invalid update source");
    if (this.source === source && this.updatePath === updatePath) return;
    if (this.installTask) throw new Error("Wait for the installer download to finish before changing update settings");
    this.source = source;
    this.updatePath = updatePath;
    this.revision += 1;
    this.lastCheck = -Infinity;
    this.state = {
      source, currentVersion: this.options.currentVersion, latestVersion: "", available: false,
      fileName: "", filePath: "", checkedPath: updatePath, releaseUrl: source === "github" ? RELEASES_URL : "",
      githubVersion: this.state?.githubVersion || "", githubReleaseUrl: this.state?.githubReleaseUrl || RELEASES_URL,
      status: "idle", checkedAt: "", progress: 0, error: ""
    };
    this.asset = null;
  }

  publish(fields) {
    this.state = { ...this.state, ...fields };
    this.onChange(this.state);
  }

  check(force = false) {
    if (this.installTask) return Promise.resolve(this.state);
    if (this.checkTask?.revision === this.revision) return this.checkTask.promise;
    if (!force && this.source === "github" && this.now() - this.lastCheck < CHECK_INTERVAL_MS) return Promise.resolve(this.state);
    const revision = this.revision;
    const options = { ...this.options, updatePath: this.updatePath };
    const source = this.source;
    this.publish({ status: "checking", error: "" });
    const promise = (async () => {
      try {
        if (!releaseVersion(options.currentVersion)) throw new Error("Current app version is not semantic");
        const result = await (source === "github" ? fetchGitHubRelease(options) : findLocalUpdate(options));
        if (revision !== this.revision) return this.state;
        const { asset, ...fields } = result;
        this.asset = asset || null;
        if (source === "github") Object.assign(fields, { githubVersion: fields.latestVersion, githubReleaseUrl: fields.releaseUrl });
        this.publish({ available: false, fileName: "", filePath: "", ...fields, status: "ready", checkedAt: new Date(this.now()).toISOString() });
      } catch (error) {
        if (revision === this.revision) {
          this.asset = null;
          this.publish({ available: false, status: "error", error: error.message || "Update check failed", checkedAt: new Date(this.now()).toISOString() });
        }
      } finally {
        if (revision === this.revision) this.lastCheck = this.now();
      }
      return this.state;
    })();
    this.checkTask = { revision, promise };
    promise.finally(() => { if (this.checkTask?.promise === promise) this.checkTask = null; });
    return promise;
  }

  install() {
    if (this.installTask) return this.installTask;
    const task = this.installCheckedUpdate();
    this.installTask = task;
    task.finally(() => { if (this.installTask === task) this.installTask = null; });
    return task;
  }

  async installCheckedUpdate() {
    try {
      await this.check(true);
      if (!this.state.available || this.state.error) throw new Error(this.state.error || "No newer compatible installer available");
      const revision = this.revision;
      let filePath = this.state.filePath;
      this.publish({ status: "downloading", progress: 0, error: "" });
      if (this.source === "github") {
        filePath = await downloadInstaller(this.asset, { ...this.options, onProgress: (bytes, total) => {
          const progress = Math.floor(bytes / total * 100);
          if (progress !== this.state.progress) this.publish({ progress });
        } });
      } else if (!(await fs.lstat(filePath)).isFile()) {
        throw new Error("Local installer is no longer a regular file");
      }
      if (revision !== this.revision) throw new Error("Update source changed; installer was not opened");
      const portable = filePath.toLowerCase().endsWith(".appimage");
      if (portable) this.options.showItemInFolder(filePath);
      else {
        const error = await this.options.openPath(filePath);
        if (error) throw new Error(error);
      }
      this.publish({ status: portable ? "downloaded" : "opened", filePath, progress: 100 });
      return { ok: true, filePath, portable };
    } catch (error) {
      this.publish({ status: "error", error: error.message || "Unable to download or open installer" });
      return { ok: false, message: this.state.error };
    }
  }
}

module.exports = {
  UpdateManager, releaseVersion, installerNames, selectReleaseAsset, fetchGitHubRelease, findLocalUpdate,
  downloadInstaller, RELEASES_URL, LATEST_RELEASE_API, CHECK_INTERVAL_MS, MAX_DOWNLOAD_BYTES
};
