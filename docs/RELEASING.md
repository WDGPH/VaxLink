# VaxLink Release Process

## Production releases

For testing, follow the [Alpha release steps](#alpha-releases). For an approved download, see [installation and updates](#installation-and-updates).

1. Merge changes with conventional commit subjects into `main`.
2. Release-please creates or updates a release PR containing the version changes
   and generated changelog.
3. Merge the release PR. Release-please creates the version tag and GitHub Release.
4. GitHub Actions packages the production extension and uploads
   `vaxlink-prod-<v>.zip` and `SHA256SUMS` calculated from that final ZIP.
5. An authorized publisher verifies the ZIP, uploads it to the existing VaxLink
   Chrome Web Store listing, and submits it for review. GitHub release creation
   does not publish to the store automatically.

The workflow in `.github/workflows/release-please.yml` uses `release-please-config.json` for production. Let the release PR update `package.json`, the manifest’s `version` and `version_name`, and `CHANGELOG.md`. Each store upload needs a version
higher than the one already uploaded to that listing.

## Channels

| Channel    | Status                       | Web Store listing | Packaged manifest name |
| ---------- | ---------------------------- | ----------------- | ---------------------- |
| Production | Active, releases from `main` | VaxLink           | `VaxLink`              |
| Alpha      | Prereleases from `alpha`     | VaxLink Alpha     | `VaxLink Alpha`        |

`scripts/package-extension.sh prod` and `alpha` stamp the channel name and
`version_name` into the packaged manifest. The packaged name determines which channel settings apply. Debug starts on in
packaged Alpha and off in production and unpacked development unless a saved
preference overrides it. Use the exact package being evaluated for the
[workstation acceptance checks](scanner-acceptance.md).

### Alpha releases

1. Merge conventional commits into `alpha`. Release-please uses
   `release-please-alpha-config.json` to open or update its Alpha release PR.
2. Review and merge that release PR into `alpha`. The workflow creates an Alpha
   tag and GitHub prerelease, then uploads the Alpha ZIP and `SHA256SUMS`.
3. An authorized publisher verifies the ZIP and uploads it to the separate
   VaxLink Alpha listing for review. Store publication remains manual.

Check the candidate number and [clinic release notes](release-notes.md) against the changes before merging. The Alpha release PR updates `version_name` in the source manifest. The packaging script sets the fourth part of Chrome’s numeric version. For example, `vaxlink-alpha-2.0.0-rc10.zip` displays `2.0.0-rc10` and installs as `2.0.0.10`. Check the packaged manifest when comparing builds. A local build from `alpha` can still display the last release number.

### Promote changes to production

Open a separate PR based on the current `main` branch.
Preserve the feature and fix commits so release-please can classify them. Omit the candidate’s `Release-As` footer when carrying commits to production. Keep stable version and release
bookkeeping from `main`, and let its stable release PR update them. Inspect the
production package for channel-specific exclusions before promotion. The stable
release PR and Store submission remain separate steps. Direct production fixes
on `main` remain supported. Keep `alpha` current with those fixes.

Both release workflows request a documentation update when notifications are enabled. After a release, check the [published manual for that channel](contributing.md#hub-notifications-and-versions).

## Installation and updates

Chrome updates Store installations automatically. Follow the [workstation setup guide](workstation-setup.md#install-or-update-vaxlink) to check the installed version.

For a manual installation, IT must install each update. Download the approved ZIP and `SHA256SUMS` from the same [GitHub release](https://github.com/WDGPH/VaxLink/releases). Choose `vaxlink-prod-<version>.zip` for production or `vaxlink-alpha-<version>.zip` for testing.

1. In the download folder, run `sha256sum -c SHA256SUMS`. On Windows, run `Get-FileHash` with the ZIP filename and `-Algorithm SHA256`. Compare the result with the matching entry in `SHA256SUMS`.
2. Stop if the values differ. A match confirms that the file agrees with the release record. Check the source of the download separately. For older releases such as v1.1.5, check for a SHA-256 digest on GitHub if the checksums file is missing.
3. If local policy permits, extract the verified ZIP. Open `chrome://extensions`, turn on **Developer mode**, choose **Load unpacked** and select the folder containing `manifest.json`. Check unsaved work before reloading open Panorama tabs.

### Exceptional release-asset repair

Prefer a new version for changed release content. Normal release uploads do not
replace existing assets. The workflow's manual `existing_tag` repair path is an
exceptional administrative operation: it uses `--clobber` to replace assets and
regenerates `SHA256SUMS` from the newly packaged ZIP. Replaced bytes may differ
from the ZIP previously submitted to the Chrome Web Store or downloaded by
partners. Confirm the need and coordinate with affected partners before using
this path. Do not use it to retrofit checksums onto v1.1.5.

## Changelog workflow

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com/en/1.0.0/) with two VaxLink-specific additions:

1. **"Clinic feedback addressed" table** — for any release containing fixes driven by pilot feedback, add a table row per feedback item: a de-identified summary, what changed, and the issue refs. Share the table with the nursing team so they can see which changes shipped.
2. **Contributors line** per release. Generate code contributors with:
   ```bash
   git shortlog -sn <prev-version-commit>..<this-version-commit>
   ```
   Credit non-code contributions explicitly (e.g. `clinic feedback: WDGPH immunization nursing team`).

Review the generated changelog in the release PR on its target branch (`main` or `alpha`). Keep useful hand-curated feedback tables and a `### Known issues (tracked)` subsection with issue numbers so testers know what not to re-report. Do not manually rename sections or bump versions as a separate release step.

## Feedback traceability (feedback → issue → fix → changelog)

1. File or update one GitHub issue per problem. Use the `clinic-feedback` label, a de-identified summary and the affected build.
2. Fix commits reference the issue (`(#25)` in the subject or body).
3. Add the feedback table by hand. Link each summary to the issue and release. Keep historical entries intact.
4. After release, add the version to each issue. Close it once the clinic confirms the fix.

## Commit conventions

Use conventional commit subjects on `main` and `alpha`. For squash merges,
the PR title must follow the same convention. Enable the local `commit-msg`
hook with `npm run setup:hooks`; PR title CI also checks GitHub changes.
See [contributor setup](contributing.md#commit-and-pull-request-titles).

Examples:

- `fix: stop eating Tab keystrokes (#30)` → patch bump, "Fixed" section
- `feat: preset dose for prefilled syringes (#24)` → minor bump, "Added" section
- `feat!:` or a `BREAKING CHANGE:` footer → major bump
- `chore:`, `docs:` and `test:` are hidden. Alpha also lists `refactor:` under Changed.

### Sanity checks before any store upload

- Open the zip and confirm `manifest.json` has the right `name`/`version_name` for the listing.
- Load the extracted ZIP unpacked and confirm the extension name in Chrome and the version in the popup.
- No downloaded `nvc_bundle.json`, tests, fixtures, `node_modules`, or development-only files inside the ZIP (the package script excludes them). Verify the checksum against the final ZIP before uploading.

## Repository security settings

Repository administrators should verify Dependabot vulnerability alerts and security updates, CodeQL default setup, and secret scanning with push protection where available. `.github/dependabot.yml` groups weekly GitHub Actions and documentation tooling version updates. This configuration does not enable repository security controls. These GitHub settings are separate from this repository's files and must be checked in the repository settings page.
