import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  loadTestCatalogueOverlay,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const lotNumber = 'Y016312';
const lotCode = 'Y016312_[3672]';
const adult = '6951000087100';
const child = '6931000087109';
const extension = (name, code) => ({
  url: `https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-${name}`,
  valueCodeableConcept: { coding: [{ code }] }
});
const tradename = (code) => extension('linked-tradename-concept', code);

function review(change) {
  const overlay = loadTestCatalogueOverlay();
  const codes = overlay.entry[1].resource;
  codes.concept = codes.concept.filter(({ code }) => code === lotCode);
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.version = '1.140';
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const lots = bundle.entry[1].resource.concept;
  const makeProduct = (code, generic) => ({
    code,
    display: `Presentation ${code}`,
    extension: [
      extension('din', '02243676'),
      extension('linked-generic-concept', generic)
    ]
  });
  const target = makeProduct(adult, '8771000087109');
  products.push(target, makeProduct(child, '9831000087108'));
  const lot = {
    code: lotCode,
    extension: [tradename(adult), tradename(child)],
    property: [
      { code: 'lotNumber', valueString: lotNumber },
      { code: 'drugIdentificationNumber', valueCoding: { code: '02243676' } },
      { code: 'expiryDate', valueDateTime: '2027-07-29' }
    ]
  };
  lots.push(lot);
  change({ lot, target, lots, products, makeProduct });
  const { context } = createBackgroundHarness(bundle);
  const indexes = context.prepareNVCCatalogue(bundle);
  indexes.overlay = context.reconcileCatalogueOverlay(overlay, indexes);
  const assessment = indexes.overlay.records.find(
    ({ identifier }) => identifier === lotCode
  );
  assert.equal(indexes.overlay.issues.length, 0);
  return {
    assessment,
    lookup: (gtin = null) =>
      context.resolveNvcProductAndLot(lotNumber, gtin, indexes)
  };
}

test('corrected lots need an explicit valid DIN under the expected coding system', () => {
  for (const [name, property] of [
    ['missing', null],
    ['malformed', { valueCoding: { code: '0224X676' } }],
    [
      'foreign nested coding',
      {
        valueCodeableConcept: {
          coding: [{ system: 'urn:foreign', code: '02243676' }]
        }
      }
    ]
  ]) {
    const { assessment, lookup } = review(({ lot }) => {
      const replacement = property
        ? [{ code: 'drugIdentificationNumber', ...property }]
        : [];
      lot.property.splice(1, 1, ...replacement);
    });
    assert.equal(assessment.upstreamState, 'contradictory_evidence', name);
    const info = lookup();
    assert.equal(info.nvc_lot_status, 'conflict', name);
    assert.equal(info.lot_expiry, undefined, name);
  }
});

test('lot number reuse leaves both batches possible until package evidence distinguishes them', () => {
  const { assessment, lookup } = review(({ lot, lots }) => {
    const reused = structuredClone(lot);
    reused.code = 'unrelated-concept';
    reused.extension = [tradename(child)];
    reused.property[2].valueDateTime = '2030-01-01';
    lots.push(reused);
  });
  assert.equal(assessment.applied, true);
  assert.equal(lookup().nvc_lot_status, 'ambiguous');
  assert.equal(lookup().lot_expiry, undefined);
  const matched = lookup('00067055046339');
  assert.equal(matched.nvc_lot_status, 'matched');
  assert.equal(matched.nvc_concept_code, adult);
  assert.equal(matched.lot_expiry, '2027-07-29');
});

test('changed lot associations or repeated lot concept IDs withhold expiry', () => {
  for (const [expectedState, change] of [
    [
      'reference_missing_or_changed',
      ({ lot, lots }) => {
        const duplicate = structuredClone(lot);
        duplicate.property[2].valueDateTime = '2030-01-01';
        lots.push(duplicate);
      }
    ],
    [
      'reference_missing_or_changed',
      ({ target }) => {
        target.extension[1] = extension(
          'linked-generic-concept',
          '9831000087108'
        );
      }
    ],
    [
      'contradictory_evidence',
      ({ lot, products, makeProduct }) => {
        const unrelated = '123456';
        products.push(makeProduct(unrelated, '8781000087106'));
        lot.extension.push(tradename(unrelated));
      }
    ]
  ]) {
    const { assessment, lookup } = review(change);
    assert.equal(assessment.upstreamState, expectedState);
    assert.equal(assessment.applied, false);
    const info = lookup();
    assert.equal(info.nvc_lot_status, 'conflict');
    assert.equal(info.lot_expiry, undefined);
  }
});
