# GitLab Status Monitor

GitLab Status Monitor is a lightweight tray/status-menu desktop app for macOS, Windows, and Linux.

It monitors GitLab pipelines and GitHub Actions runs across repositories, branches,
and server instances, then displays a traffic-light status:
- `green` for successful pipelines
- `yellow` for running/pending pipelines
- `red` for failed/canceled pipelines
- `gray` when status is unknown/no pipeline

## Core behavior

- Runs in tray/status menu with an aggregated traffic light.
- Optional expanded tray mode shows one entry per configured project branch.
- On macOS, left-clicking the menu-bar icon opens an app-rendered dropdown with
  the same job bubbles/circles, colors, tooltips and reduced-motion-aware pulse
  as the dashboard. Enable **Show projects and branches** and select a **Job
  status** mode there or in Configuration; both views share the saved preference.
  The dropdown scrolls on small displays, closes on Escape or an outside click,
  and retains direct pipeline/job links. Right-click (or **System Menu**) opens
  the original native menu. Other operating systems retain their native menus.
- Repository icons appear to the left of the traffic light in the tray menu and dashboard.
  Resolution order: the project's own avatar, then a matching `assets/*icon.png`
  file in the repository, then the GitLab/GitHub provider logo. GitHub owner/profile
  pictures are **not** repository icons and are never used.
- Toggle **Show full repository path** in the dashboard or tray menu to switch
  between namespace/path and repository name. ID, branch and status remain visible.
- Dashboard window shows:
  - project name and project ID for configured entries
  - all configured branches
  - latest pipeline state per branch
  - ongoing pipelines marker
  - API errors (if any)
- Supports add/update/remove for monitored projects.
- Supports branch selection from dropdown menus loaded from the selected provider.
- Supports monitoring the same project on multiple branches at the same time.
- Supports monitoring `latest` pipeline (across all branches) per project.
- Includes per-project branch dropdown in the list to immediately switch monitored branch.
- Includes startup option to auto-launch with OS login in packaged apps (macOS/Windows).
- Shows the running application version in the header and **Configuration → Updates**,
  alongside the latest stable GitHub release version and a link to its release page.
- Includes branch visualization tools: hierarchical branch tree and commit graph with branch/merge paths.
- Repository visualizations are separated into tabs: `Branch Tree` and `Commit Graph`.
- Repository Views use one shared project selector and color-code branch families for faster branching overview.
- In Repository Views you can choose the branch context (defaults to `main` or `master` when available) for graph/history loading.
- Commit Graph includes `Copy SVG` and `Download SVG` to export the exact rendered graph for troubleshooting.
- Dashboard is split into app tabs: `Main` (status and branch switching), `Configuration`, and `Repository Views`.
- Monitored project management is in `Configuration`; `Main` focuses on live status and direct branch switching from the status table.
- Supports multiple named GitLab/GitHub connections, each with a separate token and
  optional environment-variable fallback, and displays token presence/source.
- GitHub connections can browse repositories for a user/organization or the
  authenticated account, including accessible private repositories.
- Shows the current status and repository icon in both Main and Monitored Projects.
- Configurable job display in **Configuration → Job status**: **Off** (default),
  **Bubbles with details**, **Simple status circles** or **X/TOT** in both status
  tables and the macOS dropdown. Off hides jobs and skips job API requests.
  Both bubble styles show individual jobs in a horizontally scrollable row, including GitHub matrix
  jobs. Hover for job name/status, duration and GitLab stage/allowed-failure
  information; click to open the job when a link is available.
- **Simple status circles** hide job names in the row, using round symbols:
  green **✓** = success, red **X** = failed/canceled, yellow **X** = failed but
  explicitly allowed by the API, white **−** = waiting, gray **−** = inactive/
  skipped, blue **−** = ongoing with a subtle pulse. Unknown states use gray **?**.
  Optional jobs only turn yellow when they actually fail; a missing API flag is
  never inferred. Circles retain job-detail tooltips and accessible labels.
  Animation is disabled when the OS/browser requests reduced motion.
- **X/TOT** shows finished / total jobs returned by the API, not just successes.
  Failed, canceled, skipped and neutral jobs count as finished; running, queued
  and GitLab manual jobs do not. Unknown job data is never displayed as `0/0`.
