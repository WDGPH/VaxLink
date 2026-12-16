# Contributing to VaxLink

Coding agents should read [AGENTS.md](https://github.com/WDGPH/VaxLink/blob/alpha/AGENTS.md) for shared project guidance.

Start from `alpha` for the next release candidate. Use Node.js 22 to match CI. From the repository root, run `npm ci`, then `npm run setup:hooks`. See [formatting](#formatting) if you already use Git hooks.

- For chart changes, [test with a fictional record](#checking-a-chart-change) or [replay a visit](#replaying-a-multiple-detail-visit).
- For vaccine matches, [check the catalogue](#nvc-agent-coverage).
- For guide changes, [preview the site](#documentation) and [check which version will publish](#hub-notifications-and-versions).

## Repository Layout

- `apps/extension/` — Chrome extension (Manifest V3), no build step, plain JS
- `apps/extension-tests/` — extension test suite (kept outside `apps/extension/` so the Chrome Web Store zip stays clean)
- `scripts/` — shell utilities
- `docs/` — source for the staff and maintainer guides
- `skills/` — reference guides for common extension tasks

## Chrome Extension

Load `apps/extension/` as an unpacked extension in `chrome://extensions` with Developer mode on to test manually.

```bash
# Syntax check individual files
node --check apps/extension/content.js
node --check apps/extension/popup.js
node --check apps/extension/popup-inventory.js

# Run the automated test suite
npm test
```

See the [extension overview](https://github.com/WDGPH/VaxLink/blob/alpha/apps/extension/README.md) for the modules and storage model.

## Panorama DOM Fixtures

**Never commit a live-session DOM capture.** Panorama and similar EMR pages can contain real patient data (name, client ID, address). If you need a fixture to test or debug a selector:

- Capture from a training/UAT environment only, never production.
- Sanitize to the minimal structural fragment you actually need (e.g. the specific `<select>`/`<input>` elements and their field IDs), not the full page.
- See `apps/extension-tests/panorama-reason-consent.test.js` for the pattern: inline HTML fragments embedded directly in the test, no fixture files on disk.

## Formatting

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

The local hook checks the title before Git commits. Merge commits keep their generated titles.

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

The **Panorama Agent mappings** table lists generic concepts that need more
evidence or lack a mapping. Add a quoted code and Agent to
[`panorama-agent-codes.js`](https://github.com/WDGPH/VaxLink/blob/alpha/apps/extension/shared/panorama-agent-codes.js)
only when every presentation of that generic uses the same Agent. For example,
trivalent influenza needs route or product information to distinguish nasal
and injectable vaccines. The separate trivalent list holds NVC Tradename
codes whose full names specify an injection when the route is missing.
Keep the decision logic in `panorama-agent-mapping.js`.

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

### Overlay intents

Each rule in `apps/extension/worker/catalogue/catalogue-overlay.json` has
one `intent`. It tells VaxLink what to do when the NVC release and the
catalogue evidence match. Explain why the rule is needed in the PR.

| CodeSystem                 | `intent`         | What VaxLink does                                                                                                                             |
| -------------------------- | ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `vaxlink-gtin`             | `addition`       | Links a missing package GTIN to a DIN and a single presentation.                                                                              |
| `vaxlink-gtin`             | `disambiguation` | Uses package details to distinguish presentations that share a DIN.                                                                           |
| `vaxlink-lot-associations` | `addition`       | Identifies a presentation by exact lot number when the NVC lacks the lot. Any scanned GTIN must agree. Expiry stays unverified.               |
| `vaxlink-lot-associations` | `correction`     | Selects the correct tradename for one exact NVC lot record. The printed lot number alone is insufficient.                                     |
| `vaxlink-presentations`    | `adult-label`    | Appends “(adult)” if the picklist name lacks it and the English clinical designation agrees with the name.                                    |
| `vaxlink-presentations`    | `clinical-label` | Uses the English clinical designation without its bracketed prefix, preserving details such as strength or age group.                         |
| `vaxlink-presentations`    | `equivalence`    | Uses a shared clinical identity when all expected supplier records for the DIN agree on the clinical fields. Leaves the supplier unspecified. |
| `vaxlink-products`         | `addition`       | Supplies a reviewed product whose DIN the NVC lacks. GTIN and lot additions can name it. Any NVC product for the DIN takes precedence.        |

Packages use the GTIN as their ID. Lot corrections use the exact NVC lot
concept code. For lot additions, presentation rules and products, assign
the next three-digit number within the intent, starting at `001` (for example,
`addition-001`). Keep IDs stable when reordering rules and never reuse a
retired ID. For example, `clinical-label-002` covers two tradenames.
The dashboard shows each NVC product separately under that ID.
A dash in the product column means the NVC supplied no single name.

Set `nvcVersions` to the releases where the rule applies. For example,
`1.140-1.142, 1.145+` skips 1.143 and 1.144. Unversioned catalogues cannot
activate local rules.

Review reports sent to VaxLink support against the Canadian label and the
latest NVC. Add verified GTINs and lots in a data-only PR. Document the issue,
affected identifiers, NVC release checked and supporting sources or stock
checks in the PR. Include verification dates when known. Keep draft rules
out of the published catalogue.

For a missing lot, verify the printed number, DIN and presentation against
the package or a trusted stock record. Keep one rule per lot across package
sizes. Review any missing GTIN separately. For a shared DIN, establish which
presentation the evidence supports. A package
match identifies a product. Only the official batch record can supply an NVC
lot match and expiry.

A product the NVC does not list, such as a diagnostic biologic, needs a
`vaxlink-products` entry before its lots or packages can be added. Confirm the
DIN is absent from the current NVC. Record the SNOMED CT concept that Panorama
uses for the product in `genericConcept`, and map that concept to the Panorama
Agent in `shared/panorama-agent-codes.js`. Rules for the product name it in
their tradename extension with the `vaxlink-products` system and omit
`expectedGeneric`.

Periodically use the [catalogue dashboard](https://github.com/WDGPH/VaxLink/issues/150)
to group verified gaps for the NVC team. Share only the relevant product and
lot evidence. Leave out the reporter's details and original email. Once the
NVC publishes an equivalent result, check it with the official lookup and
close the applicable interval at the last affected release.

The audit compares the official result, each reviewed association in isolation
and the full overlay. It reports changes to the presentation and Panorama Agent.
It also compares each local label and equivalence with the official catalogue.
When upstream evidence conflicts or an entry appears redundant, review its
source and older supported caches before changing it. See the
[maintenance guide and worked example](https://github.com/WDGPH/VaxLink/blob/alpha/skills/vaxlink-nvc-maintenance/SKILL.md)
for the FHIR properties, packaging levels and evidence requirements.

### Publishing the report

Relevant pull requests against `alpha` run offline fixtures. The live audit checks
`alpha` on Mondays at 8:23 a.m. Toronto time and when a push to `alpha` changes
the catalogue overlay, Agent lookup or matching rules. GitHub starts the Monday
schedule from `main` and checks out `alpha`. For an off-cycle run, dispatch the
workflow on `alpha`. It updates the [catalogue dashboard](https://github.com/WDGPH/VaxLink/issues/150)
with release changes, flagged package records and a count of reviewed local
mappings still needed. A mapping becomes a candidate for removal when the
official lookup reproduces the reviewed result on its own. Check older
supported catalogues before retiring it. The dashboard uses fixed rules and
tables. Use the JSON audit artifact to inspect the package checks and overlay decisions.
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

- A push to `main` requests an update to the [development manual](https://docs.phiz.ca/vaxlink/latest/). A push to `alpha` checks the docs without publishing them.
- When Release Please creates a stable release or an Alpha prerelease, it requests `refresh-releases.yml` in `WDGPH/docs`. Adding or deleting a stable tag also requests a refresh.
- The hub records release commits in `versions.lock.json` and requests `publish.yml` when the selection changes. The [Alpha manual](https://docs.phiz.ca/vaxlink/prerelease/) follows the highest eligible published candidate. The [stable manual](https://docs.phiz.ca/vaxlink/) follows the approved release. The first version with a manual was `v1.1.2`.

**If the manual is missing**, check the release notification and the hub’s **Update documentation releases** run. If the notification never arrived, run **Notify documentation hub** on `main`. If the refresh saved the version but failed to request publication, rerun its failed job. The retry requests publication even when the version is already recorded. Check the publication run and the version shown on the site.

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

From a local checkout, open `scripts/detail-replay/index.html` in a browser. Choose the JSON downloaded from **Settings → Workstation → Record troubleshooting details → Download** and select the visit. Each observation shows the choice the installed build made. The viewer runs this checkout's decision code on the recorded facts and highlights the first difference in action, reason or visit row. Visit rows are numbered in the order of the populated grid at Enter Details and keep their numbers through a reorder or Delete. Expand **Decision inputs** to see which facts were available.

Follow the results as well as the choices. A submitted fill can still be interrupted. A verified fill describes the chart readback. A committed archive confirms the worker moved that scan to Recent Scans. Staff confirm a saved immunization in Panorama.

To check the same export from a terminal, run:

```sh
node scripts/replay-detail.js "path/to/debug.json"
```

Pass a visit number to limit the report. Add an observation number to print a small JSON fixture with its validated input and recorded choice. For example, if the report shows visit 1000017 and observation 12:

```sh
node scripts/replay-detail.js "path/to/debug.json" 1000017 12
```

Check that the example contains only fictional data. Save the printed JSON under `apps/extension-tests/detail-cases/` with a name that describes the case. Review `expected` and set it to the clinically intended action, reason and row. The recorded choice used to populate it can be the bug being fixed. Run `node --test apps/extension-tests/detail-replay.test.js` to check every saved case against `chooseNextDetailAction`. The cases also run in `npm test`. Keep the original export outside the repository.

The report covers the observations retained at export. It marks missing, unreadable and unsupported observations as gaps. Earlier exports may have no replayable visits. A difference describes what this checkout would decide at that point. Only a browser run can show what Panorama would display after that different action.
