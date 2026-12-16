import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { dataMatrix } from '../extension/stickers/datamatrix.js';
import '../extension/shared/gs1-parser.js';
import '../extension/shared/expiry-date.js';
import { parseInputData } from '../extension/popup-parser.js';
import {
  stickerData,
  layouts,
  sheetPositions
} from '../extension/stickers/sheet.js';
import {
  addTestGtin,
  buildVialBarcode,
  createBackgroundHarness,
  makeTestCatalogueOverlay,
  makeTestNvcBundle,
  nimenrixClinicalFields
} from './helpers/clinic-sim.js';

test('VaxLink reads the fields printed on supplemental and product stickers', () => {
  const sample = {
    name: 'Test vaccine',
    lot: 'B21-17',
    expiry: '2028-02-29',
    gtin: ''
  };
  for (const [gtin, productOnly] of [
    ['', false],
    ['9504000059118', false],
    ['9504000059118', true]
  ]) {
    const data = stickerData({ ...sample, gtin, productOnly });
    const parsed = VaxLinkGS1Parser.parseGS1Barcode(']d2' + data.payload);
    assert.deepEqual(parsed, {
      gtin: gtin ? '09504000059118' : null,
      lot: productOnly ? null : sample.lot,
      expiry: productOnly ? null : '02/29/2028',
      serial: null
    });
  }
  const numeric = stickerData({ ...sample, lot: '13' });
  assert.equal(VaxLinkGS1Parser.isRetailBarcode(numeric.payload), false);
  assert.equal(VaxLinkGS1Parser.parseGS1Barcode(numeric.payload).lot, '13');
  for (const aim of ['', ']d2']) {
    const sticker = stickerData({ ...sample, lot: 'TEST=17' });
    assert.equal(parseInputData(aim + sticker.payload).lot, 'TEST=17');
  }
  // ZXing independently decoded this symbol as ]d2 (10)13 (17)280229.
  const modules = Uint8Array.from(dataMatrix(numeric.payload).flat());
  assert.equal(
    createHash('sha256').update(modules).digest('hex'),
    '4e64fb90c62169192220f828d35a2e7438ef6784e902ac31cd42e386f91909d9'
  );
  for (const invalid of [
    { productOnly: true },
    { gtin: '9504000059119' },
    { gtin: '00000000000000' },
    { expiry: '2027-02-29' },
    { lot: 'A(B)' }
  ])
    assert.throws(() => stickerData({ ...sample, ...invalid }));
});

test('partial sheets continue at the top left of the next Letter page', () => {
  for (const layout of Object.values(layouts)) {
    const [end, start] = sheetPositions(layout, layout.count, 2);
    if (layout === layouts['S-15183']) {
      assert.deepEqual(end, [{ x: 462.75, y: 721.5 }]);
      assert.deepEqual(start, [{ x: 19.5, y: 37.5 }]);
      continue;
    }
    assert.deepEqual(end, [
      { x: 612 - layout.left - layout.width, y: 792 - 36 - layout.height }
    ]);
    assert.deepEqual(start, [{ x: layout.left, y: 36 }]);
  }
});

const editor = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/stickers/index.html'
};
const search = (bg, query, productOnly = false) =>
  bg.sendMessage({ action: 'findStickerProducts', query, productOnly }, editor);
const preflight = (bg, selected, { lot = '', gtin = '' } = {}) =>
  bg.sendMessage(
    {
      action: 'preflightSticker',
      selected,
      payload: stickerData({
        name: selected.name,
        gtin,
        lot,
        expiry: '2028-02-29',
        productOnly: !lot
      }).payload
    },
    editor
  );

