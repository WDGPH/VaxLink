import {
  appendFileSync,
  existsSync,
  readFileSync,
  writeFileSync
} from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  auditBundle,
  catalogueLine,
  findingLine,
  formatReport,
  sha256
} from './nvc-agent-audit.js';
import {
  compareNvcReleases,
  formatNvcReleaseChanges,
  snapshotNvcRelease
} from './nvc-release-changes.js';

const ref = 'alpha';
const marker = '<!-- vaxlink:nvc-agent-coverage:v1:alpha -->';
const stamp = /^<!-- coverage ([a-f0-9]{64}) (\S+) ([a-f0-9]{64}) -->$/m;
const title = 'NVC products missing VaxLink Agent mappings';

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

export async function publishCoverage(report, api, checkpoint) {
  if (!report.complete || report.ref !== ref || !report.counts.activeProducts) {
    throw new Error('Publishing requires a complete audit of alpha');
  }
  const { catalogue } = report;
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
  // Batch evidence and expiry counts can change while the same mappings are
  // still missing. Keep the issue stable until an affected presentation changes.
  const fingerprint = sha256(
    gaps.map(({ code, presentations }) => [code, presentations]).sort()
  );
  const body = [
    marker,
    `<!-- coverage ${fingerprint} ${catalogue.updated} ${catalogue.hash} -->`,
    '',
    ...(gaps.length
      ? [
          'These active NVC tradenames need a VaxLink Agent mapping review.',
          '',
          ...gaps.map(findingLine),
          '',
          'Verify the Agent in Panorama before adding or changing a rule.'
        ]
      : ['The complete audit found no active Agent mapping gaps.']),
    '',
    catalogueLine(report)
  ].join('\n');

  const head = await api('/git/ref/heads/alpha');
  if (head.object?.sha !== report.commit)
    throw new Error('Audited commit is no longer the alpha head');
  if (prior?.[1] === fingerprint) return 'Findings unchanged';
  if (!gaps.length && (!issue || issue.state === 'closed'))
    return 'No active gaps';
  if (issue) {
    await api(`/issues/${issue.number}`, 'PATCH', { body, state: 'open' });
    return `Updated #${issue.number}`;
  }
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
  const summary = previousRelease
    ? formatNvcReleaseChanges(
        compareNvcReleases(previousRelease, releaseSnapshot)
      )
    : `## NVC release changes\n\nNVC ${releaseSnapshot.releaseVersion} is the baseline. Counts will be available after the next distinct release is observed.\n`;
  return { releaseSnapshot, previousRelease, summary };
}

async function publishFile(file, previous, next) {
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
  const { releaseSnapshot, previousRelease, summary } =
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
  console.log(await publishCoverage(report, api, checkpoint));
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
