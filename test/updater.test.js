const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { createHash } = require("node:crypto");
const {
  UpdateManager, installerNames, releaseVersion, selectReleaseAsset, fetchGitHubRelease, findLocalUpdate,
  downloadInstaller, RELEASES_URL, LATEST_RELEASE_API, CHECK_INTERVAL_MS, MAX_DOWNLOAD_BYTES
} = require("../src/lib/updater");

const bytes = Buffer.from("fake test installer; never execute");
const digest = `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
function release(version = "0.2.17", extra = {}) {
  const tag = version;
  const names = [["darwin", "arm64"], ["darwin", "x64"], ["win32", "x64"], ["linux", "x64"]]
    .flatMap(([platform, arch]) => installerNames(version.replace(/^v/, ""), platform, arch));
  return {
    tag_name: tag, draft: false, prerelease: false,
    html_url: `${RELEASES_URL}/tag/${tag}`,
    assets: names.map((name) => ({
      name, state: "uploaded", size: bytes.length, digest,
      browser_download_url: `https://github.com/Y0daman/Gitlab-Status-Monitor/releases/download/${tag}/${name}`
    })), ...extra
  };
}
async function scratch(t) {
  const root = process.env.PANE_SCRATCH_DIR || path.join(os.tmpdir(), "opencode");
  await fs.mkdir(root, { recursive: true });
  const directory = await fs.mkdtemp(path.join(root, "updater-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}
function assertAnonymous(options) {
  assert.equal(options.headers.Authorization, undefined);
  assert.equal(options.headers["PRIVATE-TOKEN"], undefined);
}
function manager(options = {}) {
  return new UpdateManager({
    currentVersion: "0.2.16", platform: "darwin", arch: "arm64", directory: "/unused",
    openPath: async () => "", showItemInFolder: () => {},
    fetchImpl: async () => json(release()), ...options
  });
}

test("release versions and asset selection respect semantic versions, OS and CPU architecture", () => {
  assert.equal(releaseVersion("v0.2.17"), "0.2.17");
  assert.equal(releaseVersion("junk 0.2.17"), null);
  const data = release();
  assert.equal(selectReleaseAsset(data, "darwin", "arm64").name, "GitLab.Status.Monitor-0.2.17-arm64.pkg");
  assert.equal(selectReleaseAsset(data, "darwin", "x64").name, "GitLab.Status.Monitor-0.2.17.pkg");
  assert.equal(selectReleaseAsset(data, "win32", "x64").name, "GitLab.Status.Monitor.Setup.0.2.17.exe");
  assert.equal(selectReleaseAsset(data, "linux", "x64").name, "GitLab.Status.Monitor-0.2.17.AppImage");
  for (const [platform, arch] of [["darwin", "ia32"], ["win32", "arm64"], ["linux", "arm64"]]) {
    assert.equal(selectReleaseAsset(data, platform, arch), null);
  }
  data.assets = data.assets.filter((asset) => asset.name.endsWith(".dmg"));
  assert.equal(selectReleaseAsset(data, "darwin", "arm64").name, "GitLab.Status.Monitor-0.2.17-arm64.dmg");
});

test("GitHub release checks are anonymous, fixed-repository and show equal/older remote versions without downgrades", async () => {
  for (const [currentVersion, tag, available] of [
    ["0.2.9", "v0.2.10", true], ["0.2.16", "0.2.16", false], ["0.3.0", "0.2.16", false],
    ["0.2.17-beta.1", "0.2.17", true]
  ]) {
    const result = await fetchGitHubRelease({
      currentVersion, platform: "darwin", arch: "arm64",
      fetchImpl: async (url, options) => {
        assert.equal(url, LATEST_RELEASE_API);
        assert.equal(options.redirect, "error");
        assertAnonymous(options);
        return json(release(tag, { html_url: "javascript:alert(1)" }));
      }
    });
    assert.equal(result.latestVersion, tag.replace(/^v/, ""));
    assert.equal(result.available, available);
    assert.equal(result.releaseUrl, `${RELEASES_URL}/tag/${tag}`);
  }
});

test("GitHub errors, drafts, prereleases and missing architecture assets stay explicit and never echo API bodies", async () => {
  for (const status of [403, 429, 404, 500]) {
    await assert.rejects(fetchGitHubRelease({
      currentVersion: "0.2.16", platform: "darwin", arch: "arm64", fetchImpl: async () => json({ token: "do-not-echo" }, status)
    }), (error) => !error.message.includes("do-not-echo") && /GitHub/.test(error.message));
  }
  for (const data of [release("0.3.0-rc.1"), release("0.3.0", { draft: true }), release("0.3.0", { prerelease: true }), {}]) {
    await assert.rejects(fetchGitHubRelease({
      currentVersion: "0.2.16", platform: "darwin", arch: "arm64", fetchImpl: async () => json(data)
    }), /stable published release/);
  }
  await assert.rejects(fetchGitHubRelease({
    currentVersion: "0.2.16", platform: "darwin", arch: "arm64", fetchImpl: async () => new Response("not JSON")
  }), /Invalid JSON/);
  const result = await fetchGitHubRelease({
    currentVersion: "0.2.16", platform: "linux", arch: "arm64", fetchImpl: async () => json(release())
  });
  assert.equal(result.available, false);
  assert.equal(result.latestVersion, "0.2.17");
  assert.match(result.error, /No installer/);
});

test("release assets require this repository, safe URLs, bounded size and a SHA-256 digest", () => {
  for (const fields of [
    { browser_download_url: "https://evil.example/installer.pkg" },
    { browser_download_url: "https://github.com/Other/Repository/releases/download/0.2.17/a.pkg" },
    { browser_download_url: "http://github.com/Y0daman/Gitlab-Status-Monitor/releases/download/0.2.17/a.pkg" },
    { size: MAX_DOWNLOAD_BYTES + 1 }, { size: 0 }, { digest: undefined }, { digest: "sha256:invalid" }
  ]) {
    const data = release();
    Object.assign(data.assets[0], fields);
    assert.throws(() => selectReleaseAsset(data, "darwin", "arm64"), /Invalid|missing a SHA-256/);
  }
});

test("release checks coalesce, cache for 30 minutes and allow explicit retry after errors", async () => {
  let requests = 0;
  let time = 0;
  let fail = false;
  const updater = manager({ now: () => time, fetchImpl: async () => {
    requests += 1;
    if (fail) throw new Error("Offline");
    return json(release());
  } });
  await Promise.all([updater.check(), updater.check(), updater.check()]);
  assert.equal(requests, 1);
  await updater.check();
  assert.equal(requests, 1);
  time += CHECK_INTERVAL_MS;
  await updater.check();
  assert.equal(requests, 2);
  fail = true;
  await updater.check(true);
  assert.equal(updater.state.available, false);
  assert.equal(updater.state.githubVersion, "0.2.17");
  assert.match(updater.state.error, /Offline/);
  fail = false;
  await updater.check(true);
  assert.equal(updater.state.available, true);
  assert.equal(updater.state.error, "");
});

test("switching source discards stale GitHub responses and retains last known GitHub version", async (t) => {
  let finish;
  const gate = new Promise((resolve) => { finish = resolve; });
  const updater = manager({ fetchImpl: async () => { await gate; return json(release()); } });
  const pending = updater.check();
  const updatePath = await scratch(t);
  updater.configure({ source: "local", updatePath });
  await updater.check();
  finish();
  await pending;
  assert.equal(updater.state.source, "local");
  assert.equal(updater.state.latestVersion, "");
  assert.equal(updater.state.available, false);
  updater.configure({ source: "github", updatePath });
  await updater.check();
  updater.configure({ source: "local", updatePath });
  assert.equal(updater.state.githubVersion, "0.2.17");
});

test("local updates retain latest version and filter by architecture, extension and regular files", async (t) => {
  const updatePath = await scratch(t);
  for (const name of ["GitLab.Status.Monitor-0.2.17.pkg", "GitLab.Status.Monitor-0.2.17-arm64.pkg",
    "GitLab.Status.Monitor-0.2.17-arm64.dmg", "GitLab.Status.Monitor-0.2.99-arm64.exe"]) {
    await fs.writeFile(path.join(updatePath, name), bytes);
  }
  await fs.mkdir(path.join(updatePath, "GitLab.Status.Monitor-9.0.0-arm64.pkg"));
  await fs.symlink(path.join(updatePath, "GitLab.Status.Monitor-0.2.17-arm64.pkg"), path.join(updatePath, "symlink-9.0.0-arm64.pkg")).catch((error) => {
    // Windows file symlinks may require a privilege unavailable to the runner.
    if (process.platform !== "win32" || error.code !== "EPERM") throw error;
  });
  const options = { currentVersion: "0.2.16", platform: "darwin", arch: "arm64", updatePath };
  assert.equal((await findLocalUpdate(options)).fileName, "GitLab.Status.Monitor-0.2.17-arm64.pkg");
  assert.equal((await findLocalUpdate({ ...options, arch: "x64" })).fileName, "GitLab.Status.Monitor-0.2.17.pkg");
  const same = await findLocalUpdate({ ...options, currentVersion: "0.2.17" });
  assert.equal(same.latestVersion, "0.2.17");
  assert.equal(same.available, false);
  await assert.rejects(findLocalUpdate({ ...options, updatePath: "" }), /not configured/);
  await assert.rejects(findLocalUpdate({ ...options, updatePath: path.join(updatePath, "missing") }), /Cannot read/);
});

test("installer downloads follow only GitHub HTTPS/CDN redirects anonymously and verify size/digest before promotion", async (t) => {
  const directory = await scratch(t);
  const asset = selectReleaseAsset(release(), "darwin", "arm64");
  let requests = 0;
  let progress = 0;
  const file = await downloadInstaller(asset, { directory, onProgress: (done) => { progress = done; },
    fetchImpl: async (url, options) => {
      requests += 1;
      assert.equal(options.redirect, "manual");
      assertAnonymous(options);
      if (requests === 1) return new Response(null, { status: 302, headers: { location: "https://release-assets.githubusercontent.com/download?sig=fake" } });
      assert.ok(url.startsWith("https://release-assets.githubusercontent.com/"));
      return new Response(bytes, { headers: { "content-length": String(bytes.length), "content-type": "application/octet-stream" } });
    }
  });
  assert.deepEqual(await fs.readFile(file), bytes);
  assert.equal(file.endsWith(".pkg"), true);
  assert.equal(progress, bytes.length);
  assert.equal(requests, 2);
  // Windows does not expose POSIX owner/group permission bits.
  if (process.platform !== "win32") assert.equal((await fs.stat(file)).mode & 0o777, 0o600);
});

test("download redirects cannot escape the GitHub CDN allowlist or downgrade HTTPS", async (t) => {
  const directory = await scratch(t);
  const asset = selectReleaseAsset(release(), "darwin", "arm64");
  for (const location of ["https://evil.example/file", "http://release-assets.githubusercontent.com/file",
    "https://user:password@release-assets.githubusercontent.com/file", "https://release-assets.githubusercontent.com:8443/file",
    "https://github.com/Other/Repo/releases/download/1.0.0/file"]) {
    await assert.rejects(downloadInstaller(asset, { directory, fetchImpl: async () => new Response(null, { status: 302, headers: { location } }) }), /Untrusted/);
  }
  await assert.rejects(downloadInstaller({ ...asset, url: "file:///test.pkg" }, { directory }), /Untrusted/);
  await assert.rejects(downloadInstaller({ ...asset, name: "../test.pkg" }, { directory }), /Invalid/);
  let requests = 0;
  await assert.rejects(downloadInstaller(asset, { directory, fetchImpl: async () => {
    requests += 1;
    return new Response(null, { status: 302, headers: { location: asset.url } });
  } }), /Invalid installer download redirect/);
  assert.equal(requests, 6);
});

test("failed, oversized, truncated and corrupt downloads never leave an installable file or partial download", async (t) => {
  const directory = await scratch(t);
  const asset = selectReleaseAsset(release(), "darwin", "arm64");
  for (const response of [
    () => new Response("denied", { status: 403 }),
    () => new Response(bytes, { headers: { "content-type": "text/html" } }),
    () => new Response(bytes, { headers: { "content-length": "9999" } }),
    () => new Response(bytes.subarray(1)),
    () => new Response(Buffer.concat([bytes, Buffer.from("extra")])),
    () => new Response(Buffer.alloc(bytes.length))
  ]) {
    await assert.rejects(downloadInstaller(asset, { directory, fetchImpl: async () => response() }));
  }
  const contents = await fs.readdir(directory, { recursive: true });
  assert.equal(contents.some((name) => name.endsWith(".pkg") || name.endsWith(".part")), false);
});

test("install rechecks the release, verifies download, coalesces double clicks and opens only the verified installer", async (t) => {
  const directory = await scratch(t);
  let opened;
  let downloadCount = 0;
  const updater = manager({ directory, openPath: async (file) => { opened = file; return ""; },
    fetchImpl: async (url, options) => {
      assertAnonymous(options);
      if (url === LATEST_RELEASE_API) return json(release());
      downloadCount += 1;
      return new Response(bytes);
    }
  });
  const first = updater.install();
  const second = updater.install();
  assert.equal(first, second);
  assert.throws(() => updater.configure({ source: "local", updatePath: directory }), /Wait for/);
  const result = await first;
  assert.equal(result.ok, true);
  assert.equal(opened, result.filePath);
  assert.deepEqual(await fs.readFile(opened), bytes);
  assert.equal(downloadCount, 1);
  assert.equal(updater.state.status, "opened");
});

test("install never launches a corrupt, unavailable, stale or failed download; OS launch errors remain visible", async (t) => {
  const directory = await scratch(t);
  for (const failure of ["corrupt", "no-newer", "offline", "open-error"]) {
    let opened = 0;
    const updater = manager({ directory, openPath: async () => { opened += 1; return "OS refused to open installer"; },
      fetchImpl: async (url) => {
        if (failure === "offline") throw new Error("Offline");
        if (url === LATEST_RELEASE_API) return json(release(failure === "no-newer" ? "0.2.16" : "0.2.17"));
        return new Response(failure === "corrupt" ? Buffer.alloc(bytes.length) : bytes);
      }
    });
    assert.equal((await updater.install()).ok, false);
    assert.equal(opened, failure === "open-error" ? 1 : 0);
    assert.equal(updater.state.status, "error");
    assert.ok(updater.state.error);
  }
});

test("AppImages are revealed for manual replacement, never executed as an installer", async (t) => {
  let revealed;
  const updater = manager({
    platform: "linux", arch: "x64", directory: await scratch(t),
    openPath: async () => { throw new Error("AppImage must not be executed"); },
    showItemInFolder: (file) => { revealed = file; },
    fetchImpl: async (url) => url === LATEST_RELEASE_API ? json(release()) : new Response(bytes)
  });
  const result = await updater.install();
  assert.equal(result.ok, true);
  assert.equal(result.portable, true);
  assert.equal(revealed, result.filePath);
  assert.equal(updater.state.status, "downloaded");
});
