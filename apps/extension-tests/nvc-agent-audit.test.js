import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditBundle,
  formatReport,
  sha256
} from '../../scripts/nvc-agent-audit.js';
import {
  prepareReleaseComparison,
  publishCoverage
} from '../../scripts/publish-nvc-agent-audit.js';
import { makeTestNvcBundle } from './helpers/clinic-sim.js';

const extensionUrl = 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/';
const run = { ref: 'alpha', commit: 'alpha-head', date: '2026-12-01' };
const status = (valueString) => ({
  url: extensionUrl + 'nvc-concept-status',
  valueString
});
const coded = (name, code) => ({
  url: extensionUrl + name,
  valueCodeableConcept: { coding: [{ code }] }
});
const generic = (code) => coded('nvc-linked-generic-concept', code);
const first = (bundle) => bundle.entry[0].resource.compose.include[0].concept;
const lots = (bundle) => bundle.entry[1].resource.concept;
const linked = (lot, code) => {
  const extension = structuredClone(lot.extension[0]);
  extension.valueCodeableConcept.coding[0].code = code;
  return extension;
};

function fixture(display = 'Fixture vaccine') {
  const bundle = makeTestNvcBundle();
  bundle.meta = { lastUpdated: '2026-11-27T14:09:53Z' };
  Object.assign(bundle.entry[1].resource, {
    version: '1.140',
    date: '2026-11-27'
  });
  Object.assign(first(bundle)[0], { display, extension: [status('active')] });
  lots(bundle)[0].property.push({
    code: 'expiryDate',
    valueDateTime: '2026-12-01'
  });
  return bundle;
}

test('publisher establishes a baseline from an old checkpoint and preserves the previous release on reruns', () => {
  const bundle = fixture();
  const first = prepareReleaseComparison(bundle, { releaseVersion: '1.139' });
  assert.match(first.summary, /1\.140 is the baseline/);
  assert.equal(prepareReleaseComparison(bundle, first).summary, first.summary);
  bundle.entry[1].resource.version = '1.142';
  lots(bundle).push({ ...lots(bundle)[0], code: 'added-lot' });
  const next = prepareReleaseComparison(bundle, first);
  assert.equal(next.previousRelease.releaseVersion, '1.140');
  assert.match(next.summary, /1 added/);
  assert.equal(prepareReleaseComparison(bundle, next).summary, next.summary);
});

test('audit distinguishes informational gaps and counts distinct indexed lots', () => {
  const bundle = fixture();
  const names = first(bundle);
  names[0].code = 'TRADE-1';
  names.push(
    {
      code: 'no-lot',
      display: 'Product with no lot',
      extension: [status('active')]
    },
    {
      code: 'old',
      display: 'Inactive product',
      extension: [status('inactive')]
    }
  );
  const [lot] = lots(bundle);
  const duplicate = structuredClone(lot);
  duplicate.code = 'lot-concept-duplicate';
  duplicate.extension = [linked(lot, 'old')];
  lots(bundle).unshift(duplicate);
  const historicalLot = structuredClone(duplicate);
  historicalLot.code = 'historical';
  historicalLot.property[0].valueString = 'HISTORICAL/1';
  historicalLot.property[1].valueDateTime = '2099-12-31 garbage';
  lots(bundle).push(historicalLot);

  const report = auditBundle(bundle, run);
  assert.equal(report.complete, true);
  assert.deepEqual(report.counts, {
    activeProducts: 2,
    products: 3,
    lotConcepts: 3,
    indexedLots: 2
  });
  assert.deepEqual(
    report.findings.map(({ code, status, lots, inDate }) => [
      code,
      status,
      lots,
      inDate
    ]),
    [
      ['no-lot', 'active', 0, 0],
      ['old', 'inactive', 1, 0],
      ['trade-1', 'active', 0, 0]
    ]
  );
  assert.deepEqual(report.uncertainty, [
    'Lot testlot: batch ambiguous, product ambiguous.'
  ]);
});

test('audit detects complete zero and fails closed on unknown required data', () => {
  // Authoritative generic mapping works without a lot or matching lexical rule.
  const bundle = fixture();
  first(bundle)[0].extension.push(generic('8771000087109'));
  assert.equal(auditBundle(bundle, run).complete, true);
  assert.deepEqual(auditBundle(bundle, run).findings, []);
  first(bundle)[0].extension.splice(1, 1, generic('7691000087100'));
  const uncertain = auditBundle(bundle, run);
  assert.equal(uncertain.complete, true);
  assert.ok(uncertain.uncertainty.some((item) => item.includes('formulation')));
  assert.deepEqual(uncertain.findings, []);
  first(bundle)[0].extension[0].valueString = 'novel-status';
  assert.equal(auditBundle(bundle, run).complete, false);

  first(bundle)[0].extension = [status('active')];
  const unlinked = structuredClone(lots(bundle)[0]);
  unlinked.code = unlinked.property[0].valueString = 'UNLINKED';
  unlinked.extension = [linked(unlinked, 'not-indexed')];
  lots(bundle).push(unlinked);
  assert.match(auditBundle(bundle, run).limitations[0], /unlinked/);
  bundle.entry.pop();
  assert.throws(() => auditBundle(bundle, run), /Invalid NVC catalogue/);
});

