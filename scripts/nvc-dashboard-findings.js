import { markdownText } from './nvc-agent-audit.js';

const text = markdownText;
const values = (items) =>
  [...new Set(items.map(({ value }) => value).filter(Boolean))]
    .map(text)
    .join(', ');

export function qualityFindings(report) {
  const audit = report.presentations;
  const rows = audit?.rows || [];
  const byGtin = new Map(rows.map((row) => [row.gtin, row]));
  const exceptions = [];
  const ambiguous = [];
  let dosageForms = 0;

  for (const row of rows) {
    const { B, E } = row.strategies || {};
    if (row.valid && B?.agent && E?.reason === 'Package identifies a diluent') {
      exceptions.push([
        'Package component',
        row.gtin,
        'GS1: diluent',
        'VaxLink Agent: ' + text(B.agent)
      ]);
    }
    if (
      B?.status !== 'ambiguous' ||
      E?.status !== 'ambiguous' ||
      row.evidence?.some(({ attribute }) => attribute === 'variant')
    )
      continue;
    const variants = (audit.candidates || [])
      .filter(
        ({ code, din }) => row.codes?.includes(code) && row.dins?.includes(din)
      )
      .flatMap(({ evidence }) => evidence)
      .filter(({ attribute }) => attribute === 'variant');
    if (variants.length) {
      ambiguous.push([
        'Strain ambiguity',
        row.gtin,
        'GS1: strain absent from description',
        'NVC candidate: ' + values(variants) + ' · VaxLink: ambiguous'
      ]);
    }
  }

  for (const { gtin, attribute, comparison, gs1, nvc } of audit?.enrichment
    ?.conflicts || []) {
    if (comparison === 'qualified-code-to-designation') {
      dosageForms++;
      continue;
    }
    const amount =
      comparison === 'qualified-labelled-amount-to-ratio-numerator';
    const packageEvidence = amount
      ? 'GS1 label: ' +
        values(gs1.filter((item) => item.attribute === 'quantity')) +
        ' · Package size: ' +
        values(gs1.filter((item) => item.attribute === 'size'))
      : 'GS1: ' + values(gs1);
    exceptions.push([
      amount ? 'Labelled amount and strength' : text(attribute),
      gtin,
      packageEvidence,
      'NVC: ' + values(nvc)
    ]);
  }
  exceptions.push(...ambiguous);

  const lines = exceptions.length
    ? [
        '| Check | Product | GTIN | Package evidence | NVC or VaxLink result |',
        '|---|---|---|---|---|',
        ...exceptions.map(([check, gtin, evidence, result]) => {
          const product = byGtin.get(gtin)?.properties?.brand?.[0];
          return `| ${check} | ${product ? text(product) : '—'} | ${text(gtin)} | ${evidence} | ${result} |`;
        }),
        ''
      ]
    : [];
  if (dosageForms)
    lines.push(`- Possible dosage-form differences: ${dosageForms}`);
  const expiry = report.productCoverage?.expiry;
  if (expiry?.unknown || expiry?.originalOnly) {
    lines.push(
      `- Lot records without a usable expiry: ${expiry.unknown || 0}`,
      `- Lot records with only an original expiry: ${expiry.originalOnly || 0}`
    );
  }
  if (
    audit?.status !== 'complete' ||
    report.productCoverage?.withGtin === null
  ) {
    lines.push('- GS1 audit coverage: incomplete');
  }
  return lines.length ? lines : ['- Flagged discrepancies: 0'];
}
