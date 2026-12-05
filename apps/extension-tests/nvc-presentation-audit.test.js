import assert from 'node:assert/strict';
import test from 'node:test';
import {
  auditBundle,
  auditPresentations,
  formatReport
} from '../../scripts/nvc-agent-audit.js';
import { makeTestNvcBundle } from './helpers/clinic-sim.js';

const gtin = '00000000000017';
const din = '02229702';
const adult = '6901000087101';
const child = '6891000087102';
const adultGeneric = '19371000087102';
const childGeneric = '9811000087103';
const extension = (name, value) => ({
  url: `https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-${name}`,
  ...value
});
const coding = (...codes) => ({
  valueCodeableConcept: { coding: codes.map((code) => ({ code })) }
});
const dinProperty = (code) => ({
  code: 'drugIdentificationNumber',
  valueCoding: {
    code,
    system: 'http://hl7.org/fhir/NamingSystem/ca-hc-din'
  }
});
const description = (valueString, language = 'English') => ({
  code: `shortDescription${language}`,
  valueString
});
const designation = (value) => ({
  language: 'en',
  use: { system: 'http://snomed.info/sct', code: '900000000000003001' },
  value
});

function product(code, display, productDin, genericCode) {
  return {
    code,
    display,
    designation: [designation(display)],
    extension: [
      extension('concept-status', { valueString: 'active' }),
      ...(genericCode
        ? [extension('linked-generic-concept', coding(genericCode))]
        : []),
      extension('din', {
        valueCodeableConcept: { coding: [dinProperty(productDin).valueCoding] }
      })
    ]
  };
}

function batch(lot, id, ...codes) {
  return {
    code: id,
    property: [
      { code: 'lotNumber', valueString: lot },
      dinProperty(din),
      { code: 'expiryDate', valueDateTime: '2027-05-01' }
    ],
    extension: codes.map((code) =>
      extension('linked-tradename-concept', coding(code))
    )
  };
}

function fixture(...descriptions) {
  const bundle = makeTestNvcBundle();
  const concepts = bundle.entry[0].resource.compose.include[0].concept;
  concepts.splice(
    0,
    1,
    product(
      adult,
      'VAQTA 50 units per milliliter suspension for injection',
      din,
      adultGeneric
    ),
    product(
      child,
      'VAQTA 25 units per 0.5 milliliter suspension for injection',
      din,
      childGeneric
    )
  );
  const lots = bundle.entry[1].resource.concept;
  lots.splice(0, 1, batch('BASELINE', 'BASELINE_[1]', child));
  const packageRecord = {
    code: gtin,
    property: [dinProperty(din), ...descriptions]
  };
  bundle.entry.push(
    {
      resource: {
        resourceType: 'ValueSet',
        id: 'Generic',
        compose: {
          include: [
            {
              concept: [
                [
                  adultGeneric,
                  'Adult vaccine product containing only Hepatitis A virus regular strength antigen (medicinal product)'
                ],
                [
                  childGeneric,
                  'Pediatric vaccine product containing only Hepatitis A virus low strength antigen (medicinal product)'
                ]
              ].map(([code, display]) => ({
                code,
                display,
                designation: [designation(display)]
              }))
            }
          ]
        }
      }
    },
    {
      resource: {
        resourceType: 'CodeSystem',
        id: 'nvc-gtin',
        concept: [packageRecord]
      }
    }
  );
  return { bundle, concepts, lots, packageRecord };
}

function row(bundle, identifier = gtin) {
  const item = auditPresentations(bundle).rows.find(
    ({ gtin }) => gtin === identifier
  );
  assert.ok(item, `missing audit row for ${identifier}`);
  return item;
}

function auditPublishedFixture(bundle, version = '1.140') {
  bundle.meta = { lastUpdated: '2026-11-27T14:09:53Z' };
  Object.assign(bundle.entry[1].resource, { version, date: '2026-11-27' });
  return auditBundle(bundle, {
    ref: 'alpha',
    commit: 'alpha-head',
    date: '2026-12-02'
  });
}

function abstains(result, message) {
  assert.ok(result, message);
  assert.ok(!['resolved', 'equivalent'].includes(result.status), message);
  assert.equal(result.code, null, message);
  assert.equal(result.agent, null, message);
}

