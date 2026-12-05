import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditBundle,
  formatReport,
  sha256
} from '../../scripts/nvc-agent-audit.js';
import { formatCoverageIssue } from '../../scripts/format-nvc-agent-audit.js';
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
  const report = auditBundle(bundle, run);
  const body = formatCoverageIssue(report, report.findings, {
    delta: next.delta,
    runId: '1234'
  });
  assert.match(body, /## What changed/);
  assert.match(body, /1&#46;140 → 1&#46;142/);
  assert.match(body, /1 added · 0 removed · 0 revised/);
  assert.match(body, /0 current expiry date revisions/);
  assert.match(body, /GS1 audit coverage: incomplete/i);
  assert.doesNotMatch(body, /no GS1 package identifiers/);
  assert.match(body, /actions\/runs\/1234\)/);
});

test('dashboard renders discrepancies and overlay assessments with escaped source data', () => {
  const report = auditBundle(fixture(), run);
  const resolved = { status: 'resolved', code: 'child', agent: 'Child' };
  const ambiguous = {
    status: 'ambiguous',
    code: null,
    agent: null,
    reason: 'Insufficient evidence'
  };
  const held = {
    status: 'review',
    code: null,
    agent: null,
    reason: 'Package identifies a diluent'
  };
  function row(gtin, brand, a, b, e) {
    return {
      gtin,
      valid: true,
      properties: {
        brand: [brand],
        shortDescriptionEnglish: [brand + ' package']
      },
      codes: ['child'],
      dins: ['01234567'],
      evidence: [],
      strategies: { A: a, B: b, E: e }
    };
  }
  report.presentations = {
    status: 'complete',
    rows: [
      row('01', 'Pediatric', ambiguous, resolved, resolved),
      row('02', '[bad](@team)', resolved, resolved, held),
      row('03', 'Other', ambiguous, ambiguous, ambiguous)
    ],
    candidates: [
      {
        code: 'child',
        din: '01234567',
        evidence: [{ attribute: 'variant', value: 'Fixture strain' }]
      }
    ],
    coverage: {
      distinctGtins: 3,
      gtinDinCounts: { one: 3 },
      gtinCandidateCounts: { multiple: 2 }
    }
  };
  report.overlay.records = [
    {
      kind: 'gtin',
      identifier: '01',
      intent: 'disambiguation',
      reviewStatus: 'reviewed',
      isolatedEntry: { presentation: 'Pediatric' },
      official: { presentation: null },
      necessity: 'Still necessary on this snapshot',
      experimentalCouldReplace: true
    }
  ];
  const body = formatCoverageIssue(report, report.findings);
  assert.match(body, /1&#46;140 is the baseline/);
  assert.match(body, /## NVC data quality/);
  assert.match(body, /Package component.*02.*diluent/);
  assert.match(body, /Strain ambiguity.*03.*Fixture strain/);
  assert.doesNotMatch(body, /\[bad\]|@team/);
  assert.match(body, /01 \| Pediatric \| Still necessary on this snapshot/);
  assert.match(body, /Candidates to retire: 0 of 1/);
  // A package description can agree even while the official lookup is ambiguous.
  const mapping = report.overlay.records[0];
  mapping.necessity = 'Unnecessary on this snapshot';
  mapping.upstreamState = 'consistent_with_overlay';
  assert.match(formatCoverageIssue(report, []), /Candidates to retire: 0 of 1/);
  mapping.upstreamState = 'no_longer_requires_overlay';
  assert.match(formatCoverageIssue(report, []), /Candidates to retire: 1 of 1/);
  report.presentations.status = 'incomplete';
  report.presentations.limitations = ['Some GTINs could not be read'];
  report.presentations.coverage.invalidGtins = 1;
  const partial = formatCoverageIssue(report, report.findings);
  assert.match(partial, /GS1 audit coverage: incomplete/);
});

test('reviewed Beyfortus GTINs retain provenance and do not create official lot links', () => {
  const bundle = fixture();
  first(bundle).push(
    ...[
      ['beyfortus-50', 'Beyfortus 50 mg/0.5 mL', '02537206'],
      ['beyfortus-100', 'Beyfortus 100 mg/1 mL', '02537214']
    ].map(([code, display, din]) => ({
      code,
      display,
      extension: [
        status('active'),
        coded('nvc-din', din),
        {
          url: extensionUrl + 'nvc-passive-immunizing-agent',
          valueBoolean: true
        }
      ]
    }))
  );
  const report = auditBundle(bundle, run);
  const rows = report.productCoverage.passiveBiologics;
  assert.equal(rows.length, 2);
  assert.deepEqual(
    rows.map((row) => row.reviewedGtins),
    [['00349281574153', '00349281574887', '03664798076592'], ['03664798076585']]
  );
  assert.ok(
    rows.every((row) => !row.hasOfficialLot && !row.reviewedLotCodes.length)
  );
  assert.equal(report.presentations.coverage.distinctGtins, 0);
  const reviewed = report.overlay.records.find(
    ({ identifier }) => identifier === '03664798076585'
  );
  assert.equal(reviewed.official.productStatus, 'unidentified');
  assert.equal(reviewed.reviewedOverlay.productStatus, 'resolved');
  assert.equal(reviewed.reviewedOverlay.lotStatus, 'missing');
  const body = formatCoverageIssue(report, report.findings);
  assert.match(body, /Official package barcodes.*WDGPH package barcodes/);
  assert.match(body, /00349281574153.*00349281574887.*03664798076592/);
  assert.match(
    body,
    /Beyfortus 50 mg&#47;0&#46;5 mL \| [^|]+ \| 03664798076585 \| None/
  );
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
    issue = { user, number: 42, state: 'open', ...issue, ...body };
    return issue;
  };
  const bundle = fixture('[unsafe](@team) <img>');
  const report = () => auditBundle(bundle, run);
  const firstReport = report();
  await publishCoverage(firstReport, api);
  assert.equal(issue.title, 'NVC 1.140 catalogue dashboard');
  assert.doesNotMatch(issue.body, /@team|<img>|\[unsafe\]/);
  assert.match(issue.body, /\| Product \| Affected lots \| In date/);
  assert.match(issue.body, /## What changed/);
  assert.match(issue.body, /## NVC data quality/);
  assert.match(issue.body, /## WDGPH additions and corrections/);
  issue.state = 'closed';
  // A pinned issue already carrying the current version still needs the new
  // layout once. Refreshing it must preserve a maintainer's manual closure.
  issue.body = issue.body.split('\n').slice(0, 2).join('\n') + '\n\nOld report';
  await publishCoverage(firstReport, api);
  assert.match(issue.body, /## WDGPH additions and corrections/);
  assert.equal(issue.state, 'closed');
  assert.deepEqual(changes, ['POST', 'PATCH']);

  const laterAudit = auditBundle(bundle, { ...run, date: '2026-12-02' });
  assert.equal(await publishCoverage(laterAudit, api), 'Findings unchanged');
  assert.deepEqual(changes, ['POST', 'PATCH']);

  bundle.meta.lastUpdated = '2026-11-28T14:09:53Z';
  lots(bundle).push({ ...lots(bundle)[0], code: 'second-raw-record' });
  const revisedCatalogue = report();
  await publishCoverage(revisedCatalogue, api);
  assert.ok(issue.body.includes(revisedCatalogue.catalogue.hash));

  const changedOverlay = structuredClone(revisedCatalogue);
  const lotAssociation = changedOverlay.overlay.records.find(
    (record) => record.kind === 'lot'
  );
  lotAssociation.necessity = 'Revised lot assessment';
  await publishCoverage(changedOverlay, api);
  assert.match(issue.body, /Revised lot assessment/);

  const interrupted = structuredClone(changedOverlay);
  interrupted.productCoverage.withGtin = 0;
  interrupted.presentations = {
    ...interrupted.presentations,
    status: 'incomplete',
    limitations: ['Package diagnostics interrupted']
  };
  await publishCoverage(interrupted, api);
  assert.match(issue.body, /GS1 audit coverage: incomplete/);
  const recovered = structuredClone(interrupted);
  recovered.presentations = {
    ...recovered.presentations,
    status: 'complete',
    algorithmVersion: '1.1',
    limitations: []
  };
  await publishCoverage(recovered, api);
  assert.doesNotMatch(issue.body, /GS1 audit coverage: incomplete/);
  assert.equal(await publishCoverage(recovered, api), 'Findings unchanged');
  assert.equal(issue.state, 'closed');
  assert.equal(changes.length, 6);
  const nextRelease = structuredClone(recovered);
  nextRelease.catalogue.releaseVersion = '1.141';
  await publishCoverage(nextRelease, api);
  assert.equal(issue.state, 'closed');
  assert.match(issue.title, /NVC 1\.141/);
  await publishCoverage(nextRelease, api);
  assert.equal(changes.length, 7);
  const newBiologic = structuredClone(nextRelease);
  newBiologic.productCoverage.passiveBiologics.push({
    code: 'beyfortus',
    name: 'Beyfortus',
    dins: ['02537206'],
    officialGtins: [],
    reviewedGtins: ['03664798076585'],
    reviewedLotCodes: [],
    hasOfficialLot: false,
    hasInDateOfficialLot: false
  });
  await publishCoverage(newBiologic, api);
  assert.equal(issue.state, 'closed');
  assert.match(issue.body, /Beyfortus.*03664798076585/);
  await publishCoverage(newBiologic, api);
  assert.equal(changes.length, 8);

  await assert.rejects(
    publishCoverage(firstReport, api, revisedCatalogue.catalogue),
    /predates/
  );
  first(bundle).push({
    code: 'another',
    display: 'Other product',
    extension: [status('active')]
  });
  await assert.rejects(
    publishCoverage(report(), api, revisedCatalogue.catalogue),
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
  issue.state = 'closed';
  bundle.entry[1].resource.version = '1.142';
  await publishCoverage(report(), api);
  await publishCoverage(report(), api);
  assert.match(issue.body, /No active Agent mapping gaps/);
  assert.match(issue.title, /NVC 1\.142/);
  assert.equal(issue.state, 'closed');
  assert.deepEqual(changes, ['POST', ...Array(9).fill('PATCH')]);
  issue = undefined;
  assert.equal(await publishCoverage(report(), api), 'Created #42');
  assert.equal(issue.title, 'NVC 1.142 catalogue dashboard');
  assert.match(issue.body, /No active Agent mapping gaps/);
  await assert.rejects(
    publishCoverage(report(), async () => {
      throw new Error('API rejected request');
    }),
    /API rejected/
  );
});