test('a shared DIN uses the actual encoded lot to choose a presentation and compatible expiry', async () => {
  const bundle = makeTestNvcBundle('B21-17');
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const second = { code: 'trade-2', display: 'Second presentation' };
  products.push(second);
  const gtin = '09504000059118';
  addTestGtin(bundle, products[0], gtin, '09876543');
  second.property = products[0].property;
  const lot = bundle.entry[1].resource.concept[0];
  lot.property.push(
    { code: 'originalExpiryDate', valueDateTime: '2028-01-31' },
    { code: 'expiryDate', valueDateTime: '2028-02-29' }
  );
  const other = structuredClone(lot);
  other.code += '_2';
  other.property.find(({ code }) => code === 'lotNumber').valueString = 'OTHER';
  other.extension[0].valueCodeableConcept.coding[0].code = 'trade-2';
  bundle.entry[1].resource.concept.push(other);
  const bg = createBackgroundHarness(bundle);
  const { rows } = await search(bg, gtin);
  const first = rows.find(({ lot }) => lot === 'B21-17');
  assert.equal(first.expiry, '2028-02-29');
  assert.equal(first.packages[0].gtin, gtin);
  assert.equal((await search(bg, '09876543', true)).total, 2);
  assert.equal(
    (await preflight(bg, first, { lot: 'B21-17', gtin })).compatibleExpiry,
    first.expiry
  );
  assert.equal(
    (await preflight(bg, first, { gtin })).productStatus,
    'ambiguous'
  );
  assert.equal(
    (await preflight(bg, first, { lot: 'OTHER', gtin })).identity,
    'mismatch'
  );

  const duplicate = structuredClone(lot);
  duplicate.code += '_3';
  duplicate.property.find(({ code }) => code === 'expiryDate').valueDateTime =
    '2028-05-31';
  bundle.entry[1].resource.concept.push(duplicate);
  const bgWithDuplicate = createBackgroundHarness(bundle);
  const shared = await search(bgWithDuplicate, 'B21-17');
  assert.deepEqual(
    Array.from(shared.rows, ({ expiry }) => expiry),
    ['2028-05-31', '2028-02-29']
  );
  const check = await preflight(bgWithDuplicate, first, {
    lot: 'B21-17',
    gtin
  });
  assert.equal(check.lotStatus, 'ambiguous');
  assert.equal(check.compatibleExpiry, null);
});

test('source packages remain separate and an absent lot supplies no compatible expiry', async () => {
  const bundle = makeTestNvcBundle();
  const [product] = bundle.entry[0].resource.compose.include[0].concept;
  const din = '09876543';
  const gtins = ['09504000059118', '00067055051005'].sort();
  for (const gtin of gtins) addTestGtin(bundle, product, gtin, din);
  bundle.entry
    .at(-1)
    .resource.concept[0].property.push(
      { code: 'shortDescriptionEnglish', valueString: 'Package A' },
      { code: 'packageLevel', valueString: 'CA' }
    );
  const bg = createBackgroundHarness(bundle);
  const {
    rows: [row]
  } = await search(bg, '09876543', true);
  assert.deepEqual(
    Array.from(row.packages, ({ gtin }) => gtin),
    gtins
  );
  assert.equal(row.packages[0].description, 'Package A');
  assert.equal(row.packages[0].packageLevel, 'CA');
  assert.equal(row.packages[1].description, null);
  const result = await preflight(bg, row, { lot: 'OFFLIST', gtin: gtins[0] });
  assert.equal(result.productStatus, 'resolved');
  assert.equal(result.lotStatus, 'missing');
  assert.equal(result.compatibleExpiry, null);
  assert.equal(result.identity, 'match');
  assert.equal(bg.storageData.has('inventory_scan_batch_v1'), false);
  assert.equal(bg.storageData.has('multiple_inject_queue_v1'), false);

  bundle.entry.pop();
  const old = createBackgroundHarness(bundle);
  const {
    rows: [oldRow]
  } = await search(old, 'TESTLOT');
  assert.equal(oldRow.packages.length, 0);
  assert.equal(
    (await preflight(old, oldRow, { lot: 'TESTLOT' })).lotStatus,
    'matched'
  );

  const secondDin = structuredClone(product);
  secondDin.property[0].valueCoding.code = '09876544';
  bundle.entry[0].resource.compose.include[0].concept.push(secondDin);
  const repeated = createBackgroundHarness(bundle);
  const { rows: repeatedRows } = await search(repeated, 'TESTLOT');
  assert.equal(repeatedRows.length, 2);
  assert.equal(
    (await preflight(repeated, repeatedRows[0], { lot: 'TESTLOT' })).identity,
    'unverified'
  );
});

