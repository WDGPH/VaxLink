import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTestGtin,
  createBackgroundHarness,
  makeTestCatalogueOverlay,
  makeTestLotAddition,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const gtin = '00000000000017';
const din = '00000001';
const target = '12345';
const generic = '67890';
const lotNumber = 'LOCAL-1';

function sample() {
  const bundle = makeTestNvcBundle();
  const lots = bundle.entry[1].resource;
  lots.version = '1.142';
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const product = {
    code: target,
    display: 'Local lot test vaccine',
    extension: [
      {
        url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
        valueCodeableConcept: { coding: [{ code: generic }] }
      }
    ]
  };
  products.push(product);
  addTestGtin(bundle, product, gtin, din);
  const [pkg] = bundle.entry[2].resource.concept;
  const overlay = makeTestCatalogueOverlay([]);
  const additions = overlay.entry[1].resource.concept;
  const addition = makeTestLotAddition({
    gtin,
    din,
    target,
    generic,
    lotNumber
  });
  additions.push(addition);
  return { bundle, lots, products, product, pkg, overlay, additions, addition };
}

function review({ bundle, overlay }) {
  const { context } = createBackgroundHarness(bundle);
  const indexes = context.prepareNVCCatalogue(bundle);
  const official = context.resolveNvcProductAndLot(lotNumber, gtin, indexes);
  indexes.overlay = context.reconcileCatalogueOverlay(overlay, indexes);
  return {
    official,
    assessment: indexes.overlay.records.find((r) => r.kind === 'lot'),
    issues: indexes.overlay.issues,
    lookup: (lot = lotNumber, barcode = gtin) =>
      context.resolveNvcProductAndLot(lot, barcode, indexes)
  };
}

test('an exact local GTIN and lot only add provenance, never a match or expiry', () => {
  const data = sample();
  const other = '00000000000024';
  addTestGtin(data.bundle, data.product, other, din);
  const { official, assessment, lookup } = review(data);
  assert.equal(assessment.upstreamState, 'still_missing');
  assert.equal(assessment.applied, true);
  assert.equal(official.nvc_lot_status, 'missing');
  assert.equal(official.nvc_lot_matched, false);
  assert.deepEqual(
    { ...lookup() },
    { ...official, nvc_lot_source: 'lot_addition' }
  );
  assert.equal(lookup().lot_expiry, undefined);
  assert.equal(lookup().lot_number, undefined);
  assert.equal(lookup(lotNumber, null).nvc_product_status, 'unidentified');
  for (const [lot, barcode] of [
    [lotNumber, null],
    [lotNumber, other],
    [null, gtin],
    [lotNumber.toLowerCase(), gtin],
    [lotNumber + ' ', gtin],
    ['OTHER', gtin]
  ])
    assert.equal(lookup(lot, barcode).nvc_lot_source, undefined);
});

test('local review survives saving a scan without confirming the lot or expiry', async () => {
  const { bundle, overlay } = sample();
  const { context } = createBackgroundHarness(bundle, {
    catalogueOverlay: overlay
  });
  const { VaxLinkScanData: scans, VaxLinkNvcLotReport: report } = context;
  const info = await context.lookupVaccineInfo(lotNumber, { gtin });
  const barcode = { gtin, lot: lotNumber, expiry: '12/31/2029' };
  const scan = { ...barcode, barcode_expiry: barcode.expiry };
  scans.applyScannerLookup(scan, info);
  assert.equal(scan.expiry, barcode.expiry);
  assert.equal(scan.nvc_lot_expiry, '');
  const snapshot = scans.scannerLookupSnapshot(scan);
  for (const row of [
    scans.queueRecordVaccineFields(scan),
    scans.verifiedVaccineFields(scan),
    report.heldReportData({ vaccine: snapshot }, barcode)
  ]) {
    assert.equal(row.nvc_lot_source, 'lot_addition');
    assert.equal(row.nvc_lot_matched, false);
    assert.equal(row.nvc_lot_expiry, undefined);
    assert.equal(report.hasCatalogueMatch(row), false);
    assert.equal(report.showCatalogueMiss(row), true);
    assert.match(report.catalogueMissLabel(row), /VaxLink reviewed this lot/);
    assert.equal(report.makeDraft(row), '');
    assert.equal(report.makeDraft(row, { panorama: true }), '');
    assert.equal(
      report.showCatalogueMiss({ ...row, catalogue_notice_dismissed: true }),
      false
    );
  }

  const sticker = await context.preflightSticker({
    payload: '01' + gtin + '1729123110' + lotNumber
  });
  assert.equal(sticker.lotStatus, 'missing');
  assert.equal(sticker.compatibleExpiry, null);
  assert.match(sticker.localLotNotice, /Check the expiry on the package/);

  scans.applyScannerLookup(scan, { ...info, nvc_lot_source: undefined });
  assert.equal(scan.nvc_lot_source, undefined);
  assert.match(
    report.makeDraft(scan),
    /^mailto:innovation@wdgpublichealth\.ca\?/
  );
});

