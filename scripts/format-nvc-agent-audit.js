import {
  catalogueLine,
  formatGenericCoverage,
  markdownText
} from './nvc-agent-audit.js';
import { formatPresentationReview } from './nvc-overlay-audit.js';
import { qualityFindings } from './nvc-dashboard-findings.js';
import { releaseChanges } from './nvc-release-changes.js';

const number = (value) => value.toLocaleString('en-CA');
function fraction(value, total) {
  if (value == null || !total) return 'Unavailable';
  return `${number(value)} / ${number(total)} (${Math.round((100 * value) / total)}%)`;
}

const categories = [
  ['Added barcodes', 'gtin', 'addition'],
  ['Package corrections', 'gtin', 'disambiguation'],
  ['Added lots', 'lot', 'addition'],
  ['Lot corrections', 'lot', 'correction']
];

function mappingStatus(record) {
  if (
    record.upstreamState === 'no_longer_requires_overlay' &&
    record.necessity === 'Unnecessary on this snapshot'
  )
    return 'Retirement review';
  if (
    ['Still necessary on this snapshot', 'Still changes the result'].includes(
      record.necessity
    )
  )
    return 'Still needed';
  return 'Check evidence';
}

function localMappings(overlay) {
  const mappings = overlay.records.filter((r) => r.inRange !== undefined);
  const records = mappings.filter((r) => r.inRange);
  const gaps = mappings.filter((r) => r.retirementGap);
  const candidates = records.filter(
    (r) => mappingStatus(r) === 'Retirement review'
  );
  const checks = records.filter((r) => mappingStatus(r) === 'Check evidence');
  const reference = (r) =>
    markdownText(
      r.lotNumber && r.intent === 'addition'
        ? `${r.lotNumber} · ${r.identifier}`
        : r.lotNumber || r.identifier
    );
  const name = (r) =>
    markdownText(
      r.isolatedEntry.presentation ||
        r.reviewedOverlay?.presentation ||
        r.official.presentation ||
        r.din ||
        'Unknown'
    );
  const matchingExperiment = records.filter(
    (r) => r.experimentalCouldReplace && mappingStatus(r) === 'Still needed'
  );
  return [
    `**Candidates to retire: ${candidates.length} of ${records.length} mappings in range.** The official catalogue alone must reproduce the local result.`,
    ...(candidates.length ? [''] : []),
    ...candidates.map(
      (r) =>
        `- ${reference(r)} · ${name(r)}. Check older supported catalogues before removal.`
    ),
    '',
    '| Local mapping | Still needed | Candidate to retire | Check evidence |',
    '|---|---:|---:|---:|',
    ...categories.map(([label, kind, intent]) => {
      const group = records.filter(
        (r) => r.kind === kind && r.intent === intent
      );
      return `| ${label} | ${['Still needed', 'Retirement review', 'Check evidence'].map((s) => group.filter((r) => mappingStatus(r) === s).length).join(' | ')} |`;
    }),
    ...(checks.length || gaps.length || overlay.issues.length ? [''] : []),
    ...gaps.map(
      (r) => `- **Unresolved after retirement** · ${reference(r)} · ${name(r)}`
    ),
    ...checks.map(
      (r) =>
        `- **Check ${reference(r)}** · ${name(r)} · ${markdownText(r.detail || r.necessity || r.upstreamState || 'Assessment unavailable')}`
    ),
    ...overlay.issues.map(
      (issue) => `- **Mapping data:** ${markdownText(issue)}`
    ),
    ...(matchingExperiment.length
      ? [
          '',
          `Package descriptions independently support **${matchingExperiment.length}** local mappings still needed by the shipped lookup.`
        ]
      : []),
    ...formatPresentationReview(overlay, markdownText),
    ...(mappings.length
      ? [
          '',
          '<details><summary>Local barcodes, lots and products</summary>',
          '',
          '| Type | NVC versions | Package barcode or lot | Product | Assessment |',
          '|---|---|---|---|---|',
          ...mappings.map(
            (r) =>
              `| ${markdownText(r.intent || r.kind)} | ${markdownText(r.nvcVersions || '—')} | ${reference(r)} | ${name(r)} | ${r.inRange === false ? 'Inactive' : markdownText(r.necessity || r.detail || r.upstreamState)} |`
          ),
          '',
          '</details>'
        ]
      : [])
  ];
}

export function formatCoverageIssue(report, gaps, { delta, runId } = {}) {
  const c = report.productCoverage;
  const passive = c.passiveBiologics.filter(
    (r) => r.reviewedGtins.length || r.reviewedLotCodes.length
  );
  const listed = (ids) =>
    ids == null ? 'Unavailable' : ids.map(markdownText).join(', ') || 'None';
  return [
    '## What changed',
    '',
    ...releaseChanges(report, delta),
    '',
    '## NVC data quality',
    '',
    ...qualityFindings(report),
    '',
    '| Official NVC coverage | Share of active products |',
    '|---|---:|',
    `| At least one package barcode | ${fraction(c.withGtin, c.active)} |`,
    `| At least one linked lot | ${fraction(c.withLot, c.active)} |`,
    '',
    '## WDGPH additions and corrections',
    '',
    ...localMappings(report.overlay),
    ...(passive.length
      ? [
          '',
          '<details><summary>Reviewed biologic packages and lot coverage</summary>',
          '',
          '| Product | Official package barcodes | WDGPH package barcodes | Official lot | WDGPH lot mappings |',
          '|---|---|---|---|---:|',
          ...passive.map(
            (r) =>
              `| ${markdownText(r.name)} | ${listed(r.officialGtins)} | ${listed(r.reviewedGtins)} | ${r.hasOfficialLot ? 'Listed' : 'None'} | ${r.reviewedLotCodes.length} |`
          ),
          '',
          '</details>'
        ]
      : []),
    '',
    ...formatGenericCoverage(report.genericCoverage),
    '',
    `<details><summary>VaxLink Agent mappings missing for ${gaps.length} active products</summary>`,
    '',
    ...(gaps.length
      ? [
          '| Product | Affected lots | In date on ' + report.date + ' |',
          '|---|---:|---:|',
          ...[...gaps]
            .sort((a, b) => b.inDate - a.inDate)
            .map(
              (g) => `| ${markdownText(g.label)} | ${g.lots} | ${g.inDate} |`
            )
        ]
      : ['No active Agent mapping gaps.']),
    '',
    '</details>',
    '',
    '<details><summary>Audit source and catalogue version</summary>',
    '',
    catalogueLine(report),
    '',
    '</details>',
    ...(/^[1-9]\d*$/.test(runId)
      ? [
          '',
          `[Full audit and package evidence](https://github.com/WDGPH/VaxLink/actions/runs/${runId})`
        ]
      : [])
  ].join('\n');
}
