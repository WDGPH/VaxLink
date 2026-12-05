import { catalogueLine, markdownText } from './nvc-agent-audit.js';

const count = (n, one, many = one + 's') =>
  `${n.toLocaleString('en-CA')} ${n === 1 ? one : many}`;
const labels = (values) =>
  [...new Set(values.filter(Boolean))].map(markdownText).join(', ');

function gapSummary(gaps, date, coverage) {
  if (!gaps.length)
    return ['The complete audit found no active Agent mapping gaps.'];
  const sum = (field) => gaps.reduce((total, gap) => total + gap[field], 0);
  return [
    `**Check the Panorama Agent for ${count(gaps.length, 'active product')}.** VaxLink is missing a mapping for the products below. ${sum('inDate')} of their ${count(sum('lots'), 'affected lot')} were in date on ${date}.`,
    '',
    '| Product | Linked GTINs | Affected lots | In date |',
    '|---|---:|---:|---:|',
    ...gaps.map(
      (gap) =>
        `| **${markdownText(gap.label)}** | ${coverage.gtinsByConcept?.[gap.code] ?? (coverage.withGtin === null ? 'Unknown' : 0)} | ${gap.lots} | ${gap.inDate} |`
    ),
    '',
    '<details><summary>Product codes and example lots</summary>',
    '',
    '| Product | DIN | NVC tradename concept | Example lot |',
    '|---|---|---|---|',
    ...gaps.map((gap) => {
      const kind = ['in date', 'expired', 'unknown'].find(
        (key) => gap.examples[key]
      );
      const example = kind
        ? markdownText(gap.examples[kind]) +
          ' · ' +
          (kind === 'unknown' ? 'expiry unknown' : kind)
        : '—';
      return `| ${markdownText(gap.label)} | ${labels(gap.presentations.map(([din]) => din)) || '—'} | ${markdownText(gap.code)} | ${example} |`;
    }),
    ...(sum('expiryUnknown')
      ? [
          '',
          `Expiry was unknown for ${count(sum('expiryUnknown'), 'affected lot')}.`
        ]
      : []),
    '',
    '</details>'
  ];
}

function packageFindings(p) {
  if (p.status !== 'complete')
    return [
      `The experimental GTIN audit was ${markdownText(p.status)}. ${labels(p.limitations)}`
    ];
  const cases = [];
  const named = (row) => labels(row.properties.brand) || markdownText(row.gtin);
  const selected = p.rows.filter(
    (row) =>
      row.strategies.A.status === 'ambiguous' &&
      row.strategies.E.status === 'resolved'
  );
  if (selected.length) {
    const agreed = selected.filter(
      ({ strategies: { B, E } }) => B.code === E.code && B.agent === E.agent
    );
    const examples = selected
      .slice(0, 4)
      .map(
        (row) => labels(row.properties.shortDescriptionEnglish) || named(row)
      );
    cases.push(
      `**Package descriptions** distinguished ${count(selected.length, 'presentation')} that shared a drug identification number (DIN): ${examples.join(', ')}${selected.length > examples.length ? ', …' : ''}. VaxLink already selected the same product and Agent for ${agreed.length} of ${selected.length}.`
    );
  }
  const equivalent = p.rows.filter(
    (row) => row.strategies.E.status === 'equivalent'
  );
  if (equivalent.length)
    cases.push(
      `${count(equivalent.length, 'package')} (${[...new Set(equivalent.map(named))].slice(0, 4).join(', ')}) mapped to clinically equivalent concepts. The exact supplier remains open.`
    );
  const ambiguous = p.rows.filter(
    (row) => row.strategies.E.status === 'ambiguous'
  );
  for (const row of ambiguous.slice(0, 4)) {
    const missingVariant =
      !row.evidence.some((item) => item.attribute === 'variant') &&
      p.candidates.some(
        (c) =>
          row.codes.includes(c.code) &&
          row.dins.includes(c.din) &&
          c.evidence.some((item) => item.attribute === 'variant')
      );
    cases.push(
      `${named(row)} (${markdownText(row.gtin)}) remains ambiguous. ${missingVariant ? 'The package description gives no strain to distinguish the candidates.' : markdownText(row.strategies.E.reason) + '.'}`
    );
  }
  const changes = p.rows.filter(
    ({ strategies: { B, E } }) => B.code !== E.code || B.agent !== E.agent
  );
  for (const row of changes.slice(0, 4)) {
    const { B, E } = row.strategies;
    cases.push(
      `**Review ${named(row)}** (GTIN ${markdownText(row.gtin)}). ${markdownText(E.reason)}. VaxLink's current Agent: ${markdownText(B.agent || 'unassigned')}. Agent using the package evidence: ${markdownText(E.agent || 'unassigned')}.`
    );
  }
  if (ambiguous.length > 4 || changes.length > 4)
    cases.push('Additional cases are listed in the full audit.');
  return cases.length
    ? cases.map((line) => '- ' + line)
    : [
        'The experiment found no shared-DIN selections, equivalent or ambiguous packages, or changes to the production identity or Agent.'
      ];
}

