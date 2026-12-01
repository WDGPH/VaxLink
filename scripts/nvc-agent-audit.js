import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createContext, runInContext } from 'node:vm';

const statusUrl =
  'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-concept-status';
const identifier = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
const dateOnly = /^\d{4}-\d{2}-\d{2}$/;
const timestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const validDate = (date) =>
  dateOnly.test(date) &&
  Number.isFinite(Date.parse(date)) &&
  new Date(date).toISOString().slice(0, 10) === date;
export const sha256 = (value) =>
  createHash('sha256').update(JSON.stringify(value)).digest('hex');

// These are classic extension scripts. Run them together without a browser.
const production = createContext({ console });
for (const file of [
  'panorama-agent-rules.js',
  'shared/panorama-agent-mapping.js',
  'shared/expiry-date.js',
  ...[
    'vaccine-fields',
    'product-indexes',
    'build-indexes',
    'resolve-product',
    'validate',
    'sync'
  ].map((name) => `worker/catalogue/${name}.js`)
]) {
  const url = new URL(`../apps/extension/${file}`, import.meta.url);
  runInContext(readFileSync(url, 'utf8'), production, { filename: file });
}
const {
  prepareNVCCatalogue,
  valueSetConcepts,
  assembleNvcProduct,
  resolveNvcProductAndLot,
  extractLotNumber,
  readLotEvidence,
  normalizeCodeKey,
  VaxLinkPanoramaAgentMapping,
  VaxLinkExpiryDate: { getExpiryStatus, parseDateToLocal }
} = production;
const corrections = runInContext(
  '({ gtin: NVC_GTIN_CORRECTIONS, lot: NVC_LOT_CORRECTIONS })',
  production
);

const coverage = (info) => VaxLinkPanoramaAgentMapping.decide(info);

function correctionSignature(info) {
  const { agent, reason } = coverage(info);
  return JSON.stringify([
    info.nvc_concept_code,
    info.nvc_candidate_codes,
    info.nvc_generic_code,
    info.din,
    info.tradename,
    info.generic_name,
    info.route,
    info.strength,
    info.dose_value,
    info.dose_unit,
    info.nvc_lot_status,
    info.lot_expiry,
    agent,
    reason
  ]);
}

function reviewCorrections(indexes) {
  return Object.entries(corrections).flatMap(([type, entries]) =>
    Object.entries(entries)
      .sort(([a], [b]) => a.localeCompare(b, 'en'))
      .map(([key, [, target]]) => {
        const isLot = type === 'lot';
        const index = isLot ? indexes.lotsByNumber : indexes.gtinsByCode;
        const row = { type, key, target };
        if (!index[key]?.length)
          return { ...row, outcome: 'Absent from snapshot' };

        // Isolate the corrected input. A separate batch or GTIN can mask
        // the correction under review.
        const args = isLot ? [key, null, indexes] : [null, key, indexes];
        const baseline = resolveNvcProductAndLot(...args);
        const without = resolveNvcProductAndLot(...args, { [type]: key });
        const assessed = (info) =>
          info.nvc_product_status === 'resolved' &&
          (!isLot || info.nvc_lot_status === 'matched');
        if (
          baseline.nvc_product_source !== type + '_correction' ||
          !assessed(baseline) ||
          !assessed(without)
        ) {
          return {
            ...row,
            outcome: 'Not assessable',
            detail: `Product ${baseline.nvc_product_status} → ${without.nvc_product_status}. Batch ${baseline.nvc_lot_status} → ${without.nvc_lot_status}.`
          };
        }

        const unchanged =
          correctionSignature(baseline) === correctionSignature(without);
        const label = (info) =>
          `${info.nvc_concept_code || info.nvc_candidate_codes?.join(', ')} (${coverage(info).agent || 'Agent review'})`;
        return {
          ...row,
          outcome: unchanged
            ? 'Unnecessary on this snapshot'
            : 'Still changes the result',
          detail: `${label(baseline)} → ${label(without)}`
        };
      })
  );
}

