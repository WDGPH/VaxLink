import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

// Selected identifiers and links from the public NVC FHIR bundle v1.140.
// https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC
const extension = (name, value) => ({
  url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-' + name,
  ...(typeof value === 'string'
    ? { valueString: value }
    : {
        valueCodeableConcept: {
          coding: value.map((code) => ({
            code,
            system:
              name === 'din'
                ? 'http://hl7.org/fhir/NamingSystem/ca-hc-din'
                : 'http://snomed.info/sct/20611000087101'
          }))
        }
      })
});
const dinProperty = (code) => ({
  code: 'drugIdentificationNumber',
  valueCoding: { code, system: 'http://hl7.org/fhir/NamingSystem/ca-hc-din' }
});
const product = (code, display, generic, dins, extra = []) => ({
  code,
  display,
  extension: [
    extension('linked-generic-concept', [generic]),
    ...extra,
    ...dins.map((din) => extension('din', [din]))
  ]
});
const batch = (lot, code, din, refs, expiry = '2027-08-01') => ({
  code,
  property: [
    { code: 'lotNumber', valueString: lot },
    ...(din ? [dinProperty(din)] : []),
    { code: 'expiryDate', valueDateTime: expiry }
  ],
  extension: [extension('linked-tradename-concept', refs)]
});
const mapping = (code, din, properties = {}) => ({
  code,
  property: [
    dinProperty(din),
    ...Object.entries(properties).map(([code, valueString]) => ({
      code,
      valueString
    }))
  ]
});
const reviewedPackage = (code, din, brand, english, french, form) =>
  mapping(code, din, {
    brand,
    brandFrench: brand,
    shortDescriptionEnglish: brand + ' ' + english,
    shortDescriptionFrench: brand + ' ' + french,
    packageLevel: 'EA',
    rxDosageForm: form,
    size: '1',
    sizeUOM: 'EA',
    totalUnits: '1'
  });
const lookup = (bundle) => {
  const worker = createBackgroundHarness(bundle);
  return (lot, gtin) =>
    worker.sendMessage({ action: 'lookupVaccineInfo', lot, gtin });
};

const adultHb = '6951000087100';
const pediatricHb = '6931000087109';
const adultVaqta = '6901000087101';
const pediatricVaqta = '6891000087102';
const firstSpikevax = '51481000087102';
const secondSpikevax = '60671000087102';
const firstNimenrix = '19351000087108';
const secondNimenrix = '21781000087106';

function catalogue() {
  const bundle = makeTestNvcBundle();
  const concepts = bundle.entry[0].resource.compose.include[0].concept;
  concepts.push(
    product(adultHb, 'RECOMBIVAX HB', '8771000087109', [
      '02243676',
      '02561484'
    ]),
    product(
      pediatricHb,
      'RECOMBIVAX HB',
      '9831000087108',
      ['02561476'],
      [
        extension('strength', '10'),
        extension('din', ['02243676']),
        extension('strength', '5'),
        extension('typical-dose-size', '0.5')
      ]
    ),
    product(adultVaqta, 'VAQTA', '19371000087102', ['02229702']),
    product(pediatricVaqta, 'VAQTA', '9811000087103', ['02229702']),
    product(firstSpikevax, 'SPIKEVAX XBB.1.5', '1119349007', ['02541270']),
    product(secondSpikevax, 'SPIKEVAX', '1119349007', ['02541270', '02557770']),
    ...[firstNimenrix, secondNimenrix].map((code) =>
      product(
        code,
        'NIMENRIX',
        '7121000087107',
        ['02402904'],
        [extension('linked-to-market-authorization-holder', [code])]
      )
    ),
    product('6941000087103', 'RECOMBIVAX HB dialysis', '8781000087106', [
      '02245977'
    ])
  );
  const lots = bundle.entry[1].resource;
  lots.version = '1.140';
  lots.concept.push(
    batch('A003114', 'A003114_[4108]', '02561484', [adultHb]),
    batch('Y020519', 'Y020519_[3725]', '02243676', [pediatricHb, adultHb]),
    batch('Y016312', 'Y016312_[3672]', '02243676', [pediatricHb, adultHb]),
    batch('Y018089', 'Y018089_[3697]', '02229702', [
      pediatricVaqta,
      adultVaqta
    ]),
    batch('020G23A', '020G23A_[24]', '02541270', [firstSpikevax]),
    batch('AW3191B', 'AW3191B_[3616]', '02541270', [secondSpikevax]),
    batch('D05397C', 'D05397C_[3942]', '02557770', [secondSpikevax]),
    batch('DUPLOT', 'DUPLOT_[1]', '02541270', [secondSpikevax]),
    batch('DUPLOT', 'DUPLOT_[2]', '02557770', [secondSpikevax], '2026-08-01'),
    batch('UNCLEAR', 'UNCLEAR_[1]', '02561484', [adultHb, 'unknown-code'])
  );
  bundle.entry.push({
    resource: {
      resourceType: 'CodeSystem',
      id: 'nvc-gtin',
      concept: [
        mapping('00067055051005', '02561484'),
        mapping('00067055051029', '02561484'),
        mapping('00067055051012', '02561476'),
        reviewedPackage(
          '00067055042966',
          '02229702',
          'VAQTA',
          '1.0mL Adult',
          '1.0mL Adulte',
          'SUSP'
        ),
        reviewedPackage(
          '00067055042997',
          '02229702',
          'VAQTA',
          '0.5mL pediatric/adolesc',
          '0.5mL enfant/adolescent',
          'SUSP'
        ),
        reviewedPackage(
          '00067055045233',
          '02243676',
          'RECOMBIVAX HB',
          '0.5mL pediatric',
          '0.5mL enfant',
          'SOLN'
        ),
        mapping('00067055045608', '02245977'),
        mapping('00380777713243', '02541270'),
        mapping('00062021255500', '02402904')
      ]
    }
  });
  return bundle;
}

