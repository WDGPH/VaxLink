import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { dataMatrix } from '../extension/stickers/datamatrix.js';
import '../extension/shared/gs1-parser.js';
import '../extension/shared/expiry-date.js';
import {
  stickerData,
  layouts,
  sheetPositions
} from '../extension/stickers/sheet.js';
import {
  createBackgroundHarness,
  makeTestNvcBundle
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
  // ZXing independently decoded this symbol as ]d2 (10)13 (17)280229.
  const modules = Uint8Array.from(dataMatrix(numeric.payload).flat());
  assert.equal(
    createHash('sha256').update(modules).digest('hex'),
    '4e64fb90c62169192220f828d35a2e7438ef6784e902ac31cd42e386f91909d9'
  );
  for (const invalid of [
    { productOnly: true },
    { gtin: '9504000059119' },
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

test('a sticker lookup keeps shared lot presentations and the current NVC expiry', async () => {
  const bundle = makeTestNvcBundle('B21-17');
  const lot = bundle.entry[1].resource.concept[0];
  lot.property.push(
    { code: 'originalExpiryDate', valueDateTime: '2028-01-31' },
    { code: 'expiryDate', valueDateTime: '2028-02-29' }
  );
  const other = structuredClone(lot);
  other.code += '_2';
  other.extension[0].valueCodeableConcept.coding[0].code = 'trade-2';
  bundle.entry[0].resource.compose.include[0].concept.push({
    code: 'trade-2',
    display: 'Second presentation'
  });
  bundle.entry[1].resource.concept.push(other);
  const bg = createBackgroundHarness(bundle);
  const result = await bg.sendMessage(
    { action: 'findStickerProducts', query: 'B21-17' },
    { url: 'chrome-extension://vaxlink-test/stickers/index.html' }
  );
  assert.equal(result.total, 2);
  assert.equal(
    result.rows.find((r) => r.name === 'Test vaccine').scanName,
    'Second presentation'
  );
  for (const row of result.rows) assert.equal(row.expiry, '2028-02-29');
  for (const row of result.rows) assert.equal(row.scanExpiry, '2028-01-31');
});