test('a missing overlay leaves same-brand sticker choices distinguishable by generic', async () => {
  const bundle = makeTestNvcBundle();
  const products = bundle.entry[0].resource.compose.include[0].concept;
  for (const [code, generic, display] of [
    ['6901000087101', '19371000087102', 'Hepatitis A adult'],
    ['6891000087102', '9811000087103', 'Hepatitis A pediatric']
  ])
    products.push({
      code,
      display: 'VAQTA',
      property: [{ code: 'din', valueString: '02229702' }],
      extension: [
        {
          url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
          valueCodeableConcept: { coding: [{ code: generic, display }] }
        }
      ]
    });
  const worker = createBackgroundHarness(bundle, { catalogueOverlay: null });
  const { rows } = await search(worker, '02229702', true);
  assert.deepEqual(Array.from(rows, (row) => row.formulation).sort(), [
    'Hepatitis A adult',
    'Hepatitis A pediatric'
  ]);
});

test('equivalent concepts both verify and a correction does not imply a source package', async () => {
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.version = '1.142';
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const gtin = '00062021255500';
  const first = {
    code: '19351000087108',
    display: 'NIMENRIX',
    extension: [
      ...nimenrixClinicalFields(),
      {
        url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
        valueCodeableConcept: { coding: [{ code: '7121000087107' }] }
      }
    ]
  };
  addTestGtin(bundle, first, gtin, '02402904');
  products.push(
    first,
    { ...first, code: '21781000087106' },
    {
      code: '6951000087100',
      display: 'RECOMBIVAX HB',
      property: [{ code: 'drugIdentificationNumber', valueString: '02243676' }],
      extension: [
        {
          url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
          valueCodeableConcept: { coding: [{ code: '8771000087109' }] }
        }
      ]
    }
  );
  const bg = createBackgroundHarness(bundle);
  const { rows } = await search(bg, gtin, true);
  assert.equal(rows.length, 2);
  for (const row of rows)
    assert.equal((await preflight(bg, row, { gtin })).identity, 'match');
  const {
    rows: [corrected]
  } = await search(bg, '00067055046339', true);
  assert.equal(corrected.packages[0].source, 'correction');
  assert.equal(corrected.packages[0].description, null);
});

test('Inventory and stickers resolve the same reviewed supplemental packages', async () => {
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.version = '1.142';
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const din = '09876543';
  const sharedDin = '09876544';
  const dinProperty = (valueString) => [
    { code: 'drugIdentificationNumber', valueString }
  ];
  products[0].property = dinProperty(din);
  products.push(
    {
      code: '10000001',
      display: 'First presentation',
      property: dinProperty(sharedDin)
    },
    {
      code: '10000002',
      display: 'Second presentation',
      property: dinProperty(sharedDin)
    }
  );
  const additions = [
    { gtin: '00067055051005', din, packageLevel: 'CA' },
    { gtin: '09504000059118', din, packageLevel: 'EA' },
    { gtin: '00067055051029', din: sharedDin, target: '10000001' }
  ];
  const bg = createBackgroundHarness(bundle, {
    catalogueOverlay: makeTestCatalogueOverlay(additions),
    storage: { vaxlink_workflow_mode_v1: 'inventory' }
  });
  const {
    rows: [row]
  } = await search(bg, din, true);
  assert.deepEqual(
    Array.from(row.packages, ({ gtin, packageLevel }) => [gtin, packageLevel]),
    additions.slice(0, 2).map(({ gtin, packageLevel }) => [gtin, packageLevel])
  );
  const {
    rows: [first]
  } = await search(bg, additions[2].gtin, true);
  assert.equal(first.name, 'First presentation');
  const gtin = additions[0].gtin;
  const lot = 'OFFLIST';
  const check = await preflight(bg, row, { lot, gtin });
  assert.equal(check.identity, 'match');
  assert.equal(check.lotStatus, 'missing');
  assert.equal(check.compatibleExpiry, null);
  await bg.captureScannerScan({
    rawText: buildVialBarcode({ gtin, lot, expiryIso: '2029-07-31' })
  });
  const [scan] = bg.storageData.get('inventory_scan_batch_v1');
  assert.equal(scan.gtin, gtin);
  assert.equal(scan.nvc_product_source, 'gtin_supplement');
  assert.equal(scan.nvc_lot_status, 'missing');
  assert.equal(scan.nvc_lot_matched, false);
  assert.equal(scan.nvc_lot_expiry, '');
  assert.equal(scan.barcode_expiry, '07/31/2029');
  assert.equal(scan.expiry_source, 'barcode');
  assert.equal(scan.total_doses, null);
});