test('exact GTINs identify product presentations independently of a missing lot', async () => {
  const send = lookup(catalogue());
  for (const [gtin, concept, din] of [
    ['00067055051005', adultHb, '02561484'],
    ['00067055051029', adultHb, '02561484'],
    ['00067055051012', pediatricHb, '02561476'],
    ['00067055045233', pediatricHb, '02243676'],
    ['00067055046339', adultHb, '02243676'],
    ['00067055042966', adultVaqta, '02229702'],
    ['00067055042997', pediatricVaqta, '02229702'],
    ['00067055045608', '6941000087103', '02245977']
  ]) {
    const product = await send('SYNTHETIC-ABSENT', gtin);
    assert.equal(product.nvc_product_status, 'resolved', gtin);
    assert.equal(product.nvc_concept_code, concept, gtin);
    assert.equal(product.nvc_gtin_din, din);
    assert.equal(product.din, din);
    assert.equal(product.nvc_lot_status, 'missing');
    assert.equal(product.nvc_lot_matched, false);
    assert.equal(product.lot_expiry, undefined);
    assert.equal(product.catalogueVersion, '1.140');
  }
  assert.equal((await send(null, '00067055051005')).nvc_lot_status, 'missing');
  for (const gtin of ['0067055051005', '00067055051-005', ' 00067055051005']) {
    assert.equal(
      (await send('SYNTHETIC-ABSENT', gtin)).nvc_product_status,
      'unidentified'
    );
  }
  const pediatric = await send('SYNTHETIC-ABSENT', '00067055051012');
  assert.equal(pediatric.strength, '5');
  assert.equal(pediatric.dose_value, '0.5');
  const vial = await send('SYNTHETIC-ABSENT', '00067055045233');
  assert.equal(vial.strength, '10');
  assert.equal(vial.dose_value, null);
});

test('the reviewed lot corrections verify only the exact matching NVC lot concept', async () => {
  const bundle = catalogue();
  const send = lookup(bundle);
  for (const [lot, code] of [
    ['Y020519', adultHb],
    ['Y016312', adultHb],
    ['Y018089', adultVaqta]
  ]) {
    const info = await send(lot);
    assert.equal(info.nvc_concept_code, code);
    assert.equal(info.nvc_lot_status, 'matched');
    assert.equal(info.nvc_lot_source, 'lot_correction');
    assert.equal(info.lot_expiry, '2027-08-01');
    assert.equal(info.nvc_extension_approved, undefined);
  }
  const corrected = bundle.entry[1].resource.concept.find(
    ({ code }) => code === 'Y020519_[3725]'
  );
  bundle.entry[1].resource.concept.push({
    ...corrected,
    code: 'Y020519_other'
  });
  const duplicate = await lookup(bundle)('Y020519', '00067055046339');
  assert.equal(duplicate.nvc_lot_status, 'ambiguous');
  assert.equal(duplicate.lot_expiry, undefined);
  assert.equal(duplicate.nvc_lot_source, undefined);
});