test('clinical formulation requires consistent evidence across repeated and translated descriptions', () => {
  const pediatric = description('VAQTA 0.5mL pediatric/adolesc');
  const french = description('VAQTA 0,5 mL enfant/adolescent', 'French');
  const { strategies: positive } = row(fixture(pediatric, french).bundle);
  for (const key of ['C', 'E']) {
    assert.equal(positive[key].code, child);
    assert.equal(positive[key].agent, 'HA-pediatric');
  }

  const adultEnglish = description('VAQTA 1.0mL Adult');
  const adultFrench = description('VAQTA 1,0 mL Adulte', 'French');
  for (const conflicting of [
    [pediatric, adultEnglish],
    [adultEnglish, pediatric],
    [pediatric, adultFrench]
  ]) {
    const { strategies } = row(fixture(...conflicting).bundle);
    for (const key of ['C', 'D', 'E']) abstains(strategies[key], key);
  }
});

test('a matching candidate does not eliminate a competitor with missing clinical evidence', () => {
  const { bundle, concepts } = fixture(description('VAQTA 0.5mL pediatric'));
  concepts[0] = product(adult, 'VAQTA vaccine suspension for injection', din);
  const { codes, strategies } = row(bundle);
  assert.deepEqual([...codes].sort(), [child, adult].sort());
  for (const key of ['C', 'D', 'E']) abstains(strategies[key], key);
});

test('includes legacy and supplemental Tradename DIN associations in the candidate universe', () => {
  const { bundle, concepts } = fixture(description('VAQTA pediatric'));
  const legacy = {
    code: adult,
    display: 'VAQTA',
    property: [dinProperty(din)]
  };
  const supplemental = { ...legacy, code: 'another-presentation' };
  concepts[0] = legacy;
  bundle.entry.push({
    resource: {
      resourceType: 'CodeSystem',
      id: 'supplemental-tradename',
      concept: [supplemental]
    }
  });
  const { codes, strategies } = row(bundle);
  assert.deepEqual(codes, [child, adult, supplemental.code]);
  for (const key of ['A', 'B', 'C', 'D', 'E']) abstains(strategies[key], key);
});

test('compares a GS1 route with a single structured NVC route', () => {
  const { bundle, concepts } = fixture(description('VAQTA intranasal'));
  concepts.shift();
  concepts[0].extension.push(extension('route-of-admin', coding('78421000')));
  const contrary = row(bundle);
  assert.equal(contrary.strategies.B.code, child);
  assert.equal(contrary.comparisons[child].route, 'disagree');
  abstains(contrary.strategies.E, 'intranasal versus intramuscular');

  concepts[0].extension.push(extension('route-of-admin', coding('46713006')));
  const alternatives = row(bundle);
  assert.equal(
    alternatives.comparisons[child].route,
    'NVC route not comparable'
  );
  assert.equal(alternatives.strategies.E.code, child);
});

test('variant disagreement remains unresolved even when both candidates map to the same Panorama Agent', () => {
  const { bundle, concepts, packageRecord } = fixture(
    description('COMIRNATY XBB.1.5')
  );
  for (const [index, variant] of ['XBB.1.5', 'JN.1'].entries()) {
    concepts[index] = product(
      concepts[index].code,
      `COMIRNATY ${variant} dispersion for injection`,
      din,
      '1119349007'
    );
  }
  const positive = row(bundle);
  assert.equal(positive.strategies.E.code, adult);
  assert.equal(positive.strategies.E.agent, 'COVID-19 mRNA');
  abstains(positive.strategies.A, 'shared DIN and Agent');

  packageRecord.property.push(description('COMIRNATY JN.1', 'French'));
  abstains(row(bundle).strategies.E, 'conflicting variants');
  packageRecord.property.pop();
  concepts[1] = product(
    child,
    'COMIRNATY dispersion for injection',
    din,
    '1119349007'
  );
  abstains(
    row(bundle).strategies.E,
    'competing candidate has unspecified variant'
  );
});