- Job data comes from GitHub Actions run jobs or GitLab pipeline jobs APIs (latest
  attempts only). Empty lists show "No jobs yet"; missing permissions/API errors
  show "Jobs unavailable" without changing the overall pipeline traffic light.
  No dependency graph or jobs absent from the API are inferred.

## Tech stack

- **Electron + Node.js** for cross-platform tray and desktop packaging.
- **Electron Builder** for installers:
  - macOS: DMG + PKG
  - Windows: NSIS
  - Linux: AppImage + DEB

Installer behavior:
- macOS PKG installs to `/Applications`.
- Windows NSIS installs into the system applications/programs list.
- Linux DEB installs into desktop application menus.

## Requirements

- Node.js 24 LTS recommended for development and used in CI.
- npm 10+
- Electron 43 and electron-builder 26 are managed as devDependencies.

## Run locally

```bash
npm install
npm run start
```

## Configuration

The app persists config in Electron `userData` as `config.json`. Existing single-server
GitLab configurations (including paused branches and token settings) migrate
automatically to a default connection when loaded; the new format is saved on the
next configuration change.

Defaults:
- API base URL: `https://gitlab.com/api/v4`
- Poll interval: `60` seconds (minimum `15`)
- Job display: `off` (`ui.jobDisplay`: `off`, `bubbles`, `circles` or `count`), saved
  automatically when changed; existing configurations default to off.

### Connections and repositories

1. In **Configuration → Connections**, select **New connection…**, choose GitLab
   or GitHub, and enter a name, server/API URL and optional token.
   **Connection name** is a display label only; it is not used in API requests.
2. For GitHub, set **GitHub account / organization** to e.g. `Y0daman`. Save the
   connection, then choose it in **Monitored Projects** and click **List GitHub
   Repositories**. Choose a repository; its path and default branch are filled in.
   Click **Add** to monitor it. No manually entered repository path is needed.
3. Manual entry is still available:
   - GitLab: numeric project ID or `group/subgroup/project`.
   - GitHub: `owner/repository`.
   Load branches, choose a branch (or `latest` across all branches), and add it.

Leave the GitHub account field blank with a token to list repositories that token
can access (owned, collaborator and organization repositories). Setting an account
filters discovery to that owner; it does not restrict already monitored projects.
For your own account, authenticated discovery includes private repositories allowed
by the token. Organization discovery also includes accessible private repositories.
For a different user's account, GitHub's user-repositories endpoint only lists
public repositories. Without a token, discovery is limited to public repositories
and GitHub's unauthenticated API rate limit.

Supported API URLs:
- GitLab.com: `https://gitlab.com/api/v4`; self-hosted GitLab: `https://gitlab.example/api/v4`
  (including installations under a subpath).
- GitHub.com: `https://api.github.com` (`https://github.com` also works).
- GitHub Enterprise Server: `https://github.example/api/v3`.

You can add multiple connections to the **same server with different tokens** and
assign different repositories to them. Repository/branch identities, pauses,
branch lists and removal actions are scoped to the connection, so identical
project IDs on different instances do not collide. Remove a connection's
repositories before deleting the connection or changing its provider.

GitLab tokens need read access to the project API (e.g. `read_api`). Fine-grained
GitHub tokens need repository **Actions: read** and **Contents: read** permissions;
organization SSO may also require authorization. Public repositories can work
without a token, subject to API rate limits.

The repository picker shows whether authentication is active and which token
source is used. **Your github.com browser login is not shared with the app.**
Without a token, only public repositories are visible. For private repos:
- Export `GITHUB_TOKEN` before starting the app, or enter a saved Personal Access
  Token in the password field.
- Fine-grained tokens must include the intended resource owner and **all** desired
  repositories (choose "All repositories" or add each missing repo), with
  **Actions: read** and **Contents: read** for monitoring and icon/branch access.
- Classic tokens need the `repo` scope for private repositories.
- Authorize organization SSO when required. Pagination follows GitHub's `Link`
  headers, including short pages caused by filtering.