function overlayTable(overlay) {
  const records = overlay.records.filter(
    (record) => record.reviewStatus === 'reviewed'
  );
  if (!records.length) return ['No reviewed mappings are available.'];
  return [
    '| Reviewed mapping | Product | Assessment |',
    '|---|---|---|',
    ...records.map((record) => {
      const name =
        record.isolatedEntry.presentation ||
        record.official.presentation ||
        record.din ||
        'Unknown';
      const reference =
        record.kind === 'lot'
          ? 'Lot ' + (record.lotNumber || record.identifier)
          : 'GTIN ' + record.identifier;
      const status =
        record.necessity || record.upstreamState.replaceAll('_', ' ');
      const evidence = record.experimentalCouldReplace
        ? ' Package descriptions give the same result. Check the barcode on the package and test older catalogues before removing a mapping.'
        : '';
      return `| ${markdownText(reference)} | ${markdownText(name)} | ${markdownText(status)}.${evidence} |`;
    })
  ];
}

function passiveBiologicsCoverage(rows) {
  const displayed = rows.filter(
    (row) => row.reviewedGtins.length || row.reviewedLotCodes.length
  );
  const packages = new Set(displayed.flatMap((row) => row.reviewedGtins)).size;
  const presentations = displayed.filter(
    (row) => row.reviewedGtins.length
  ).length;
  return [
    '## Reviewed passive biologics',
    '',
    ...(displayed.length
      ? [
          `WDGPH provides ${count(packages, 'reviewed GTIN')} across ${count(presentations, 'active passive biologic presentation')}. A package mapping identifies the product. Lot coverage comes from separate evidence.`,
          '',
          '| Product | Canadian DIN | Official NVC GTINs | Reviewed WDGPH GTINs | Official lot | Reviewed lot concept |',
          '|---|---|---|---|---|---|',
          ...displayed.map(
            (row) =>
              `| ${markdownText(row.name)} | ${labels(row.dins) || 'Unavailable'} | ${row.officialGtins === null ? 'Unavailable' : labels(row.officialGtins) || 'None'} | ${labels(row.reviewedGtins) || 'None'} | ${row.hasOfficialLot ? 'Listed' : 'None'} | ${labels(row.reviewedLotCodes) || 'None'} |`
          )
        ]
      : [
          'No reviewed WDGPH package or lot associations currently apply to passive biologics.'
        ])
  ];
}

function catalogueCoverage(c) {
  const n = (value) =>
    value == null ? 'Unknown' : value.toLocaleString('en-CA');
  const lines = [
    '## Catalogue coverage',
    '',
    `Each of the ${n(c.active)} active NVC products counts once in each row. A GTIN is the barcode number on a package.`,
    '',
    '| Catalogue link | Products with one or more | Products with none |',
    '|---|---:|---:|',
    `| Package barcode (GTIN) | ${n(c.withGtin)} | ${n(c.withoutGtin)} |`,
    `| Lot number | ${n(c.withLot)} | ${n(c.withoutLot)} |`,
    '',
    `**In-date lots:** ${n(c.withInDateLot)} of the ${n(c.withLot)} products with a lot have at least one in-date lot record.`
  ];
  if (c.withGtin == null)
    lines.push(
      '',
      'Official package coverage requires readable GTINs and DIN links for the entire GS1 table.'
    );
  if (c.both != null)
    lines.push(
      '',
      '| Both barcode and lot | Barcode only | Lot only | Neither |',
      '|---:|---:|---:|---:|',
      `| ${n(c.both)} | ${n(c.gtinOnly)} | ${n(c.lotOnly)} | ${n(c.neither)} |`,
      '',
      '“Both” means the product has both kinds of records. The actual package used for a lot would need to be confirmed by a scan.'
    );
  if (c.sharedOnly != null)
    lines.push(
      '',
      `**Shared barcodes:** For ${count(c.sharedOnly, 'product')}, every linked barcode points to more than one possible presentation, even after checking the package description.`
    );
  const { current, originalOnly, unknown } = c.expiry;
  lines.push(
    '',
    `**Expiry dates across all ${count(current + originalOnly + unknown, 'lot record')}:** ${n(current)} have a usable current expiry, ${n(originalOnly)} have only a usable original expiry and ${n(unknown)} have neither. An expired lot still counts as having a date.`
  );
  return lines;
}