test('quantitative comparison uses per-unit volume and abstains on differing language values', () => {
  const { bundle, concepts, packageRecord } = fixture(
    description('VAQTA 10 x 0.5 mL prefilled syringes')
  );
  for (const [index, volume] of ['5', '0.5'].entries()) {
    concepts[index] = product(
      concepts[index].code,
      `VAQTA ${volume} mL prefilled syringe`,
      din,
      index === 0 ? adultGeneric : childGeneric
    );
  }
  const positive = row(bundle);
  assert.equal(positive.strategies.D.code, child);
  assert.equal(positive.strategies.E.code, child);
  packageRecord.property.push(
    description('VAQTA 10 x 5 mL seringues préremplies', 'French')
  );
  const { strategies } = row(bundle);
  abstains(strategies.D, 'conflicting per-unit volumes');
  abstains(strategies.E, 'conflicting per-unit volumes');
});

test('quantitative evidence must agree across independently stated strength and fill', () => {
  const { bundle, concepts, packageRecord } = fixture(
    description('VAQTA 1 mg 1 mL prefilled syringe')
  );
  concepts[0] = product(
    adult,
    'VAQTA 1000 micrograms 1 mL prefilled syringe',
    din,
    adultGeneric
  );
  concepts[1] = product(
    child,
    'VAQTA 500 micrograms 0.5 mL prefilled syringe',
    din,
    childGeneric
  );
  assert.equal(row(bundle).strategies.D.code, adult);
  packageRecord.property[1] = description(
    'VAQTA 1 mg 0.5 mL prefilled syringe'
  );
  const { strategies } = row(bundle);
  abstains(strategies.D, 'strength and fill favor different candidates');
  abstains(strategies.E, 'strength and fill favor different candidates');
});

test('an invalid raw GTIN and a multi-DIN GTIN remain visible without clinical selection', () => {
  const { bundle, packageRecord, concepts } = fixture(
    description('VAQTA 0.5mL pediatric')
  );
  const otherDin = '02402904';
  concepts.push(
    product(
      '19351000087108',
      'NIMENRIX powder and diluent',
      otherDin,
      '7121000087107'
    )
  );
  packageRecord.property.push(dinProperty(otherDin));
  const invalid = '00000000000018';
  bundle.entry.at(-1).resource.concept.push({
    code: invalid,
    property: [
      dinProperty(otherDin),
      description('NIMENRIX powder and diluent')
    ]
  });
  const multiple = row(bundle);
  const invalidRow = row(bundle, invalid);
  assert.deepEqual([...multiple.dins].sort(), [din, otherDin].sort());
  assert.deepEqual(invalidRow.codes, ['19351000087108']);
  for (const key of ['A', 'C', 'D', 'E']) {
    abstains(multiple.strategies[key], key);
    abstains(invalidRow.strategies[key], key);
  }
  assert.equal(invalidRow.strategies.B.code, '19351000087108');

  const sentinel = '00000000000000';
  bundle.entry.at(-1).resource.concept.push({
    code: sentinel,
    property: [dinProperty(otherDin)]
  });
  const sentinelRow = row(bundle, sentinel);
  assert.equal(sentinelRow.valid, false);
  for (const key of ['A', 'C', 'D', 'E'])
    abstains(sentinelRow.strategies[key], key);

  const missing = fixture(description('VAQTA 0.5mL pediatric'));
  delete missing.packageRecord.code;
  const missingRow = row(missing.bundle, null);
  for (const key of ['A', 'C', 'D', 'E'])
    abstains(missingRow.strategies[key], key);
});

test('a separately labeled diluent cannot verify the vaccine or select its Agent even with one DIN candidate', () => {
  const { bundle, packageRecord, concepts } = fixture(
    description('Yellow Fever Vaccine Diluent'),
    description('Diluant Vaccin Fièvre Jaune', 'French')
  );
  const vaccine = '7221000087101';
  packageRecord.code = '00697177005022';
  packageRecord.property[0] = dinProperty('00428833');
  concepts.splice(
    0,
    concepts.length,
    product(
      vaccine,
      'YF-VAX powder and diluent for suspension for injection',
      '00428833',
      '871717007'
    )
  );
  const { codes, strategies } = row(bundle, packageRecord.code);
  assert.deepEqual(codes, [vaccine]);
  for (const key of ['C', 'D', 'E']) abstains(strategies[key], key);
});