test('local lots require a listed NVC release and independent package evidence', () => {
  for (const change of [
    ({ lots }) => {
      delete lots.version;
    },
    ({ lots }) => {
      lots.version = '1.139';
    },
    ({ bundle }) => {
      bundle.entry.pop();
    },
    ({ product }) => {
      product.extension[0].valueCodeableConcept.coding[0].code = '123';
    },
    ({ products, product }) => {
      products.push({ ...product, code: '11111' });
    },
    ({ pkg }) => {
      pkg.property[0].valueCoding.system = 'urn:foreign';
    },
    ({ pkg }) => {
      pkg.property.push({ code: 'tradename', valueCoding: { code: '11111' } });
    }
  ]) {
    const data = sample();
    change(data);
    const { assessment, lookup, official } = review(data);
    assert.equal(assessment.applied, false, String(change));
    assert.deepEqual(lookup(), official, String(change));
  }
});

test('invalid additions and competing claims cannot annotate a scan', () => {
  for (const change of [
    (a) => {
      a.code = 'addition-000';
    },
    (a) => {
      delete a.extension;
    },
    (a) => {
      a.property.pop();
    },
    (a) => {
      a.property.find((p) => p.code === 'gtin').valueString = '00000000000018';
    },
    (a) => {
      a.property.find((p) => p.code === 'lotNumber').valueString = 'A'.repeat(
        21
      );
    },
    (a) => {
      a.property.push({ code: 'expiryDate', valueDateTime: '2030-01-01' });
    },
    (a) => {
      a.property.push({
        code: 'sourceLot',
        valueCoding: {
          system:
            'https://nvc-cnv.canada.ca/fhir/v2/CodeSystem/nvc-vaccine-lot-id',
          code: 'TESTLOT'
        }
      });
    },
    (a, all) => {
      all.push({ ...a, code: 'addition-002' });
    }
  ]) {
    const data = sample();
    change(data.addition, data.additions);
    const { issues, assessment, lookup, official } = review(data);
    assert.ok(issues.length, String(change));
    assert.equal(assessment.applied, false, String(change));
    assert.deepEqual(lookup(), official, String(change));
  }
});

test('any upstream lot supersedes a local addition, only exact agreement allows retirement', () => {
  for (const scenario of [
    'exact',
    'changed DIN',
    'foreign DIN',
    'reused concept',
    'two printed numbers',
    'reused lot',
    'different case',
    'missing DIN',
    'conflicting association'
  ]) {
    const data = sample();
    const upstream = {
      code: 'OFFICIAL',
      extension: structuredClone(data.addition.extension),
      property: [
        { code: 'lotNumber', valueString: lotNumber },
        { code: 'expiryDate', valueDateTime: '2029-01-31' },
        structuredClone(data.pkg.property[0])
      ]
    };
    data.lots.concept.push(upstream);
    if (scenario === 'changed DIN')
      upstream.property[2].valueCoding.code = '00000002';
    if (scenario === 'foreign DIN')
      upstream.property[2].valueCoding.system = 'urn:foreign';
    if (scenario === 'reused concept')
      data.lots.concept.push({
        ...upstream,
        property: [{ code: 'lotNumber', valueString: 'OTHER' }]
      });
    if (scenario === 'two printed numbers')
      upstream.property.unshift({ code: 'lotNumber', valueString: 'OTHER' });
    if (scenario === 'missing DIN') upstream.property.pop();
    if (scenario === 'different case')
      upstream.property[0].valueString = lotNumber.toLowerCase();
    if (scenario === 'reused lot')
      data.lots.concept.push({ ...upstream, code: 'OTHER' });
    if (scenario === 'conflicting association')
      upstream.extension[0].valueCodeableConcept.coding[0].code = '11111';
    const { assessment, lookup, official } = review(data);
    assert.equal(assessment.applied, false, scenario);
    assert.equal(
      assessment.upstreamState === 'no_longer_requires_overlay',
      scenario === 'exact',
      scenario
    );
    assert.deepEqual(lookup(), official, scenario);
    if (
      ['foreign DIN', 'reused concept', 'two printed numbers'].includes(
        scenario
      )
    )
      assert.equal(lookup().lot_expiry, undefined, scenario);
    if (scenario === 'exact') {
      assert.equal(lookup().nvc_lot_matched, true);
      assert.equal(lookup().lot_expiry, '2029-01-31');
    }
  }
});
