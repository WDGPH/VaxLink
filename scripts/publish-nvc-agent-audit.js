import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditBundle, formatReport, sha256 } from './nvc-agent-audit.js';
import { formatCoverageIssue } from './format-nvc-agent-audit.js';
import {
  compareNvcReleases,
  formatNvcReleaseChanges,
  snapshotNvcRelease
} from './nvc-release-changes.js';

const ref = 'alpha';
const marker = '<!-- vaxlink:nvc-agent-coverage:v1:alpha -->';
const layout = '<!-- vaxlink:nvc-release-summary:v4 -->';
const stamp = /^<!-- coverage ([a-f0-9]{64}) (\S+) ([a-f0-9]{64}) -->$/m;

function checkFreshCatalogue(current, previous) {
  if (!previous) return;
  const time = Date.parse(previous.updated);
  if (!Number.isFinite(time) || !/^[a-f0-9]{64}$/.test(previous.hash)) {
    throw new Error('Unreadable NVC audit checkpoint');
  }
  const now = Date.parse(current.updated);
  if (now < time || (now === time && current.hash !== previous.hash)) {
    throw new Error(
      'NVC bundle predates or conflicts with a previously audited snapshot'
    );
  }
}

function assessmentStamp(report, delta) {
  // These lot expiry totals depend on the audit date, even for the same data.
  const { withInDateLot, passiveBiologics, ...coverage } =
    report.productCoverage;
  const { ambiguousLots, ...presentations } = report.presentations;
  const { experiment, ...overlay } = report.overlay;
  const { commit, ...overlayExperiment } = experiment;
  const digest = sha256({
    coverage,
    passiveBiologics: passiveBiologics.map(
      ({ hasInDateOfficialLot, ...record }) => record
    ),
    presentations,
    overlay,
    overlayExperiment,
    delta
  });
  return `<!-- assessment ${digest} -->`;
}

export async function publishCoverage(report, api, checkpoint, issueContext) {
  if (!report.complete || report.ref !== ref || !report.counts.activeProducts) {
    throw new Error('Publishing requires a complete audit of alpha');
  }
  const { catalogue } = report;
  if (!/^\d+(?:\.\d+)+$/.test(catalogue.releaseVersion))
    throw new Error('Invalid catalogue release version');
  const title = `NVC ${catalogue.releaseVersion} products missing VaxLink Agent mappings`;
  checkFreshCatalogue(catalogue, checkpoint);
  const owned = [];
  for (let page = 1; ; page++) {
    const issues = await api(`/issues?state=all&per_page=100&page=${page}`);
    owned.push(
      ...issues.filter(
        (issue) =>
          !issue.pull_request &&
          issue.user?.id === 41898282 &&
          issue.user.login === 'github-actions[bot]' &&
          issue.body?.split('\n')[0] === marker
      )
    );
    if (issues.length < 100) break;
  }
  if (owned.length > 1)
    throw new Error('Multiple workflow-owned NVC coverage issues');
  const [issue] = owned;
  const prior = issue?.body.match(stamp);
  if (issue && !prior)
    throw new Error('Unreadable workflow-owned issue checkpoint');
  if (prior)
    checkFreshCatalogue(catalogue, { updated: prior[2], hash: prior[3] });

  const gaps = report.findings.filter(({ status }) => status === 'active');
  // Only a changed set of active mapping gaps can reopen a closed issue.
  const fingerprint = sha256(
    gaps.map(({ code, presentations }) => [code, presentations]).sort()
  );
  const assessment = assessmentStamp(report, issueContext?.delta);
  const body = [
    marker,
    `<!-- coverage ${fingerprint} ${catalogue.updated} ${catalogue.hash} -->`,
    layout,
    assessment,
    '',
    formatCoverageIssue(report, gaps, issueContext)
  ].join('\n');

  const head = await api('/git/ref/heads/alpha');
  if (head.object?.sha !== report.commit)
    throw new Error('Audited commit is no longer the alpha head');
  const sameGaps = prior?.[1] === fingerprint;
  if (issue && (sameGaps || (!gaps.length && issue.state === 'closed'))) {
    const [, , previousLayout, previousAssessment] = issue.body.split('\n', 4);
    if (
      sameGaps &&
      issue.title === title &&
      prior[2] === catalogue.updated &&
      prior[3] === catalogue.hash &&
      previousLayout === layout &&
      previousAssessment === assessment
    ) {
      return 'Findings unchanged';
    }
    // Refresh the report while preserving issue state.
    await api(`/issues/${issue.number}`, 'PATCH', { title, body });
    return `Updated release on #${issue.number}`;
  }
  if (issue) {
    await api(`/issues/${issue.number}`, 'PATCH', {
      title,
      body,
      state: 'open'
    });
    return `Updated #${issue.number}`;
  }
  if (!gaps.length) return 'No active gaps';
  const created = await api('/issues', 'POST', { title, body });
  return `Created #${created.number}`;
}