test('a common clinical identity retains both supplier concepts without selecting either', () => {
  const { bundle, concepts, lots, packageRecord } = fixture(
    description('NIMENRIX powder and diluent for solution for injection')
  );
  const nimenrixDin = '02402904';
  const suppliers = [
    ['19351000087108', 'GLAXOSMITHKLINE INC.'],
    ['21781000087106', 'PFIZER CANADA ULC']
  ];
  packageRecord.property[0] = dinProperty(nimenrixDin);
  concepts.splice(
    0,
    concepts.length,
    ...suppliers.map(([code, supplier]) => {
      const concept = product(
        code,
        `NIMENRIX powder and diluent for solution for injection ${supplier} (real clinical drug)`,
        nimenrixDin,
        '7121000087107'
      );
      concept.designation.push({
        language: 'en',
        use: { code: 'enPublicPicklist' },
        value: 'NIMENRIX'
      });
      concept.extension.push(
        extension('linked-to-market-authorization-holder', {
          valueCodeableConcept: {
            coding: [{ code, display: `${supplier} (supplier)` }]
          }
        })
      );
      return concept;
    })
  );
  lots[0] = batch('BASELINE', 'BASELINE_[1]', suppliers[0][0]);
  lots[0].property[1] = dinProperty(nimenrixDin);
  const { codes, strategies } = row(bundle);
  assert.deepEqual(
    codes,
    suppliers.map(([code]) => code)
  );
  assert.equal(strategies.E.status, 'equivalent');
  assert.equal(strategies.E.code, null);
  assert.equal(strategies.E.agent, 'Men-C-ACYW-135');
});

test('lot reconciliation abstains when the package and lot disagree or the batch evidence is unresolved', () => {
  const { bundle, lots, packageRecord } = fixture(
    description('VAQTA 0.5mL pediatric')
  );
  lots.push(
    batch('SUPPORT', 'SUPPORT_[1]', child),
    batch('DINONLY', 'DINONLY_[1]'),
    batch('CONFLICT', 'CONFLICT_[1]', adult),
    batch('UNKNOWN', 'UNKNOWN_[1]', child, 'unindexed'),
    batch('DUPLICATE', 'DUPLICATE_[1]', child),
    batch('DUPLICATE', 'DUPLICATE_[2]', child),
    batch('DUPUNKNOWN', 'DUPUNKNOWN_[1]', child),
    batch('DUPUNKNOWN', 'DUPUNKNOWN_[2]', 'unindexed')
  );
  const item = row(bundle);
  assert.equal(item.strategies.E.code, child);
  function scenario(row, lot) {
    const group = row.scenarioGroups.find(({ lots }) =>
      lots.some((number) => number.toUpperCase() === lot)
    );
    assert.ok(group, `missing lot scenario for ${lot}`);
    return group.result;
  }
  assert.equal(scenario(item, 'SUPPORT').code, child);
  for (const lot of ['CONFLICT', 'UNKNOWN', 'DUPLICATE', 'DUPUNKNOWN']) {
    abstains(scenario(item, lot), lot);
  }
  packageRecord.property.pop();
  const noDescription = row(bundle);
  abstains(noDescription.strategies.E, 'shared DIN without a description');
  abstains(
    scenario(noDescription, 'DINONLY'),
    'lot does not distinguish presentations'
  );
  assert.equal(scenario(noDescription, 'SUPPORT').code, child);
});

test('official and experimental comparisons leave the production overlay and bundle intact', () => {
  const { bundle, lots, packageRecord } = fixture(
    description('VAQTA 0.5mL pediatric/adolesc'),
    description('VAQTA 0.5mL enfant/adolescent', 'French')
  );
  packageRecord.code = '00067055042997';
  packageRecord.property.push(
    ...Object.entries({
      brand: 'VAQTA',
      brandFrench: 'VAQTA',
      packageLevel: 'EA',
      rxDosageForm: 'SUSP',
      size: '1',
      sizeUOM: 'EA',
      totalUnits: '1'
    }).map(([code, valueString]) => ({ code, valueString }))
  );
  lots.push(batch('SUPPORT', 'SUPPORT_[1]', child));
  const before = JSON.stringify(bundle);
  const first = auditPresentations(bundle);
  const { strategies } = first.rows[0];
  abstains(strategies.A, 'official DIN without the reviewed overlay');
  assert.equal(strategies.B.code, child);
  assert.equal(strategies.B.reason, 'gtin_correction');
  assert.equal(strategies.E.code, child);
  assert.equal(JSON.stringify(bundle), before);
  assert.equal(
    JSON.stringify(auditPresentations(bundle)),
    JSON.stringify(first)
  );
  const integrated = auditPublishedFixture(bundle);
  const reviewed = integrated.overlay.records.find(
    ({ identifier }) => identifier === packageRecord.code
  );
  assert.equal(integrated.presentations.status, 'complete');
  assert.equal(reviewed.experimentalCouldReplace, true);
  assert.equal(reviewed.reviewedOverlay.tradename, child);
  assert.equal(reviewed.official.productStatus, 'ambiguous');
});

