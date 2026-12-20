const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");
const execFile = promisify(require("node:child_process").execFile);
const pkg = require("../package.json");

const root = path.resolve(__dirname, "..");
const scriptPath = path.join(root, "build/pkg-scripts/postinstall-launch");
const appPath = "/Applications/GitLab Status Monitor.app";

async function scratch(t) {
  const parent = process.env.PANE_SCRATCH_DIR || path.join(os.tmpdir(), "opencode");
  await fs.mkdir(parent, { recursive: true });
  const directory = await fs.mkdtemp(path.join(parent, "mac-installer-test-"));
  t.after(() => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

test("macOS PKG is fixed to system Applications, upgrades in place and requires running copies to close", () => {
  assert.equal(pkg.build.pkg.installLocation, "/Applications");
  assert.equal(pkg.build.pkg.allowAnywhere, false);
  assert.equal(pkg.build.pkg.allowCurrentUserHome, false);
  assert.equal(pkg.build.pkg.allowRootDirectory, true);
  assert.equal(pkg.build.pkg.isRelocatable, false);
  assert.equal(pkg.build.pkg.isVersionChecked, true);
  assert.equal(pkg.build.pkg.hasStrictIdentifier, true);
  assert.equal(pkg.build.pkg.overwriteAction, "upgrade");
  assert.deepEqual(pkg.build.pkg.mustClose, [pkg.build.appId]);
  assert.equal(pkg.build.pkg.scripts, "pkg-scripts");
});

test("postinstall is executable and uses only fixed, absolute system commands", { skip: process.platform === "win32" }, async () => {
  const script = await fs.readFile(scriptPath, "utf8");
  assert.ok((await fs.stat(scriptPath)).mode & 0o111);
  assert.match(script, /^#!\/bin\/sh/);
  assert.ok(script.includes(`APP_PATH="${appPath}"`));
  assert.ok(script.includes('/bin/launchctl asuser "$CONSOLE_UID" /usr/bin/sudo -H -u "$CONSOLE_USER"'));
  assert.ok(script.includes('/usr/bin/open -n -a "$APP_PATH"'));
});

// Only this sandboxed copy is executed: all system/GUI calls are replaced by
// inert fixtures. Never install a package, quit a real app, use sudo or open it.
async function sandboxedPostinstall(t, { user = "test-user", uid = "501", target = "/", appExists = true,
  statStatus = "0", idStatus = "0", launchStatus = "0" } = {}) {
  const directory = await scratch(t);
  const fakeApp = path.join(directory, "GitLab Status 'Monitor $test.app");
  if (appExists) await fs.mkdir(fakeApp);
  const launchLog = path.join(directory, "launch-args");
  const fixtures = {
    "/usr/bin/stat": 'printf "%s\\n" "$FIXTURE_USER"\nexit "$FIXTURE_STAT_STATUS"\n',
    "/usr/bin/id": 'printf "%s\\n" "$FIXTURE_UID"\nexit "$FIXTURE_ID_STATUS"\n',
    "/bin/launchctl": 'printf "%s\\n" "$@" > "$FIXTURE_LAUNCH_LOG"\nexit "$FIXTURE_LAUNCH_STATUS"\n'
  };
  const quote = (value) => `'${value.replaceAll("'", "'\\''")}'`;
  let script = await fs.readFile(scriptPath, "utf8");
  script = script.replace(`APP_PATH="${appPath}"`, `APP_PATH=${quote(fakeApp)}`);
  for (const [command, contents] of Object.entries(fixtures)) {
    const stub = path.join(directory, path.basename(command));
    await fs.writeFile(stub, `#!/bin/sh\n${contents}`, { mode: 0o700 });
    script = script.replaceAll(command, quote(stub));
  }
  const sandboxScript = path.join(directory, "postinstall");
  await fs.writeFile(sandboxScript, script);
  const { stdout } = await execFile("/bin/sh", [sandboxScript, "test.pkg", "/Applications", target], {
    env: { ...process.env, FIXTURE_USER: user, FIXTURE_UID: uid, FIXTURE_STAT_STATUS: statStatus, FIXTURE_ID_STATUS: idStatus,
      FIXTURE_LAUNCH_STATUS: launchStatus, FIXTURE_LAUNCH_LOG: launchLog }
  });
  const args = await fs.readFile(launchLog, "utf8").then((value) => value.trimEnd().split("\n"), () => []);
  return { args, stdout, fakeApp };
}

test("postinstall reopens the exact installed bundle in the console user's GUI session without root credentials", {
  skip: process.platform === "win32"
}, async (t) => {
  const { args, fakeApp } = await sandboxedPostinstall(t);
  assert.deepEqual(args, ["asuser", "501", "/usr/bin/sudo", "-H", "-u", "test-user", "/usr/bin/open", "-n", "-a", fakeApp]);
});

test("postinstall never launches for offline targets, missing apps, system users or failed user discovery", {
  skip: process.platform === "win32"
}, async (t) => {
  for (const options of [
    { target: "/Volumes/Other Disk" }, { target: "" }, { appExists: false },
    { user: "" }, { user: "root" }, { user: "loginwindow" }, { user: "_mbsetupuser" },
    { uid: "0" }, { uid: "500" }, { uid: "" }, { uid: "not-a-uid" },
    { statStatus: "1" }, { idStatus: "1" }
  ]) {
    assert.deepEqual((await sandboxedPostinstall(t, options)).args, [], JSON.stringify(options));
  }
});

test("postinstall launch failure preserves installation success and explains manual recovery", {
  skip: process.platform === "win32"
}, async (t) => {
  const { stdout, args } = await sandboxedPostinstall(t, { launchStatus: "1" });
  assert.ok(args.length > 0);
  assert.match(stdout, /was installed at .*Open it manually to finish the update/);
});

test("real macOS packaging embeds fixed domains, non-relocatable upgrade, must-close and executable postinstall for both CPUs", {
  skip: process.platform !== "darwin", timeout: 60000
}, async (t) => {
  const directory = await scratch(t);
  const bundle = path.join(directory, "payload", "GitLab Status Monitor.app");
  const contents = path.join(bundle, "Contents");
  await fs.mkdir(path.join(contents, "MacOS"), { recursive: true });
  await fs.writeFile(path.join(contents, "Info.plist"), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>${pkg.build.appId}</string>
<key>CFBundleName</key><string>GitLab Status Monitor</string>
<key>CFBundlePackageType</key><string>APPL</string>
<key>CFBundleExecutable</key><string>fixture</string>
<key>CFBundleShortVersionString</key><string>${pkg.version}</string>
<key>CFBundleVersion</key><string>${pkg.version}</string>
</dict></plist>`);
  await fs.writeFile(path.join(contents, "MacOS", "fixture"), "#!/bin/sh\nexit 1\n", { mode: 0o700 });

  // Exercise the same electron-builder PKG methods as a real release, with
  // Apple's pkgbuild/productbuild. No signing identities or credentials needed.
  const { PkgTarget } = require("app-builder-lib/out/targets/pkg");
  const { Arch } = require("builder-util");
  let tempIndex = 0;
  const target = new PkgTarget({
    config: pkg.build, appInfo: { id: pkg.build.appId, version: pkg.version },
    platformSpecificBuildOptions: { minimumSystemVersion: "12.0" },
    info: {
      buildResourcesDir: path.join(root, "build"),
      tempDirManager: { getTempFile: async () => path.join(directory, `requirements-${tempIndex++}.plist`) }
    },
    getResource: async () => null
  }, directory);
  const component = path.join(directory, `${pkg.build.appId}.pkg`);
  const componentPlist = path.join(directory, "component.plist");
  await target.buildComponentPackage(bundle, componentPlist, component);
  const { stdout } = await execFile("/usr/bin/plutil", ["-convert", "json", "-o", "-", componentPlist]);
  const [componentInfo] = JSON.parse(stdout);
  assert.equal(componentInfo.BundleIsRelocatable, false);
  assert.equal(componentInfo.BundleOverwriteAction, "upgrade");
  assert.equal(componentInfo.BundleIsVersionChecked, true);
  assert.equal(componentInfo.BundleHasStrictIdentifier, true);
  for (const [arch, hostArch] of [[Arch.arm64, "arm64"], [Arch.x64, "x86_64"]]) {
    const distribution = path.join(directory, `distribution-${hostArch}.xml`);
    await target.customizeDistributionConfiguration(distribution, bundle, null, arch);
    const artifact = path.join(directory, `fixture-${hostArch}.pkg`);
    await execFile("/usr/bin/productbuild", ["--distribution", distribution, "--package-path", directory, artifact], { cwd: directory });
    const expanded = path.join(directory, `expanded-${hostArch}`);
    await execFile("/usr/sbin/pkgutil", ["--expand-full", artifact, expanded]);
    const xml = await fs.readFile(path.join(expanded, "Distribution"), "utf8");
    assert.match(xml, /enable_anywhere="false"/);
    assert.match(xml, /enable_currentUserHome="false"/);
    assert.match(xml, /enable_localSystem="true"/);
    assert.ok(xml.includes(`hostArchitectures="${hostArch}"`));
    assert.ok(xml.includes(`<must-close>\n            <app id="${pkg.build.appId}"/>`));
    const expandedComponent = path.join(expanded, `${pkg.build.appId}.pkg`);
    const info = await fs.readFile(path.join(expandedComponent, "PackageInfo"), "utf8");
    assert.match(info, /install-location="\/Applications"/);
    assert.match(info, /<relocate\s*\/>/);
    assert.match(info, /<upgrade-bundle>\s*<bundle id="se.jbitlabs.gitlab-status-monitor"\/>/);
    assert.match(info, /<postinstall file="\.\/postinstall-launch" component-id="se.jbitlabs.gitlab-status-monitor"/);
    assert.equal((info.match(/<postinstall /g) || []).length, 1, "Register the launch once, not as both bundle and top-level scripts");
    const embeddedScript = path.join(expandedComponent, "Scripts", "postinstall-launch");
    assert.equal(await fs.readFile(embeddedScript, "utf8"), await fs.readFile(scriptPath, "utf8"));
    assert.ok((await fs.stat(embeddedScript)).mode & 0o111);
  }
});