GitHub status represents the **most recent Actions workflow run**, not an aggregate
of all workflows/check suites on a commit. GitHub supports branches and commit
graphs; merge-request decorations are currently GitLab-only.

Each connection resolves its saved token first, then its configured environment
variable. Defaults are **`TOKEN` for GitLab** and **`GITHUB_TOKEN` for GitHub**;
different keys can still use distinct variables such as `WORK_GITLAB_TOKEN`.
Only the migrated default GitLab connection retains the historical
`TOKEN` → `GITLAB_TOKEN` fallback. Configuration v3 migrates previously unset
environment fields to these provider defaults. Clearing the field in v3 disables
environment fallback for that connection.

The environment field takes a **variable name, not a token value**. Recognized
tokens accidentally entered there are rejected on save; older misplaced values
are ignored and replaced with the provider's standard variable name on load.
Tokens themselves belong in the password field or environment. Variables must be
available to the **app process**: apps opened from Finder generally do not inherit
variables exported in a terminal. To use terminal variables, start with `npm start`
from that terminal.

Leaving the token field blank keeps the saved token on the same server; use
**Remove saved token** to clear it. Changing server/provider clears the old saved
token unless a new token is supplied.

Tokens are stored **locally in plaintext** in `config.json` (owner-only permissions
on supported filesystems), not in this repository. Do not share that file. Saved
tokens are never returned to the dashboard or included in API error response
previews; only token presence/source is exposed.

### Repository icons

1. For GitLab, use the authenticated project-avatar API, including its signed
   upload/CDN redirects. Tokens are **never forwarded to the CDN**, and cannot be
   regained after leaving the API origin.
2. If the project avatar is missing, inaccessible or cannot be decoded, look for
   PNG files matching `assets/*icon.png` in the default branch. Root `assets/icon.png`
   is preferred; nested assets directories are also searched on a best-effort,
   bounded basis. Private files are read through the authenticated repository API.
3. If neither source yields a valid image, use the matching provider logo.

GitHub has no repository-avatar field in its REST repository response, so it
starts with repository asset discovery, not the owner's profile photo. Image
downloads are bounded to 1 MiB and checked by file signature (signed downloads may
use `application/octet-stream`). Icons are cached per connection **and repository**;
**Refresh** clears the icon cache. Hover an icon to see its source or asset path.

### Application updates