test('legacy catalogue without a GS1 resource has empty presentation coverage', () => {
  const { bundle } = fixture();
  bundle.entry.pop();
  const {
    presentations: { rows, coverage },
    productCoverage
  } = auditPublishedFixture(bundle, '1.139');
  assert.deepEqual(rows, []);
  assert.equal(coverage.rawGtins, 0);
  assert.equal(coverage.distinctGtins, 0);
  assert.equal(productCoverage.withGtin, 0);
  assert.equal(productCoverage.withoutGtin, 2);
  assert.deepEqual(productCoverage.gtinsByConcept, { [adult]: 0, [child]: 0 });
});

test('F reports hypothetical package–lot pairs and counts expiry by distinct ambiguous lot', () => {
  const { bundle, lots, packageRecord } = fixture(
    description('VAQTA 0.5 mL pediatric')
  );
  bundle.entry.at(-1).resource.concept.push({
    ...packageRecord,
    code: '00000000000024',
    property: [dinProperty(din), description('VAQTA 1 mL adult')]
  });
  for (const [number, expiry] of [
    ['TODAY', '2026-12-02'],
    ['PAST', '2026-12-01'],
    ['UNKNOWN', undefined]
  ]) {
    const record = batch(number, number, adult, child);
    record.property[2].valueDateTime = expiry;
    lots.push(record);
  }

  const audit = () => auditPresentations(bundle, undefined, '2026-12-02');
  const { ambiguousLots, counts } = audit();
  assert.equal(counts.E.total, 2);
  assert.equal(counts.F.total, 8);
  assert.equal(counts.F.resolved, 7);
  assert.equal(counts.F.review, 1);
  assert.equal(ambiguousLots.hypothetical, true);
  assert.equal(ambiguousLots.counts.total, 3);
  assert.equal(ambiguousLots.counts.productionAmbiguous, 3);
  assert.equal(ambiguousLots.counts.productionBatchAmbiguous, 0);
  assert.equal(ambiguousLots.counts.withDescriptionGain, 3);
  assert.equal(ambiguousLots.counts.descriptionGainPairs, 6);
  assert.deepEqual(
    ambiguousLots.lots.map(({ lot, expiryStatus }) => [lot, expiryStatus]),
    [
      ['past', 'expired'],
      ['today', 'inDate'],
      ['unknown', 'unknown']
    ]
  );
  for (const { pairs } of ambiguousLots.lots) {
    assert.deepEqual(
      pairs.map(({ descriptionGain, result }) => [
        descriptionGain,
        result.code,
        result.lotStatus
      ]),
      [
        [true, child, 'matched'],
        [true, adult, 'matched']
      ]
    );
  }

  packageRecord.property.pop();
  const withoutPediatricDescription = audit().ambiguousLots;
  assert.equal(withoutPediatricDescription.counts.withDescriptionGain, 3);
  assert.equal(withoutPediatricDescription.counts.descriptionGainPairs, 3);
  for (const { pairs } of withoutPediatricDescription.lots) {
    abstains(pairs.find((pair) => pair.gtin === gtin).result);
  }
});

test('experimental coverage can be incomplete while the authoritative Agent audit stays complete', () => {
  const { bundle, concepts } = fixture(description('VAQTA 0.5 mL pediatric'));
  const audit = () => auditPublishedFixture(bundle);
  const complete = audit();
  assert.equal(complete.complete, true);
  assert.equal(complete.presentations.status, 'complete');

  bundle.entry.splice(-2, 1);
  const missingGeneric = audit();
  assert.equal(missingGeneric.complete, true);
  assert.equal(missingGeneric.presentations.status, 'incomplete');
  assert.deepEqual(missingGeneric.findings, complete.findings);
  assert.match(formatReport(missingGeneric), /Generic ValueSet is absent/);

  concepts[0].extension[0].valueString = 'unknown';
  assert.equal(audit().complete, false);
});

