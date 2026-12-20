# Changelog

All notable changes to this project will be documented in this file.

## [Unreleased]

## [0.2.21] - 2026-12-20

### Changed
- On macOS, right-click opens the app-rendered job-bubble dropdown and left-click
  opens the native system menu. Other operating systems are unchanged.

## [0.2.20] - 2026-12-20

### Fixed
- macOS menu-bar dropdown now shows per-branch jobs using the same detailed
  bubbles, simple circles, counts or off preference as the dashboard.
- The app-rendered dropdown supports job links, tooltips, pulsing ongoing
  circles and reduced motion, with screen-contained positioning and scrolling.
  Escape/outside clicks dismiss it; right-click retains the native system menu.

## [0.2.19] - 2026-12-20

### Fixed
- macOS PKGs now install only into `/Applications` and cannot redirect updates
  into `~/Applications`, another volume or a relocated copy of the app.
- The macOS installer asks running copies to close before replacement, then
  reopens the installed app as the logged-in desktop user, never as root.
- Update settings show the running macOS app path and the PKG destination.
  Existing extra copies are left untouched.

## [0.2.18] - 2026-12-20

### Added
- Optional simple round job-status circles alongside the existing informative
  bubbles: green success, red failure, yellow allowed failure, white waiting,
  gray inactive and blue ongoing, with status symbols and detail tooltips.
- Subtle pulsing for ongoing circles, respecting reduced-motion preferences;
  keyboard-focusable circles retain accessible job names and status labels.

## [0.2.17] - 2026-12-19

### Added
- Current application version in the dashboard header and update settings, plus
  the latest stable GitHub version and release-page link.
- GitHub release updates with OS/architecture-specific installer selection,
  download progress, size/SHA-256 verification and explicit OS-installer launch.
- Saved GitHub/local-folder update-source preference; existing local paths remain
  available, while GitHub is the default for new and existing configurations.
- Cached, nonblocking release checks with clear offline/rate-limit/unsupported
  platform errors and no downgrade offers.

### Fixed
- Left-align the dashboard with a small fixed gutter and use the available window
  width. Wide tables scroll inside their own containers instead of pushing the
  page header, forms and controls outside the viewport.

## [0.2.16] - 2026-12-19

### Added
- Single-line, horizontally scrollable job-status bubbles for GitLab pipelines and
  GitHub Actions runs, including individual matrix jobs, links and status tooltips.
- Paginated latest-attempt job polling with per-refresh request sharing, isolated
  by connection/repository; unavailable job APIs do not override pipeline status.
- Persisted Off (default), Bubbles and X/TOT (finished / total) job-display modes
  for both status tables; Off hides the column and skips job API requests.

### Build
- Use Node.js 24 LTS for release builds and upgrade all GitHub Actions to
  SHA-pinned Node 24 versions, replacing deprecated Node 20 action runtimes.

## [0.2.15] - 2026-12-18

### Added
- Repository avatars (with matching GitLab/GitHub logo fallbacks) before the traffic light in tray
  entries and dashboard tables.
- Shared full-path/short-repository-name preference in the dashboard and tray.
- Current status in the configured-project list and an overall dashboard light.
- Named GitLab, GitHub and GitHub Enterprise connections with independent tokens
  and explicit environment-variable fallbacks.
- GitHub Actions monitoring, branch selection and commit history support.
- Separate GitHub account/organization setting and a paginated repository picker
  that fills in repository paths and default branches, including accessible
  private repositories.
- Explicit authentication/source warnings in repository discovery and standard
  `TOKEN` (GitLab) / `GITHUB_TOKEN` (GitHub) environment-variable defaults.
- Repository icon fallback through authenticated `assets/*icon.png` discovery
  before using the provider logo; no GitHub owner-avatar substitution.
- Automatic migration of existing GitLab settings and connection-scoped repository,
  branch and pause identities.
- Provider, migration, credential-isolation and presentation tests, plus an
  isolated Electron UI/IPC smoke test.

### Security
- Sanitize every configuration response to the renderer, not just status updates.
- Bound avatar downloads, block credential-bearing API redirects and avoid
  including raw API response bodies in errors.
- Follow signed GitLab upload redirects anonymously, without forwarding or
  regaining API credentials, and validate image bytes rather than MIME type alone.
- Reject token values in environment-variable-name fields and repair existing
  misplaced credentials without exposing them to the dashboard.

## [0.2.0] - 2026-08-01

### Changed
- Upgrade Electron 31 (EOL, Chromium 126) to Electron 43.2.0.
- Upgrade electron-builder 24 to 26.15.3.
- Enable ASAR packaging; the app contains no native modules so no unpacking is required.
- Replace the default Electron icon with a custom traffic-light icon set in `build/`.
- Set bundle identifier to `se.jbitlabs.gitlab-status-monitor`.

### Security
- 16 npm audit findings (1 critical, 14 high, 1 low) reduced to 0.
- Enable renderer sandbox and add a Content-Security-Policy for the dashboard.
- Deny all web permission requests.
- Stop sending the GitLab API token to the renderer process.

### Build
- Route npm build scripts through `scripts/build-staged.sh` to work around
  electron-builder 26 failing on ExFAT/external volumes that create `._*`
  AppleDouble sidecar files.

### Docs
- Add `docs/macos-signing.md` describing Developer ID signing, notarization,
  and stapling prerequisites (implementation intentionally deferred).

## [0.1.0] - 2026-03-23

### Added
- Initial Electron-based tray app architecture for macOS/Windows/Linux.
- Aggregated traffic light status in tray icon.
- Expandable tray menu with per-project/per-branch statuses.
- Dashboard UI for configuration and live pipeline status table.
- GitLab polling for latest branch pipeline via GitLab API.
- Config persistence in user data directory.
- Token support from saved app config and environment variables.
- Build and packaging scripts with Electron Builder for DMG, NSIS, AppImage, and DEB.
- Unit tests for status logic and config normalization.
- Project planning docs: `MILESTONES.md`, `TODO.md`, and `CHANGELOG.md`.