test('offline Panorama comparison distinguishes Agent availability from mapping gaps', () => {
  const bundle = fixture('GARDASIL 9');
  first(bundle).push(
    ...[
      ['hb', '8771000087109'],
      ['hb-child', '9831000087108'],
      ['ha', '19371000087102']
    ].map(([code, concept]) => ({
      code,
      display: code,
      extension: [status('active'), generic(concept)]
    }))
  );
  const [lot] = lots(bundle);
  const withLot = structuredClone(lot);
  withLot.code = withLot.property[0].valueString = 'ANOTHERLOT';
  withLot.extension = [linked(lot, 'hb')];
  lots(bundle).push(withLot);

  const panoramaAgents = [
    { id: '1', label: '[HB] Hepatitis B' },
    { id: '2', label: 'HA' },
    { id: '2', label: 'Td', disabled: true },
    { id: '4', label: 'MMR' },
    { id: '5', label: 'HB-pediatric', disabled: true },
    { id: '3', label: 'HPV-9' }
  ];
  const { panorama, ...report } = auditBundle(bundle, {
    ...run,
    panoramaAgents
  });
  assert.deepEqual(report, auditBundle(bundle, run));
  assert.deepEqual(panorama, {
    optionCount: 6,
    targets: [
      { agent: 'HA', status: 'ambiguous' },
      { agent: 'HB', status: 'available' },
      { agent: 'HB-pediatric', status: 'unavailable' },
      { agent: 'HPV-9', status: 'available' }
    ],
    unusedOptions: [{ id: '4', label: 'MMR' }]
  });
  assert.deepEqual(
    report.findings.map(({ label }) => label),
    ['GARDASIL 9']
  );
  assert.match(
    formatReport({ ...report, panorama }),
    /Observed Panorama Agent choices/
  );
  assert.doesNotMatch(formatReport(report), /Observed Panorama Agent choices/);
  for (const invalid of [
    null,
    [],
    [{ id: 7, label: 'HB' }],
    [{ id: '1', label: ' ' }]
  ]) {
    assert.throws(
      () => auditBundle(bundle, { ...run, panoramaAgents: invalid }),
      /Panorama Agent option/
    );
  }
});

test('overlay review distinguishes necessary, redundant and missing lot corrections', () => {
  const bundle = fixture('RECOMBIVAX HB Pediatric 5 mcg/0.5 mL');
  first(bundle)[0].code = '6931000087109';
  first(bundle)[0].extension.push(
    generic('9831000087108'),
    coded('nvc-din', '02243676')
  );
  first(bundle).push({
    code: '6951000087100',
    display: 'RECOMBIVAX HB 10 mcg/mL',
    extension: [
      status('active'),
      generic('8771000087109'),
      coded('nvc-din', '02243676')
    ]
  });
  const [lot] = lots(bundle);
  lot.code = 'Y016312_[3672]';
  lot.property[0].valueString = 'Y016312';
  lot.property.push({
    code: 'drugIdentificationNumber',
    valueCoding: { code: '02243676' }
  });
  lot.extension = [linked(lot, '6931000087109'), linked(lot, '6951000087100')];
  const upstream = structuredClone(lot);
  upstream.code = 'Y020519_[3725]';
  upstream.property[0].valueString = 'Y020519';
  upstream.extension = [linked(lot, '6951000087100')];
  lots(bundle).push(upstream);
  bundle.entry.push({
    resource: {
      resourceType: 'CodeSystem',
      id: 'nvc-gtin',
      concept: [
        {
          code: '00067055045233',
          property: [
            {
              code: 'drugIdentificationNumber',
              valueCoding: { code: '02243676' }
            },
            ...Object.entries({
              brand: 'RECOMBIVAX HB',
              brandFrench: 'RECOMBIVAX HB',
              packageLevel: 'EA',
              shortDescriptionEnglish: 'RECOMBIVAX HB 0.5mL pediatric',
              shortDescriptionFrench: 'RECOMBIVAX HB 0.5mL enfant',
              rxDosageForm: 'SOLN',
              size: '1',
              sizeUOM: 'EA',
              totalUnits: '1'
            }).map(([code, valueString]) => ({ code, valueString }))
          ]
        }
      ]
    }
  });
  const report = auditBundle(bundle, run);
  const entry = (identifier) =>
    report.overlay.records.find((item) => item.identifier === identifier);
  const corrected = entry('Y016312_[3672]');
  assert.equal(corrected.upstreamState, 'still_ambiguous');
  assert.equal(corrected.official.productStatus, 'ambiguous');
  assert.equal(corrected.isolatedEntry.agent, 'HB');
  assert.equal(corrected.isolatedEntry.expiry, corrected.official.expiry);
  assert.deepEqual(corrected.reviewedOverlay, corrected.isolatedEntry);
  assert.equal(corrected.necessity, 'Still necessary on this snapshot');
  assert.match(corrected.experimental.limitation, /lot-only input/);
  assert.equal(
    entry('Y018089_[3697]').upstreamState,
    'reference_missing_or_changed'
  );
  assert.equal(
    entry('Y020519_[3725]').necessity,
    'Unnecessary on this snapshot'
  );

  const addition = entry('00067055046339');
  assert.equal(addition.upstreamState, 'still_missing');
  assert.equal(addition.official.productStatus, 'unidentified');
  assert.equal(addition.isolatedEntry.agent, 'HB');
  assert.equal(addition.isolatedEntry.lotStatus, 'missing');

  const experimentalPresentations = {
    catalogue: { hash: sha256(bundle) },
    presentations: {
      algorithmVersion: '1.0',
      status: 'complete',
      rows: [
        {
          gtin: '00067055045233',
          valid: true,
          issues: [],
          dins: ['02243676'],
          strategies: {
            E: {
              status: 'resolved',
              code: '6931000087109',
              agent: 'HB-pediatric',
              agentReason: null
            }
          }
        }
      ]
    }
  };
  const experimentalEntry = () => {
    const assessment = auditBundle(bundle, {
      ...run,
      experimentalPresentations
    });
    return assessment.overlay.records.find(
      (item) => item.identifier === '00067055045233'
    );
  };
  assert.equal(experimentalEntry().experimentalCouldReplace, true);
  experimentalPresentations.presentations.rows[0].strategies.E.agent = 'HB';
  assert.equal(experimentalEntry().experimentalCouldReplace, null);
  experimentalPresentations.catalogue.hash = 'different snapshot';
  assert.match(
    experimentalEntry().experimental.limitation,
    /different NVC bundle/
  );
  assert.match(
    formatReport(report),
    /WDGPH catalogue overlay review[\s\S]*This entry alone/
  );

  const absent = auditBundle(bundle, { ...run, catalogueOverlay: null });
  assert.equal(absent.complete, true);
  assert.match(absent.overlay.issues[0], /missing catalogue overlay/i);
});