export function prepareReleaseComparison(bundle, checkpoint) {
  const releaseSnapshot = snapshotNvcRelease(bundle);
  const previousRelease =
    checkpoint?.releaseSnapshot?.releaseVersion ===
    releaseSnapshot.releaseVersion
      ? checkpoint.previousRelease
      : checkpoint?.releaseSnapshot;
  const delta =
    previousRelease && compareNvcReleases(previousRelease, releaseSnapshot);
  const summary = delta
    ? formatNvcReleaseChanges(delta)
    : `## NVC release changes\n\nNVC ${releaseSnapshot.releaseVersion} is the baseline. Counts will be available after the next distinct release is observed.\n`;
  return { releaseSnapshot, previousRelease, delta, summary };
}

async function publishFile(file, previous, next, presentationFile) {
  const {
    GITHUB_REPOSITORY,
    GITHUB_TOKEN,
    GITHUB_STEP_SUMMARY,
    VAXLINK_AUDIT_COMMIT
  } = process.env;
  if (
    GITHUB_REPOSITORY !== 'WDGPH/VaxLink' ||
    !GITHUB_TOKEN ||
    !/^[a-f0-9]{40}$/.test(VAXLINK_AUDIT_COMMIT)
  ) {
    throw new Error(
      'Publishing requires the VaxLink workflow credentials and checked-out commit'
    );
  }
  const bundle = JSON.parse(readFileSync(file, 'utf8'));
  const checkpoint = existsSync(previous)
    ? JSON.parse(readFileSync(previous, 'utf8'))
    : undefined;
  const { releaseSnapshot, previousRelease, delta, summary } =
    prepareReleaseComparison(bundle, checkpoint);
  // Publish the observed structural changes even if the Agent audit can no longer read the bundle.
  function writeSummary(markdown) {
    console.log(markdown);
    if (GITHUB_STEP_SUMMARY)
      appendFileSync(GITHUB_STEP_SUMMARY, markdown + '\n');
  }
  writeSummary(summary);
  const report = auditBundle(bundle, {
    ref,
    commit: VAXLINK_AUDIT_COMMIT,
    date: new Date().toISOString().slice(0, 10)
  });
  writeSummary(formatReport(report));
  if (presentationFile) {
    const {
      ref,
      commit,
      date,
      catalogue,
      presentations,
      productCoverage,
      overlay
    } = report;
    writeFileSync(
      presentationFile,
      JSON.stringify({
        ref,
        commit,
        date,
        catalogue,
        presentations,
        productCoverage,
        overlay
      })
    );
  }
  const api = async (path, method = 'GET', body) => {
    const response = await fetch(
      `https://api.github.com/repos/${GITHUB_REPOSITORY}${path}`,
      {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(30000),
        headers: {
          Accept: 'application/vnd.github+json',
          Authorization: `Bearer ${GITHUB_TOKEN}`,
          'Content-Type': 'application/json'
        },
        body: body && JSON.stringify(body)
      }
    );
    if (!response.ok)
      throw new Error(
        `GitHub API ${method} ${path} failed with HTTP ${response.status}`
      );
    return response.json();
  };
  console.log(
    await publishCoverage(report, api, checkpoint, {
      delta,
      runId: process.env.GITHUB_RUN_ID
    })
  );
  writeFileSync(
    next,
    JSON.stringify({ ...report.catalogue, releaseSnapshot, previousRelease })
  );
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  await publishFile(...process.argv.slice(2));
}