export function auditBundle(bundle, { ref, commit, date }) {
  const today = validDate(date) && parseDateToLocal(date);
  if (!today) {
    throw new Error('Expected an audit date in YYYY-MM-DD format');
  }
  const indexes = prepareNVCCatalogue(bundle);
  const resources = bundle.entry.map(({ resource }) => resource);
  const tradenames = resources.filter(
    (r) => r.resourceType === 'ValueSet' && r.id === 'Tradename'
  );
  const lotResources = resources.filter(
    (r) => r.resourceType === 'CodeSystem' && r.id === 'nvc-vaccine-lot-id'
  );
  if (tradenames.length !== 1 || lotResources.length !== 1) {
    throw new Error(
      'Expected one authoritative Tradename ValueSet and one lot CodeSystem'
    );
  }
  const { releaseVersion, releaseDate } = indexes.catalogueInfo;
  const updated = bundle.meta?.lastUpdated;
  if (
    !/^\d+(?:\.\d+)+$/.test(releaseVersion) ||
    !validDate(releaseDate) ||
    !timestamp.test(updated) ||
    !validDate(updated.slice(0, 10)) ||
    !Number.isFinite(Date.parse(updated))
  ) {
    throw new Error('Missing or unreadable NVC publication metadata');
  }

  const limitations = new Set();
  const uncertainty = new Set();
  const statuses = new Map();
  for (const concept of valueSetConcepts(tradenames[0])) {
    const code = normalizeCodeKey(concept.code);
    const extensions = (concept.extension || []).filter(
      ({ url }) => url === statusUrl
    );
    const status = extensions.length === 1 && extensions[0].valueString;
    if (
      !identifier.test(code) ||
      !['active', 'inactive'].includes(status) ||
      (statuses.has(code) && statuses.get(code) !== status)
    ) {
      limitations.add(
        `Unreadable or conflicting Tradename status for ${code || '(missing code)'}.`
      );
      statuses.set(code, 'unknown');
    } else {
      statuses.set(code, status);
    }
  }
  const activeProducts = [...statuses.values()].filter(
    (status) => status === 'active'
  ).length;
  if (!activeProducts)
    limitations.add('No readable active Tradename concepts.');

  const gaps = new Map();
  function gap(code, info) {
    if (!gaps.has(code)) {
      gaps.set(code, {
        code,
        label: info.tradename || info.generic_name || code,
        status: statuses.get(code) || 'unknown',
        presentations: [],
        direct: false,
        lots: 0,
        inDate: 0,
        expiryUnknown: 0,
        examples: {}
      });
    }
    const finding = gaps.get(code);
    const presentation = [info.din || null, info.nvc_generic_code || null];
    if (
      !finding.presentations.some(
        ([din, generic]) =>
          din === presentation[0] && generic === presentation[1]
      )
    )
      finding.presentations.push(presentation);
    return finding;
  }
  for (const [code, candidates] of Object.entries(
    indexes.productsByCode
  ).sort()) {
    if (!statuses.has(code))
      limitations.add(`Missing authoritative Tradename status for ${code}.`);
    // Different DINs can carry different presentations within one concept.
    for (const din of [...new Set(candidates.map((item) => item.din))].sort()) {
      const info = assembleNvcProduct(
        candidates.filter((item) => item.din === din),
        din
      );
      if (info.nvc_product_status === 'ambiguous') {
        uncertainty.add(`Ambiguous Tradename presentation for ${code}.`);
      } else if (info.nvc_product_status !== 'resolved') {
        limitations.add(`Unreadable Tradename identity for ${code}.`);
      } else {
        const { reason } = coverage({ ...info, din });
        if (reason === 'formulation')
          uncertainty.add(
            `No exact Agent can be determined for the formulation of ${code}.`
          );
        if (reason === 'missing') gap(code, { ...info, din }).direct = true;
      }
    }
  }
  const rawLots = lotResources[0].concept;
  const indexedLots = Object.keys(indexes.lotsByNumber).sort();
  if (
    !indexedLots.length ||
    rawLots.some((concept) => {
      const lot = extractLotNumber(concept);
      return (
        typeof lot !== 'string' ||
        !Object.hasOwn(indexes.lotByCode, normalizeCodeKey(concept.code)) ||
        !Object.hasOwn(indexes.lotsByNumber, normalizeCodeKey(lot))
      );
    })
  ) {
    limitations.add('Missing or unreadable lot numbers in the lot CodeSystem.');
  }
  for (const lot of indexedLots) {
    const info = resolveNvcProductAndLot(lot, null, indexes);
    const unreadable = indexes.lotsByNumber[lot].some((concept) => {
      const evidence = readLotEvidence(concept, lot, indexes);
      return (
        evidence.unverifiedCodes.length ||
        (!evidence.candidates.length &&
          !(evidence.contradictory && evidence.codes.length))
      );
    });
    if (
      unreadable ||
      (info.nvc_product_status === 'unidentified' &&
        info.nvc_lot_status === 'matched')
    ) {
      limitations.add(
        `No classified Tradename identity for indexed lot ${lot}.`
      );
      continue;
    }
    if (
      info.nvc_lot_status !== 'matched' ||
      info.nvc_product_status !== 'resolved'
    ) {
      uncertainty.add(
        `Lot ${lot}: batch ${info.nvc_lot_status}, product ${info.nvc_product_status}.`
      );
      continue;
    }
    const code = info.nvc_concept_code;
    const { reason } = coverage(info);
    if (reason === 'formulation' || (!code && reason === 'missing')) {
      uncertainty.add(`Lot ${lot}: no exact Agent can be determined.`);
      continue;
    }
    if (reason !== 'missing') continue;
    const finding = gap(code, info);
    const { daysRemaining } = getExpiryStatus(info.lot_expiry, today);
    const kind =
      daysRemaining === null
        ? 'unknown'
        : daysRemaining < 0
          ? 'expired'
          : 'in date';
    finding.lots++;
    if (kind === 'in date') finding.inDate++;
    if (kind === 'unknown') finding.expiryUnknown++;
    finding.examples[kind] ??= info.lot_number;
  }
  const findings = [...gaps.values()].sort((a, b) =>
    a.code.localeCompare(b.code, 'en')
  );
  for (const finding of findings) finding.presentations.sort();
  return {
    complete: limitations.size === 0,
    ref,
    commit,
    date,
    catalogue: { releaseVersion, releaseDate, updated, hash: sha256(bundle) },
    counts: {
      activeProducts,
      products: statuses.size,
      lotConcepts: rawLots.length,
      indexedLots: indexedLots.length
    },
    findings,
    limitations: [...limitations].sort(),
    uncertainty: [...uncertainty].sort(),
    corrections: reviewCorrections(indexes)
  };
}