test('publisher paginates, deduplicates and respects manual closure', async () => {
  const user = { id: 41898282, login: 'github-actions[bot]' };
  const impostor = {
    user: { id: 9, login: 'maintainer' },
    body: '<!-- vaxlink:nvc-agent-coverage:v1:alpha -->'
  };
  const pull = { user, body: impostor.body, pull_request: {} };
  let issue;
  let head = run.commit;
  const changes = [];
  const api = async (path, method = 'GET', body) => {
    if (path === '/git/ref/heads/alpha') return { object: { sha: head } };
    if (path.endsWith('&page=1')) return [...Array(99).fill(impostor), pull];
    if (path.endsWith('&page=2')) return issue ? [issue] : [];
    changes.push(method);
    issue = { user, number: 42, state: 'open', ...body };
    return issue;
  };
  const bundle = fixture('[unsafe](@team) <img>');
  const report = () => auditBundle(bundle, run);
  const firstReport = report();
  await publishCoverage(firstReport, api);
  assert.doesNotMatch(issue.body, /@team|<img>|\[unsafe\]/);
  issue.state = 'closed';
  bundle.meta.lastUpdated = '2026-11-28T14:09:53Z';
  lots(bundle).push({ ...lots(bundle)[0], code: 'second-raw-record' });
  const unchanged = report();
  unchanged.overlay.version = '2.0.0';
  unchanged.overlay.issues.push('New overlay review finding');
  await publishCoverage(unchanged, api);
  assert.equal(issue.state, 'closed');
  assert.deepEqual(changes, ['POST']);

  await assert.rejects(
    publishCoverage(firstReport, api, unchanged.catalogue),
    /predates/
  );
  first(bundle).push({
    code: 'another',
    display: 'Other product',
    extension: [status('active')]
  });
  await assert.rejects(
    publishCoverage(report(), api, unchanged.catalogue),
    /conflicts/
  );
  bundle.meta.lastUpdated = '2026-11-29T14:09:53Z';
  head = 'advanced';
  await assert.rejects(publishCoverage(report(), api), /alpha head/);
  head = run.commit;
  await publishCoverage(report(), api);
  assert.equal(issue.state, 'open');
  first(bundle)[0].extension = [];
  const incomplete = report();
  assert.match(formatReport(incomplete), /incomplete/);
  await assert.rejects(publishCoverage(incomplete, api), /complete audit/);

  first(bundle).splice(1);
  Object.assign(first(bundle)[0], {
    display: 'GARDASIL 9',
    extension: [status('active'), generic('8771000087109')]
  });
  bundle.meta.lastUpdated = '2026-11-30T14:09:53Z';
  await publishCoverage(report(), api);
  await publishCoverage(report(), api);
  assert.match(issue.body, /no active Agent mapping gaps/);
  assert.deepEqual(changes, ['POST', 'PATCH', 'PATCH']);
  await assert.rejects(
    publishCoverage(report(), async () => {
      throw new Error('API rejected request');
    }),
    /API rejected/
  );
});
