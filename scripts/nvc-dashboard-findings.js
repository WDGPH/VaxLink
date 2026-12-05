import { markdownText } from './nvc-agent-audit.js';

export function qualityFindings(report) {
  const audit = report.presentations;
  const findings = audit?.findings || [];
  const lines = findings.length
    ? [
        '| Check | Product | GTIN | Package evidence | NVC or VaxLink result |',
        '|---|---|---|---|---|',
        ...findings.map(
          ({ check, product, gtin, evidence, result }) =>
            '| ' +
            [check, product || '?', gtin, evidence, result]
              .map(markdownText)
              .join(' | ') +
            ' |'
        ),
        ''
      ]
    : [];
  if (audit?.dosageFormDifferences)
    lines.push(
      `- Possible dosage-form differences: ${audit.dosageFormDifferences}`
    );
  const expiry = report.productCoverage?.expiry;
  if (expiry?.unknown || expiry?.originalOnly) {
    lines.push(
      `- Lot records without a usable expiry: ${expiry.unknown || 0}`,
      `- Lot records with only an original expiry: ${expiry.originalOnly || 0}`
    );
  }
  if (audit?.status !== 'complete') {
    lines.push(
      `- GS1 audit coverage: ${audit?.status === 'unavailable' ? 'unavailable' : 'incomplete'}`
    );
  }
  return lines.length ? lines : ['- Flagged discrepancies: 0'];
}