export function markdownText(value) {
  return String(value)
    .replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
    .slice(0, 240)
    .replace(/@/g, '＠')
    .replace(/#/g, '＃')
    .replace(/[!-/:-@[-`{-~]/g, (character) => `&#${character.charCodeAt(0)};`);
}

export function findingLine(finding) {
  const {
    code,
    label,
    direct,
    lots,
    inDate,
    expiryUnknown,
    examples,
    presentations
  } = finding;
  const evidence = [direct && 'Tradename', lots > 0 && 'lot resolution']
    .filter(Boolean)
    .join(' and ');
  const sample = Object.entries(examples).map(
    ([kind, lot]) =>
      `${markdownText(lot)} (${kind === 'unknown' ? 'expiry unknown' : kind})`
  );
  const dins = [...new Set(presentations.map(([din]) => din).filter(Boolean))];
  return `- **${markdownText(label)}** (${markdownText(code)})${dins.length ? ` · DIN ${dins.map(markdownText).join(', ')}` : ''} · ${evidence} · ${lots} affected indexed lots, ${inDate} in date, ${expiryUnknown} expiry unknown${sample.length ? ` · e.g. ${sample.join(', ')}` : ''}`;
}

export function catalogueLine({ ref, commit, date, catalogue }) {
  return `Checked ${markdownText(ref)} at \`${markdownText(commit)}\` on ${date} (UTC). NVC ${markdownText(catalogue.releaseVersion)}, dated ${catalogue.releaseDate}, bundle updated ${catalogue.updated}. SHA-256 of JSON.stringify(bundle) \`${catalogue.hash}\`.`;
}

export function formatReport(report) {
  const { counts, findings, limitations, uncertainty, corrections } = report;
  const lines = (items) => (items.length ? items : ['None.']);
  return [
    `# NVC Agent coverage — ${report.complete ? 'complete' : 'incomplete'}`,
    '',
    catalogueLine(report),
    '',
    `${counts.activeProducts} active Tradename concepts out of ${counts.products}. ${counts.lotConcepts} raw lot concepts, ${counts.indexedLots} distinct indexed lot numbers.`,
    '',
    'Coverage uses the extension’s Agent decision. Panorama picklists require separate verification.',
    '',
    ...['active', 'inactive', 'unknown'].flatMap((status) => [
      `## ${status[0].toUpperCase() + status.slice(1)} concept gaps`,
      '',
      ...lines(
        findings.filter((finding) => finding.status === status).map(findingLine)
      ),
      ''
    ]),
    '## Audit limitations',
    '',
    ...lines(limitations.map((item) => `- ${markdownText(item)}`)),
    '',
    '## Assessed uncertainty',
    '',
    ...lines(uncertainty.map((item) => `- ${markdownText(item)}`)),
    '',
    '## Correction review for this snapshot',
    '',
    ...corrections.map(
      ({ type, key, target, outcome, detail }) =>
        `- ${type === 'gtin' ? 'GTIN' : 'Lot'} ${markdownText(key)} → ${markdownText(target)} · ${outcome}${detail ? ` · ${markdownText(detail)}` : ''}`
    ),
    '',
    'Review older supported catalogue caches before removing a correction.',
    ''
  ].join('\n');
}

export function auditFile(
  file,
  date = new Date().toISOString().slice(0, 10),
  ref,
  commit
) {
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  return auditBundle(JSON.parse(readFileSync(file, 'utf8')), {
    ref: ref || git('rev-parse', '--abbrev-ref', 'HEAD'),
    commit: commit || git('rev-parse', 'HEAD'),
    date
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const args = process.argv.slice(2);
  const report = auditFile(...args.filter((arg) => arg !== '--json'));
  console.log(
    args.includes('--json')
      ? JSON.stringify(report, null, 2)
      : formatReport(report)
  );
  if (!report.complete) process.exitCode = 1;
}
