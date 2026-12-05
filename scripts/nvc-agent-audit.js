import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { createContext, runInContext } from 'node:vm';
import {
  formatOverlayReview,
  reviewCatalogueOverlay
} from './nvc-overlay-audit.js';

import { collectPresentationCatalogue } from './nvc-presentation-catalogue.js';
import { compareStrategies } from './nvc-presentation-strategies.js';
import {
  summarizePresentations,
  formatPresentations
} from './nvc-presentation-report.js';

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
const readJson = (file) =>
  JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));

function readPackagedOverlay() {
  try {
    return readJson(
      new URL(
        '../apps/extension/worker/catalogue/catalogue-overlay.json',
        import.meta.url
      )
    );
  } catch {
    return null;
  }
}

// These are classic extension scripts. Run them together without a browser.
const production = createContext({ console });
for (const file of [
  'panorama-agent-rules.js',
  'shared/panorama-agent-mapping.js',
  'shared/expiry-date.js',
  'shared/gs1-parser.js',
  'chart/field-entry.js',
  'chart/vaccine-selection.js',
  ...[
    'vaccine-fields',
    'product-indexes',
    'build-indexes',
    'resolve-product',
    'overlay',
    'reconcile-overlay',
    'validate',
    'sync'
  ].map((name) => `worker/catalogue/${name}.js`)
]) {
  const url = new URL(`../apps/extension/${file}`, import.meta.url);
  runInContext(readFileSync(url, 'utf8'), production, { filename: file });
}
const {
  prepareNVCCatalogue,
  reconcileCatalogueOverlay,
  valueSetConcepts,
  assembleNvcProduct,
  resolveNvcProductAndLot,
  extractLotNumber,
  readLotEvidence,
  normalizeCodeKey,
  getExactPanoramaAgentOption,
  matchesPanoramaAgentCode,
  VaxLinkPanoramaAgentMapping,
  VaxLinkExpiryDate: { getExpiryStatus, parseDateToLocal }
} = production;

const coverage = (info) => VaxLinkPanoramaAgentMapping.decide(info);

function readPanoramaOptions(input) {
  if (!Array.isArray(input) || input.length === 0) {
    throw new Error(
      'Expected a non-empty JSON array of Panorama Agent options'
    );
  }
  return input.map((option, index) => {
    const isText = (value) =>
      typeof value === 'string' &&
      value.trim() &&
      value.length <= 240 &&
      !/[\p{Cc}\p{Cf}]/u.test(value);
    if (
      !option ||
      Object.keys(option).some(
        (key) => !['id', 'label', 'disabled'].includes(key)
      ) ||
      (option.disabled !== undefined && typeof option.disabled !== 'boolean') ||
      !isText(option.id) ||
      !isText(option.label)
    ) {
      throw new Error(
        `Expected string id and label for Panorama Agent option ${index + 1}`
      );
    }
    return {
      value: option.id,
      text: option.label,
      disabled: option.disabled === true
    };
  });
}

function comparePanoramaAgents(options, agentTargets) {
  const field = { tagName: 'SELECT', options };
  const used = new Set();
  const targets = [...agentTargets.values()].sort().map((agent) => {
    const matches = options.filter(
      (option) =>
        !option.disabled && matchesPanoramaAgentCode(agent, option.text)
    );
    for (const option of matches) used.add(option);
    const unique = getExactPanoramaAgentOption(field, agent);
    return {
      agent,
      status: unique
        ? 'available'
        : matches.length
          ? 'ambiguous'
          : 'unavailable'
    };
  });
  return {
    optionCount: options.length,
    targets,
    unusedOptions: options
      .filter((option) => !option.disabled && !used.has(option))
      .map(({ value, text }) => ({ id: value, label: text }))
  };
}