export function formatCoverageIssue(report, gaps, { delta, runId } = {}) {
  const { catalogue, presentations: p } = report;
  const lines = [
    ...gapSummary(gaps, report.date, report.productCoverage),
    '',
    ...catalogueCoverage(report.productCoverage),
    '',
    ...passiveBiologicsCoverage(report.productCoverage.passiveBiologics),
    '',
    delta
      ? '## Changes since NVC ' + markdownText(delta.previousVersion)
      : '## NVC release baseline',
    '',
    delta
      ? `NVC added **${count(delta.counts.added, 'lot record')}**, removed ${delta.counts.removed} and revised ${delta.counts.revised}, bringing the total to ${report.counts.lotConcepts.toLocaleString('en-CA')}. ${delta.expiryRevisions.length ? 'Expiry changed on ' + count(delta.expiryRevisions.length, 'existing record') : 'No existing lot expiry dates changed'}.`
      : `NVC ${markdownText(catalogue.releaseVersion)} is the baseline. A release comparison will be available after the next distinct release is observed.`
  ];
  if (p.coverage?.distinctGtins) {
    const { distinctGtins, gtinDinCounts, gtinCandidateCounts } = p.coverage;
    const introduced = delta?.structureChanges.some(
      (change) =>
        change.path === 'Bundle.entry[].resource[CodeSystem/nvc-gtin]' &&
        !change.before.length &&
        change.after.length
    );
    if (p.coverage.invalidGtins) {
      lines.push(
        '',
        `The audit found ${count(distinctGtins, 'distinct package record')}, including ${count(p.coverage.invalidGtins, 'invalid or missing GTIN')}. Across all records, ${gtinDinCounts.one} had exactly one DIN and ${gtinCandidateCounts.multiple} had multiple candidate concepts.`
      );
    } else {
      lines.push(
        '',
        `${introduced ? 'This release introduced' : 'The catalogue contains'} ${count(distinctGtins, 'distinct GS1 package identifier')}. ${gtinDinCounts.one === distinctGtins ? 'Each links' : count(gtinDinCounts.one, 'identifier') + (gtinDinCounts.one === 1 ? ' links' : ' link')} to exactly one DIN. ${count(gtinCandidateCounts.multiple, 'identifier')} ${gtinCandidateCounts.multiple === 1 ? 'links' : 'link'} to multiple tradename concepts.`
      );
    }
  } else if (p.coverage)
    lines.push(
      '',
      report.productCoverage.withGtin === null
        ? 'The official GS1 package table was unavailable or unreadable.'
        : 'The audit found no GS1 package identifiers in this release.'
    );
  lines.push(
    '',
    '## What the package labels tell us',
    '',
    ...packageFindings(p),
    '',
    '## Reviewed catalogue mappings',
    '',
    ...overlayTable(report.overlay),
    '',
    'The experimental audit makes no changes to production mappings.'
  );
  if (/^[1-9]\d*$/.test(runId))
    lines.push(
      '',
      `[Full audit and package-level evidence](https://github.com/WDGPH/VaxLink/actions/runs/${runId})`
    );
  lines.push(
    '',
    '<details><summary>Audit date and catalogue version</summary>',
    '',
    catalogueLine(report),
    '',
    '</details>'
  );
  return lines.join('\n');
}