test('matched lots use the current NVC expiry and distinguish an approved extension from a revised date', async () => {
  // Published lot dates from NVC 1.140. All three records put the original date first.
  for (const [lot, original, current, approval] of [
    ['LP5417', '2026-06-30', '2027-06-30', '2026-03-19'],
    ['E5N74', '2026-05-31', '2027-05-31'],
    ['UK207AA', '2026-03-31', '2025-08-08']
  ]) {
    const bundle = makeTestNvcBundle(lot);
    bundle.entry[1].resource.version = '1.140';
    const properties = bundle.entry[1].resource.concept[0].property;
    properties.push(
      { code: 'originalExpiryDate', valueDateTime: original },
      { code: 'expiryDate', valueDateTime: current }
    );
    if (approval)
      properties.push({
        code: 'shelfLifeExtensionApprovalDate',
        valueDateTime: approval
      });
    const worker = createBackgroundHarness(bundle);
    const result = await worker.sendMessage({
      action: 'lookupVaccineInfo',
      lot
    });
    assert.equal(result.lot_expiry, current, lot);
    const { applyScannerLookup, expiryExtensionNotice } =
      worker.context.VaxLinkScanData;
    const scan = { lot, barcode_expiry: '04/05/2027' };
    applyScannerLookup(scan, result);
    const today = new Date(2026, 11, 1);
    const notice = expiryExtensionNotice(scan, today);
    if (lot === 'LP5417') {
      assert.match(
        notice,
        /National Vaccine Catalogue 1\.140 listed an approved expiry extension for lot LP5417\. Original catalogue expiry 2026-06-30\. Revised catalogue expiry 2027-06-30\. Barcode expiry 2027-04-05\./
      );
      assert.equal(expiryExtensionNotice(scan, new Date(2027, 6, 1)), '');
      applyScannerLookup(scan, { nvc_lot_status: 'conflict' });
      assert.equal(expiryExtensionNotice(scan, today), '');
    } else if (lot === 'E5N74') {
      assert.match(
        notice,
        /1\.140 listed a revised expiry for lot E5N74\. Original catalogue expiry [\d-]+\. Revised catalogue expiry 2027-05-31\./
      );
      assert.doesNotMatch(notice, /approved/);
    } else assert.equal(notice, '');
  }
});

test('exact lot and DIN narrow shared products, with no expiry on conflicts or duplicate records', async () => {
  const bundle = catalogue();
  for (const reverse of [false, true]) {
    if (reverse) {
      bundle.entry[0].resource.compose.include[0].concept.reverse();
      bundle.entry[1].resource.concept.reverse();
      for (const lot of bundle.entry[1].resource.concept) {
        lot.extension?.forEach((entry) =>
          entry.valueCodeableConcept?.coding?.reverse()
        );
      }
    }
    const send = lookup(bundle);
    const gtin = '00380777713243';
    const missing = await send('ABSENT', gtin);
    assert.equal(missing.nvc_product_status, 'ambiguous');
    assert.deepEqual(Array.from(missing.nvc_candidate_codes), [
      firstSpikevax,
      secondSpikevax
    ]);
    for (const [lot, code] of [
      ['020G23A', firstSpikevax],
      ['AW3191B', secondSpikevax],
      ['DUPLOT', secondSpikevax]
    ]) {
      const matched = await send(lot, gtin);
      assert.equal(matched.nvc_concept_code, code, lot);
      assert.equal(matched.nvc_product_source, 'gtin_lot');
      assert.equal(matched.nvc_lot_matched, true);
      assert.equal(matched.lot_expiry, '2027-08-01');
    }
    for (const [lot, scannedGtin, outcome] of [
      ['D05397C', gtin, 'conflict'],
      ['DUPLOT', null, 'ambiguous'],
      ['UNCLEAR', '00067055051005', 'ambiguous'],
      ['Y020519', '00067055045233', 'conflict']
    ]) {
      const evidence = await send(lot, scannedGtin);
      assert.equal(evidence.nvc_lot_status, outcome, lot);
      assert.equal(evidence.nvc_lot_matched, false);
      assert.equal(evidence.lot_expiry, undefined);
    }
    const nimenrix = await send('ABSENT', '00062021255500');
    assert.equal(nimenrix.nvc_product_status, 'resolved');
    assert.equal(nimenrix.nvc_generic_code, '7121000087107');
    assert.equal(nimenrix.nvc_concept_code, null);
    assert.equal(nimenrix.manufacturer, null);
  }
});

test('older catalogues support exact lot fallback and contradictory GTINs stay unresolved', async () => {
  const bundle = catalogue();
  const gtins = bundle.entry.pop();
  const send = lookup(bundle);
  for (const gtin of [
    null,
    '00067055051005',
    '0006705505100',
    '00067055051-005'
  ]) {
    const result = await send('A003114', gtin);
    assert.equal(result.nvc_concept_code, adultHb);
    assert.equal(result.nvc_product_source, 'lot');
    assert.equal(result.nvc_lot_matched, true);
  }
  for (const lot of ['A003-114', 'A003114_[4108]']) {
    assert.equal((await send(lot)).nvc_lot_status, 'missing');
  }
  gtins.resource.concept.push(mapping('00067055051005', '02561476'));
  bundle.entry.push(gtins);
  const conflict = await lookup(bundle)('A003114', '00067055051005');
  assert.equal(conflict.nvc_product_status, 'ambiguous');
  assert.equal(conflict.nvc_lot_status, 'conflict');
  assert.equal(conflict.lot_expiry, undefined);
});