export function auditPresentations(
  bundle,
  indexes,
  date = new Date().toISOString().slice(0, 10),
  overlay
) {
  try {
    const catalogue = collectPresentationCatalogue(bundle, production);
    let unavailable;
    if (!indexes) {
      try {
        indexes = prepareNVCCatalogue(bundle);
      } catch (error) {
        unavailable = error.message;
      }
    }
    const effectiveIndexes = indexes && {
      ...indexes,
      overlay:
        overlay ?? reconcileCatalogueOverlay(readPackagedOverlay(), indexes)
    };
    compareStrategies(catalogue, indexes, effectiveIndexes, production);
    return summarizePresentations(
      catalogue,
      indexes,
      effectiveIndexes,
      production,
      date,
      unavailable
    );
  } catch (error) {
    // A new GS1 shape can prevent this experiment while the production Agent
    // audit still has all the evidence it needs for its existing issue.
    return {
      status: 'incomplete',
      algorithmVersion: '1.0',
      limitations: [error.message],
      rows: [],
      candidates: []
    };
  }
}

function summarizeProductCoverage(
  statuses,
  presentations,
  indexes,
  rawLots,
  today,
  overlay
) {
  const active = [...statuses]
    .filter(([, status]) => status === 'active')
    .map(([code]) => code)
    .sort();
  const activeCodes = new Set(active);
  const [major, minor] = indexes.catalogueInfo.releaseVersion
    .split('.')
    .map(Number);
  // Official versions before 1.140 contained no GS1 CodeSystem. Its absence
  // there establishes zero links, whereas failed analysis gives no count.
  const preGs1 =
    (major < 1 || (major === 1 && minor < 140)) &&
    presentations.experimentIntegrity?.issues.includes(
      'GTIN CodeSystem is absent'
    );
  // A row with unreadable identity may carry the only link for a product.
  // Counts of missing links require readable identifiers and DINs for every row.
  const gtinAvailable =
    preGs1 ||
    (presentations.rows.length > 0 &&
      !presentations.experimentIntegrity.issues.includes(
        'Expected one populated GTIN CodeSystem'
      ) &&
      presentations.rows.every(
        ({ valid, dins, issues }) =>
          valid &&
          dins.length === 1 &&
          !issues.includes('invalid-din') &&
          !issues.includes('missing-din')
      ));
  const sharedOnlyAvailable =
    preGs1 || (gtinAvailable && presentations.status === 'complete');
  const gtins = new Map(active.map((code) => [code, []]));
  for (const row of presentations.rows) {
    if (!row.valid) continue;
    for (const code of row.codes) gtins.get(normalizeCodeKey(code))?.push(row);
  }
  const gtinCodes = new Set(active.filter((code) => gtins.get(code).length));
  // A shared-only concept has GTIN links, and every link has a single
  // DIN shared by multiple concepts that Strategy E still reports as ambiguous.
  const sharedOnly = [...gtinCodes].filter((code) =>
    gtins
      .get(code)
      .every(
        ({ dins, codes, strategies }) =>
          dins.length === 1 &&
          codes.length > 1 &&
          strategies.E.status === 'ambiguous'
      )
  ).length;

  const lotCodes = new Set();
  const inDateCodes = new Set();
  const expiry = { current: 0, originalOnly: 0, unknown: 0 };
  for (const concept of rawLots) {
    const props = concept.property || [];
    const current = props.filter(({ code }) => code === 'expiryDate');
    // An unreadable current field cannot be replaced with a historical date.
    const dates = current.length
      ? current
      : props.filter(({ code }) => code === 'originalExpiryDate');
    const values = [
      ...new Set(dates.map(({ valueDateTime }) => valueDateTime))
    ];
    const { daysRemaining } = getExpiryStatus(
      values.length === 1 ? values[0] : null,
      today
    );
    expiry[
      daysRemaining === null
        ? 'unknown'
        : current.length
          ? 'current'
          : 'originalOnly'
    ]++;
    const lot = normalizeCodeKey(extractLotNumber(concept));
    if (!lot) continue;
    const item = readLotEvidence(concept, indexes);
    if (item.contradictory || item.unverifiedCodes.length) continue;
    // Preserve only explicit raw links whose DIN is compatible. A usable
    // expiry on a linked record describes catalogue coverage, not a scan.
    const compatible = new Set(item.candidates.map(({ code }) => code));
    for (const code of item.codes) {
      if (!activeCodes.has(code) || !compatible.has(code)) continue;
      lotCodes.add(code);
      if (daysRemaining !== null && daysRemaining >= 0) inDateCodes.add(code);
    }
  }
  const passiveBiologics = active.flatMap((code) => {
    const candidates = indexes.productsByCode[code] || [];
    if (
      !candidates.length ||
      !candidates.every(
        (candidate) => candidate.passiveImmunizingAgent === true
      )
    )
      return [];
    const reviewedGtins = [...overlay.gtins]
      .filter(
        ([, mapping]) =>
          mapping.source === 'gtin_supplement' &&
          !mapping.contradictory &&
          mapping.candidates.some((candidate) => candidate.code === code)
      )
      .map(([gtin]) => gtin)
      .sort();
    return [
      {
        code,
        name:
          [
            ...new Set(
              candidates.map(({ presentation }) => presentation).filter(Boolean)
            )
          ]
            .sort()
            .join(' / ') || code,
        dins: [
          ...new Set(candidates.map(({ din }) => din).filter(Boolean))
        ].sort(),
        officialGtins: gtinAvailable
          ? gtins
              .get(code)
              .map(({ gtin }) => gtin)
              .sort()
          : null,
        reviewedGtins,
        reviewedLotCodes: [...overlay.lots]
          .filter(
            ([, mapping]) =>
              mapping.corrected &&
              mapping.candidates.some((candidate) => candidate.code === code)
          )
          .map(([concept]) => concept.code)
          .sort(),
        hasOfficialLot: lotCodes.has(code),
        hasInDateOfficialLot: inDateCodes.has(code)
      }
    ];
  });
  const both = active.filter(
    (code) => gtinCodes.has(code) && lotCodes.has(code)
  ).length;
  return {
    active: active.length,
    withGtin: gtinAvailable ? gtinCodes.size : null,
    withoutGtin: gtinAvailable ? active.length - gtinCodes.size : null,
    sharedOnly: sharedOnlyAvailable ? sharedOnly : null,
    withLot: lotCodes.size,
    withoutLot: active.length - lotCodes.size,
    withInDateLot: inDateCodes.size,
    both: gtinAvailable ? both : null,
    gtinOnly: gtinAvailable ? gtinCodes.size - both : null,
    lotOnly: gtinAvailable ? lotCodes.size - both : null,
    neither: gtinAvailable
      ? active.length - (gtinCodes.size + lotCodes.size - both)
      : null,
    expiry,
    passiveBiologics,
    gtinsByConcept: gtinAvailable
      ? Object.fromEntries(active.map((code) => [code, gtins.get(code).length]))
      : null
  };
}

