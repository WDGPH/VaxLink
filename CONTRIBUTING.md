# Contributing to VaxLink

Coding agents should read [AGENTS.md](https://github.com/WDGPH/VaxLink/blob/alpha/AGENTS.md) for shared project guidance.

## Repository Layout

- `apps/extension/` — Chrome extension (Manifest V3), no build step, plain JS
- `apps/extension-tests/` — extension test suite (kept outside `apps/extension/` so the Chrome Web Store zip stays clean)
- `scripts/` — shell utilities
- `docs/` — source for the staff and maintainer guides
- `skills/` — Claude Code skill definitions for common extension workflows

## Chrome Extension

Load `apps/extension/` as an unpacked extension in `chrome://extensions` with Developer mode on to test manually.

```bash
# Syntax check individual files
node --check apps/extension/content.js
node --check apps/extension/popup.js
node --check apps/extension/popup-inventory.js

# Run the automated test suite
cd apps/extension-tests && npm test
```

See `apps/extension/README.md` for the module breakdown and storage model.

## Panorama DOM Fixtures

**Never commit a live-session DOM capture.** Panorama and similar EMR pages can contain real patient data (name, client ID, address). If you need a fixture to test or debug a selector:

- Capture from a training/UAT environment only, never production.
- Sanitize to the minimal structural fragment you actually need (e.g. the specific `<select>`/`<input>` elements and their field IDs), not the full page.
- See `apps/extension-tests/panorama-reason-consent.test.js` for the pattern: inline HTML fragments embedded directly in the test, no fixture files on disk.

## Formatting

Install the formatter and enable the hooks once per clone:

```bash
npm ci
npm run setup:hooks
```

Format the files you changed, review them, then stage and commit:

```bash
npm run format -- apps/extension/popup.js
git add apps/extension/popup.js
git commit -m "fix: describe the change"
```

The pre-commit hook checks what you staged, including partially staged files.
Stage or restore changes to formatter settings before committing. Actions uses
the same rules to check files changed by a PR or push. Generated changelogs and
local catalogue snapshots are excluded.

If you already use a custom hooks path, setup leaves it alone. Add
`.githooks/pre-commit` and `.githooks/commit-msg` to your existing setup.

## Commit and pull request titles

Use Conventional Commit titles for local commits and pull requests. With squash
merging, the PR title becomes the commit subject that release-please reads.
For example, use `fix: preserve vaccine lot numbers`, `feat: add a workflow`, or
`ci: check release packaging`. An optional scope and `!` for breaking changes are
supported, such as `fix(scanner)!: change scan framing`.

Enable the local `commit-msg` hook once per clone (Node.js is required):

```bash
npm run setup:hooks
```

The hook rejects invalid commit subjects before Git creates the commit. Normal
merge commits keep Git's generated message. If you already use a custom hooks
path, integrate `.githooks/commit-msg` into your existing setup instead of
replacing it.

The **PR title / conventional-title** check applies the same rule to PR titles
and reruns when a title changes. Keep the conventional subject when confirming a
squash merge; local hooks do not run on GitHub. The CI check reports failures;
blocking a merge also depends on the repository's required-check settings.

`fix:` and `feat:` are release-worthy changes; maintenance titles such as `ci:`
and `docs:` remain valid without forcing a release. See the
[release process](https://github.com/WDGPH/VaxLink/blob/alpha/docs/RELEASING.md#commit-conventions).

## Pull Requests

- Let `scripts/package-extension.sh` set the extension name for each channel. Release-please manages versions separately on `alpha` and `main`; do not change them by hand.
- Run `npm test` for extension changes. Run the strict build below for documentation changes.

## NVC Agent coverage

Use a local NVC bundle to check the extension's Agent mapping offline. Pass a UTC
date to reproduce the expiry counts. Omit it to use today's UTC date.

```bash
./scripts/fetch-nvc.sh tmp/nvc.json
node scripts/nvc-agent-audit.js tmp/nvc.json 2026-12-01
node scripts/nvc-agent-audit.js tmp/nvc.json 2026-12-01 --json
```

The audit checks each indexed tradename presentation and resolves each distinct
indexed lot with the extension's resolver. The authoritative Tradename ValueSet
supplies concept status. Active gaps can include products with no lots or only
expired lots. The report shows inactive gaps and known uncertainties, such as
duplicate lots, separately. Missing statuses, unreadable identities and invalid
catalogues prevent issue updates. Verify picklist availability in Panorama.

To compare the audit with a Training picklist, open the Multiple grid with a
blank Agent row. In Chrome DevTools, copy the choices from that row's native
Agent dropdown. A Details row can show only its selected Agent after a refresh.

```js
const agentMenu = document.querySelector(
  'select[id$=":immsAgentMenu:selectOneMenu_input"]'
);
const choices = Array.from(agentMenu.options)
  .filter((option) => option.value)
  .map((option) => ({
    id: option.value,
    label: option.text.trim(),
    disabled: option.matches(':disabled')
  }));
copy(JSON.stringify(choices, null, 2));
```

Save the JSON locally as `tmp/panorama-agents.json`. Record the Training
environment and capture date alongside it. Keep full chart captures out of Git.

```bash
node scripts/nvc-agent-audit.js tmp/nvc.json --panorama-agents tmp/panorama-agents.json
```

The comparison shows which Agent labels this catalogue resolves to and which
ones the captured form offers. Review the product and formulation before adding
a mapping. Lot availability is a separate check. Panorama can offer the correct
Agent while omitting an NVC-matched lot from that row's Lot dropdown. Record
that as unavailable on the observed form and leave the dose for staff review.

WDGPH maintains reviewed package and lot associations in
`apps/extension/worker/catalogue/catalogue-overlay.json`. A new verified
Canadian GTIN can be added in a data-only PR. Record the DIN, package evidence
and NVC release reviewed. For a shared DIN, establish which presentation the
label supports. A package match identifies a product. Only the official batch
record can supply an NVC lot match and expiry.

The audit compares the official result, each reviewed association in isolation
and the full overlay. It reports changes to the presentation and Panorama Agent.
When upstream evidence conflicts or an entry appears redundant, review its
source and older supported caches before changing it. See the
[maintenance guide and worked example](https://github.com/WDGPH/VaxLink/blob/alpha/skills/vaxlink-nvc-maintenance/SKILL.md)
for the FHIR properties, packaging levels and evidence requirements.

### Reading the package evidence

The same audit compares six ways to identify a presentation. A uses the
official DIN links. B uses the shipped resolver and reviewed associations.
C checks formulation wording, D checks quantities and per-unit volumes, and
E combines package evidence. F also considers a lot. A–E count official GTINs.
F counts possible GTIN and lot pairs. A pair in this analysis does not establish
that a carton was scanned with that lot.

Use `--json` to inspect a result by GTIN. Check the original bilingual
descriptions, the DIN and the linked tradenames before proposing a change.
Package size, concentration and the number of units in a carton describe
different things. Check the label when they appear to disagree. The overlay
assessment also covers reviewed packages absent from the official GTIN table.
Those packages are reported separately from official barcode coverage.

### Publishing the report

Relevant pull requests and pushes to `alpha` run offline fixtures. The live
audit checks `alpha` on Fridays at 18:23 UTC and supports manual dispatch for
an off-cycle release. It updates the [catalogue dashboard](https://github.com/WDGPH/VaxLink/issues/150)
with release changes, flagged package records and a count of reviewed local
mappings still needed. A mapping becomes a candidate for removal when the
official lookup reproduces the reviewed result on its own. Check older
supported catalogues before retiring it. The dashboard uses fixed rules and
tables. The full audit retains the evidence for each package and lot.
A change in the affected presentations can reopen the issue. A maintainer
can close it when review is complete. Publication checks the current `alpha`
commit and catalogue freshness against the previous checkpoint and issue.

The run summary also compares the current bundle with the previous distinct
release the workflow observed. It counts added, removed and revised lot records
by NVC lot concept code. It lists changes to the current expiry (`expiryDate`)
and shows changes to the resources, fields and types present in the bundle.
The initial run with lot data establishes a baseline. The checkpoint retains
two releases so rerunning the same version keeps its comparison visible. If a
release is missed, the summary names the two versions it actually compared.

Scheduled runs start when the workflow reaches the default branch (`main`).
Manual dispatch also depends on registration there. Both evaluate the current
`alpha` branch.

## Documentation

This repository owns the Markdown, navigation, Markdown extensions and locked
build dependencies. The PHIZ documentation hub in `WDGPH/docs` owns the published
theme and release URLs. [VaxLink documentation](https://docs.phiz.ca/vaxlink/)

Check and preview the docs locally:

```bash
uv sync --locked --group docs
uv run --locked --group docs python -m mkdocs build --strict
uv run --locked --group docs python -m mkdocs serve
```

Open the address printed by MkDocs. The local preview uses Material. The
`docs.yml` workflow runs the strict build on pushes to `main` and `alpha` and on
pull requests. The hub handles publication.

### Hub notifications and versions

Set `DOCS_HUB_NOTIFY_ENABLED` to `true` to enable notifications. Set
`DOCS_HUB_TRIGGER_TOKEN` to a GitHub token with Actions write access to
`WDGPH/docs`. Only notification steps use that token.

- Main pushes request the hub's `publish.yml` workflow for `WDGPH/VaxLink` with
  `deploy=true`. The hub's deployment gate still controls publication.
- Stable version tags added or deleted request the hub's `refresh-releases.yml`
  workflow. Release Please also requests it when it creates a stable release.
- Run **Notify documentation hub** on `main` if the automatic request was missed.
  The manual run requests both workflows.

The hub's latest manual follows `main`. Its `versions.lock.json` pins the
release commits used for versioned manuals. When an older stable tag is
corrected or deleted, run **Notify documentation hub** on `main`, then review the
hub's release-lock PR and build. Keep historical manuals tied to their release
sources. The first release with a MkDocs manual was `v1.1.2`.

## Checking a chart change

Run `npm ci` and `npm test` from the repository root. For changes to Multiple Immunizations, also run:

```bash
npx playwright-core install chromium
npm run test:browser
```

The browser checks load the extension in fresh profiles. Popup checks cover scanner setup, moving and restoring scans, Local Activity and Debug downloads, and exporting Inventory while a save is in progress. Chart checks use local pages on the Training address. They exercise Single Agent selection, repeated Multiple scans, a wrong default Lot, Delete, replacement controls and leaving the chart. The worker receives sample barcode text and workstation state. For physical scanner acceptance and reconciling a record saved in Panorama, see `docs/scanner-acceptance.md`.

To check a packaged build, extract the Alpha ZIP and set `VAXLINK_EXTENSION_DIR` to the folder containing its manifest before running `npm run test:browser`. Extension CI runs this check against the Alpha ZIP it produces.

See `docs/architecture.md` to locate the chart, session, tray, and Debug code for each step.

## Replaying a Multiple detail visit

From a local checkout, open `scripts/detail-replay/index.html` in a browser. Choose the JSON downloaded from **Settings → Troubleshooting** and select the visit. Each observation shows the choice the installed build made. The viewer runs this checkout's decision code on the recorded facts and highlights the first difference in action, reason or visit row. Visit rows are numbered in the order of the populated grid at Enter Details and keep their numbers through a reorder or Delete. Expand **Decision inputs** to see which facts were available.

Follow the results as well as the choices. A submitted fill can still be interrupted. A verified fill describes the chart readback. A committed archive confirms the worker moved that scan to Recent Scans. Staff confirm a saved immunization in Panorama.

To check the same export from a terminal, run:

```sh
node scripts/replay-detail.js "path/to/debug.json"
```

Pass a visit number to limit the report. Add an observation number to print a small JSON fixture with its validated input and recorded choice. For example, if the report shows visit 1000017 and observation 12:

```sh
node scripts/replay-detail.js "path/to/debug.json" 1000017 12
```

Save the printed JSON under `apps/extension-tests/detail-cases/` with a name that describes the case. Review `expected` and set it to the clinically intended action, reason and row. The recorded choice used to populate it can be the bug being fixed. Run `node --test apps/extension-tests/detail-replay.test.js` to check every saved case against `chooseNextDetailAction`. The cases also run in `npm test`. Keep the original export outside the repository.

The report covers the observations retained at export. It marks missing, unreadable and unsupported observations as gaps. Earlier exports may have no replayable visits. A difference describes what this checkout would decide at that point. Only a browser run can show what Panorama would display after that different action.