test('active product coverage separates package candidates from explicit lot links', () => {
  const { bundle, concepts, lots, packageRecord } = fixture(
    description('VAQTA')
  );
  const lotOnly = product('lot-only', 'Lot only fixture', '02229703');
  const neither = product('neither', 'Neither fixture', '02229704');
  const inactive = product('inactive', 'Inactive fixture', '02229705');
  inactive.extension[0].valueString = 'inactive';
  concepts.push(lotOnly, neither, inactive);
  const packages = bundle.entry.at(-1).resource.concept;
  packages.push({
    code: '00000000000024',
    property: [dinProperty('02229705')]
  });

  const originalExpiry = {
    code: 'originalExpiryDate',
    valueDateTime: '2027-05-01'
  };
  const expired = lots[0];
  expired.property[2].valueDateTime = '2026-12-01';
  expired.property.push(originalExpiry);
  const originalOnly = batch('ORIGINAL', 'ORIGINAL_[1]', lotOnly.code);
  originalOnly.property[1] = dinProperty('02229703');
  originalOnly.property[2] = originalExpiry;
  const malformed = batch('MALFORMED', 'MALFORMED_[1]', child);
  malformed.property[2].valueDateTime = 'not a date';
  malformed.property.push(originalExpiry);
  const inactiveBatch = batch('INACTIVE', 'INACTIVE_[1]', inactive.code);
  inactiveBatch.property[1] = dinProperty('02229705');
  lots.push(
    originalOnly,
    malformed,
    batch('BASELINE', 'BASELINE_[2]'),
    inactiveBatch
  );

  const audit = () => auditPublishedFixture(bundle).productCoverage;
  const coverage = audit();
  assert.deepEqual(
    {
      active: coverage.active,
      withGtin: coverage.withGtin,
      withoutGtin: coverage.withoutGtin,
      sharedOnly: coverage.sharedOnly,
      withLot: coverage.withLot,
      withoutLot: coverage.withoutLot,
      withInDateLot: coverage.withInDateLot,
      both: coverage.both,
      gtinOnly: coverage.gtinOnly,
      lotOnly: coverage.lotOnly,
      neither: coverage.neither
    },
    {
      active: 4,
      withGtin: 2,
      withoutGtin: 2,
      sharedOnly: 2,
      withLot: 2,
      withoutLot: 2,
      withInDateLot: 1,
      both: 1,
      gtinOnly: 1,
      lotOnly: 1,
      neither: 1
    }
  );
  assert.deepEqual(coverage.gtinsByConcept, {
    [adult]: 1,
    [child]: 1,
    [lotOnly.code]: 0,
    [neither.code]: 0
  });
  assert.deepEqual(coverage.expiry, {
    current: 3,
    originalOnly: 1,
    unknown: 1
  });

  packageRecord.property[1] = description('VAQTA 0.5 mL pediatric');
  expired.property[2].valueDateTime = '2026-12-02';
  const identified = audit();
  assert.equal(identified.sharedOnly, 0);
  assert.deepEqual(identified.gtinsByConcept, coverage.gtinsByConcept);
  assert.equal(identified.withInDateLot, 2);

  packages[1].property = [description('VAQTA')];
  assert.equal(audit().withGtin, null, 'a partially readable GS1 table');
  packages[1].property = [dinProperty('02229705')];
  packages.push({ code: packageRecord.code, property: [description('VAQTA')] });
  assert.equal(
    audit().withGtin,
    null,
    'a duplicate GTIN row with a missing DIN'
  );
  packages.pop();
  const genericResource = bundle.entry.splice(-2, 1)[0];
  const noGeneric = audit();
  assert.equal(noGeneric.withGtin, 2);
  assert.equal(noGeneric.sharedOnly, null);
  bundle.entry.splice(-1, 0, genericResource);
  bundle.entry.pop();
  const missingPackages = audit();
  for (const key of [
    'withGtin',
    'withoutGtin',
    'sharedOnly',
    'gtinsByConcept',
    'both',
    'gtinOnly',
    'lotOnly',
    'neither'
  ]) {
    assert.equal(missingPackages[key], null, key);
  }
  assert.equal(missingPackages.active, coverage.active);
  assert.equal(missingPackages.withLot, coverage.withLot);
  assert.equal(missingPackages.withInDateLot, identified.withInDateLot);
});