The header and **Configuration → Updates** show the currently running application
version. The GitHub version comes from the latest stable published release of
[`Y0daman/Gitlab-Status-Monitor`](https://github.com/Y0daman/Gitlab-Status-Monitor/releases);
equal/older releases are displayed but never offered as a downgrade.

- **GitHub Releases** is the default update source. Checks run independently of
  pipeline polling, at startup and at most every 30 minutes. **Check for Update**
  forces a fresh check. Public release requests do not use monitoring tokens.
- **Download & Open Installer** rechecks the release, selects the package matching
  your OS/CPU, downloads it into the app's local `userData/updates` folder, and
  verifies its size and GitHub-provided SHA-256 digest before opening it.
  Downloads are HTTPS-only with a GitHub release-CDN redirect allowlist. Failed
  or corrupt downloads are not opened.
- macOS prefers a signed PKG (DMG fallback). New PKGs install only into
  **`/Applications/GitLab Status Monitor.app`**, never `~/Applications` or another
  volume, and do not relocate to an older copy elsewhere. The macOS installer
  asks you to close running copies before replacing the bundle, then opens the
  installed copy as the logged-in desktop user. Complete the installer and its
  administrator authorization; this is not a silent install. Headless/offline
  installations do not launch the app. If launch fails, open the exact path above.
- The macOS update settings show the running app's path and PKG destination.
  Earlier PKGs could install to `~/Applications` while the `/Applications` copy
  stayed unchanged. Extra copies are not removed automatically: quit them and
  open the `/Applications` copy, then check the version in the header.
  This packaging fix also works when a new PKG is opened by an older app.
- DMGs and older PKGs still require a manual quit/replacement/restart.
  Windows uses the EXE installer; follow its completion instructions.
- Linux AppImages are downloaded and revealed in the file manager, **not executed
  as installers**. Quit and replace your existing AppImage manually. A DEB is
  used if the release has no AppImage for the supported architecture.
- **Local installer folder** retains the existing local-folder update option;
  saved paths are preserved when switching sources. It filters installers by OS
  and architecture. Local files are user-managed, not GitHub-digest verified.
- Rate limits, offline checks, missing architecture assets and download/launch
  failures are shown explicitly. A failed check is not reported as "up to date";
  the last known GitHub version is marked as such.

## Testing

```bash
npm test
```

Optional Electron UI/IPC smoke test (requires a graphical desktop):

```bash
npm run test:ui
```

This uses isolated temporary config and mocked API responses, not real credentials
or the running app's settings. Set `MONITOR_UI_SCREENSHOTS=1` to also capture the
test dashboard/configuration in the printed test-data directory.

## Build and package

All targets:
```bash
npm run build
```

Build versioning:
- Each build command auto-increments patch version in `package.json` (for example `0.1.0` -> `0.1.1`).

Per platform:
```bash
npm run build:mac
npm run build:win
npm run build:linux
```

Helper scripts:
- `scripts/build-all.sh`
- `scripts/build-all.ps1`

Note: helper scripts build installers for the current host OS. To produce all platform installers, run in CI with one runner per OS (macOS, Windows, Linux).

Build output:
- Installers and unpacked apps are written to `dist/`.

### App icons

App icons live in `build/` (electron-builder's default build resources directory):

- `build/icon.png` - 1024x1024 master PNG (Linux; source for other formats)
- `build/icon.icns` - macOS icon set (16/32/64/128/256/512/1024)
- `build/icon.ico` - Windows icon set (16/24/32/48/64/128/256)

To regenerate all formats from a new master `build/icon.png`:

```bash
magick build/icon.png build/icon.ico -define icon:auto-resize=16,24,32,48,64,128,256
```

For the macOS `.icns`, build an iconset and run `iconutil -c icns`.

### ExFAT / external volume note

When the repository lives on a volume without native extended-attribute support
(ExFAT, FAT, SMB with xattr store disabled), macOS writes `._*` AppleDouble
sidecar files for any file that carries xattrs (e.g. `com.apple.provenance`).
electron-builder 26 treats a `._app.asar` sidecar as an ASAR archive while
computing the ASAR integrity hash and fails with a
`The value of "offset" is out of range` RangeError.

The npm `build*` scripts route through `scripts/build-staged.sh`, which stages
the electron-builder output on an APFS volume and copies the finished artifacts
into `dist/`, avoiding the sidecar files entirely. No manual workaround is
needed on such volumes.

## Automated Releases

- `.github/workflows/auto-tag.yml` tags the next patch version on every push to `main`.
- `.github/workflows/release.yml` triggers on tags and manual dispatch and:
  - runs tests
  - builds platform installers on Linux/Windows/macOS
  - creates a GitHub release with build artifacts
- The workflow uses `secrets.GITHUB_TOKEN` automatically.

## Troubleshooting

- ASAR/offset failures on macOS external volumes are handled automatically by
  `scripts/build-staged.sh` (see "ExFAT / external volume note" above). The old
  `find . -name '._*' -type f -delete` workaround is no longer sufficient for
  electron-builder 26.
- If git reports `non-monotonic index ... ._pack...idx`, remove sidecar files under `.git` and run `git fsck`.

## macOS signing and notarization

Signing is intentionally not implemented yet. See `docs/macos-signing.md` for
the documented prerequisites and the step-by-step plan to enable Developer ID
signing, notarization, and stapling in a future task.

## Project docs

- `MILESTONES.md` - milestone plan
- `TODO.md` - actionable task list
- `CHANGELOG.md` - release history

## Agents and skills structure

This repository includes an OpenCode-oriented structure similar to `ehorizon-provider`:

- `.agents/skills/registry.json`
- `.agents/skills/*/SKILL.md`
- `.opencode/package.json`
- `.opencode/.gitignore`
- `.opencode/agents/devflow.md`
- `.opencode/agents/review.md`
- `.opencode/agents/subagents/dev-flow/*.md`

These files are templates to standardize how automation agents and reusable skills are organized.