export function auditBundle(
  bundle,
  {
    ref,
    commit,
    date,
    panoramaAgents,
    catalogueOverlay = readPackagedOverlay(),
    experimentalPresentations
  }
) {
  const panoramaOptions =
    panoramaAgents === undefined
      ? undefined
      : readPanoramaOptions(panoramaAgents);
  const agentTargets = new Map();
  function recordAgentTarget(agent) {
    if (!panoramaOptions || !agent) return;
    const key = VaxLinkPanoramaAgentMapping.normalizePanoramaAgentCode(agent);
    if (!agentTargets.has(key)) agentTargets.set(key, agent);
  }
  const today = validDate(date) && parseDateToLocal(date);
  if (!today) {
    throw new Error('Expected an audit date in YYYY-MM-DD format');
  }
  const indexes = prepareNVCCatalogue(bundle);
  const overlay = reconcileCatalogueOverlay(catalogueOverlay, indexes);
  const effectiveIndexes = { ...indexes, overlay };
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
        const { agent, reason } = coverage({ ...info, din });
        recordAgentTarget(agent);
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
    const info = resolveNvcProductAndLot(lot, null, effectiveIndexes);
    const unreadable = indexes.lotsByNumber[lot].some((concept) => {
      const evidence = readLotEvidence(concept, indexes);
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
    const { agent, reason } = coverage(info);
    recordAgentTarget(agent);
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
  const hash = sha256(bundle);
  const catalogue = { releaseVersion, releaseDate, updated, hash };
  const presentations = auditPresentations(bundle, indexes, date, overlay);
  return {
    complete: limitations.size === 0,
    ref,
    commit,
    date,
    catalogue,
    counts: {
      activeProducts,
      products: statuses.size,
      lotConcepts: rawLots.length,
      indexedLots: indexedLots.length
    },
    findings,
    limitations: [...limitations].sort(),
    uncertainty: [...uncertainty].sort(),
    presentations,
    productCoverage: summarizeProductCoverage(
      statuses,
      presentations,
      indexes,
      rawLots,
      today,
      overlay
    ),
    overlay: reviewCatalogueOverlay(
      indexes,
      overlay,
      experimentalPresentations ?? { catalogue, commit, presentations },
      hash,
      {
        assembleNvcProduct,
        coverage,
        normalizeCodeKey,
        resolveNvcProductAndLot
      }
    ),
    ...(panoramaOptions && {
      panorama: comparePanoramaAgents(panoramaOptions, agentTargets)
    })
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
  const { counts, findings, limitations, uncertainty, overlay, panorama } =
    report;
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
    ...(panorama
      ? [
          '## Observed Panorama Agent choices',
          '',
          `Compared ${panorama.targets.length} NVC Agent targets with ${panorama.optionCount} options in the supplied menu. Availability applies to this menu.`,
          '',
          ...lines(
            panorama.targets.map(
              ({ agent, status }) => `- ${markdownText(agent)} · ${status}`
            )
          ),
          '',
          '### Enabled choices with no matching NVC target',
          '',
          ...lines(
            panorama.unusedOptions.map(
              ({ id, label }) =>
                `- ${markdownText(label)} (${markdownText(id)})`
            )
          ),
          ''
        ]
      : []),
    '## Audit limitations',
    '',
    ...lines(limitations.map((item) => `- ${markdownText(item)}`)),
    '',
    '## Assessed uncertainty',
    '',
    ...lines(uncertainty.map((item) => `- ${markdownText(item)}`)),
    '',
    formatPresentations(report, markdownText),
    '',
    formatOverlayReview(overlay, markdownText),
    ''
  ].join('\n');
}

export function auditFile(
  file,
  date = new Date().toISOString().slice(0, 10),
  ref,
  commit,
  panoramaAgents,
  experimentalPresentations
) {
  const git = (...args) =>
    execFileSync('git', args, { encoding: 'utf8' }).trim();
  return auditBundle(JSON.parse(readFileSync(file, 'utf8')), {
    ref: ref || git('rev-parse', '--abbrev-ref', 'HEAD'),
    commit: commit || git('rev-parse', 'HEAD'),
    date,
    panoramaAgents,
    experimentalPresentations
  });
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  const {
    positionals: [file, date, ref, commit],
    values
  } = parseArgs({
    options: {
      json: { type: 'boolean' },
      'panorama-agents': { type: 'string' },
      'experimental-presentations': { type: 'string' },
      'presentations-only': { type: 'boolean' }
    },
    allowPositionals: true
  });
  const panoramaAgents =
    values['panorama-agents'] === undefined
      ? undefined
      : readJson(values['panorama-agents']);
  const experimentalPresentations =
    values['experimental-presentations'] === undefined
      ? undefined
      : readJson(values['experimental-presentations']);
  if (values['presentations-only']) {
    const bundle = JSON.parse(readFileSync(file, 'utf8'));
    const published = bundle.entry?.find(
      (entry) => entry.resource?.id === 'nvc-vaccine-lot-id'
    )?.resource;
    const audited = date || new Date().toISOString().slice(0, 10);
    if (!validDate(audited)) throw new Error('Expected YYYY-MM-DD');
    const presentations = auditPresentations(bundle, undefined, audited);
    console.log(
      JSON.stringify(
        {
          date: audited,
          commit:
            commit ||
            execFileSync('git', ['rev-parse', 'HEAD'], {
              encoding: 'utf8'
            }).trim(),
          catalogue: {
            releaseVersion: published?.version,
            releaseDate: published?.date,
            hash: sha256(bundle)
          },
          presentations
        },
        null,
        2
      )
    );
    if (presentations.status !== 'complete') process.exitCode = 1;
  } else {
    const report = auditFile(
      file,
      date,
      ref,
      commit,
      panoramaAgents,
      experimentalPresentations
    );
    console.log(
      values.json ? JSON.stringify(report, null, 2) : formatReport(report)
    );
    if (!report.complete) process.exitCode = 1;
  }
}
