import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInputData } from '../extension/popup-parser.js';
import {
  buildQueueRecord,
  ScanQueueManager
} from '../extension/popup-inventory.js';
import {
  buildVialBarcode,
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const multiKey = 'multiple_inject_queue_v1';
const inventoryKey = 'inventory_scan_batch_v1';
const expiry = '2038-06-30';
const barcodeExpiry = '06/30/2038';
const vaccines = [
  {
    gtin: '09999000000008',
    lot: 'COV401',
    tradename: 'COVID-19 Vaccine',
    totalDoses: 6
  },
  {
    gtin: '09999000000015',
    lot: 'FLU502',
    tradename: 'Influenza Vaccine',
    totalDoses: 1
  }
];

function clinicCatalogue() {
  const bundle = makeTestNvcBundle();
  bundle.entry[0].resource.compose.include[0].concept = vaccines.map(
    ({ lot, tradename }) => ({ code: lot, display: tradename })
  );
  const catalogue = bundle.entry[1].resource;
  const url = catalogue.concept[0].extension[0].url;
  catalogue.concept = vaccines.map(({ lot }) => ({
    code: lot,
    property: [
      { code: 'lotNumber', valueString: lot },
      { code: 'expiryDate', valueDateTime: expiry }
    ],
    extension: [{ url, valueCodeableConcept: { coding: [{ code: lot }] } }]
  }));
  return bundle;
}

test('clinic scans preserve vaccine and lot details through queueing, inventory export, and quantity edits', async (t) => {
  const background = createBackgroundHarness(clinicCatalogue());
  t.after(() => {
    delete globalThis.chrome;
    delete globalThis.document;
  });
  globalThis.chrome = {
    runtime: {
      sendMessage(message, callback) {
        void background
          .sendMessage(message, {
            id: 'vaxlink-test',
            url: 'chrome-extension://vaxlink-test/popup.html'
          })
          .then(callback);
      }
    },
    storage: {
      onChanged: { addListener() {} },
      local: {
        get(keys, callback) {
          callback(
            Object.fromEntries(
              keys.map((key) => [key, background.storageData.get(key)])
            )
          );
        }
      }
    }
  };
  let exported;
  t.mock.method(URL, 'createObjectURL', (blob) => {
    exported = blob;
    return 'blob:clinic-test';
  });
  globalThis.document = {
    body: { appendChild() {} },
    createElement: () => ({ click() {}, remove() {} })
  };

  const chartQueue = new ScanQueueManager({ storageKey: multiKey });
  const inventory = new ScanQueueManager({
    storageKey: inventoryKey,
    exportFilenamePrefix: 'vaxlink-inventory'
  });
  await chartQueue.load();
  await inventory.load();

  for (const { gtin, lot, tradename, totalDoses } of vaccines) {
    const raw = buildVialBarcode({
      gtin,
      expiryIso: expiry,
      lot
    });
    const parsed = parseInputData(raw);
    const info = await background.sendMessage({
      action: 'lookupVaccineInfo',
      lot: parsed.lot,
      gtin: parsed.gtin
    });
    assert.equal(parsed.lot, lot);
    assert.equal(parsed.expiry, barcodeExpiry);
    assert.equal(info.tradename, tradename);
    assert.equal(info.lot_expiry, expiry);
    const record = buildQueueRecord(
      {
        ...info,
        gtin: parsed.gtin,
        lot: parsed.lot,
        expiry: parsed.expiry,
        nvc_lot_expiry: info.lot_expiry,
        total_doses: totalDoses
      },
      raw
    );
    await chartQueue.add(record);
    await inventory.add(record);
  }

  const expected = vaccines.map(({ lot, tradename, totalDoses }) => [
    lot,
    tradename,
    barcodeExpiry,
    totalDoses,
    'valid'
  ]);
  for (const key of [multiKey, inventoryKey]) {
    assert.deepEqual(
      Array.from(background.storageData.get(key), (row) => [
        row.lot,
        row.tradename,
        row.inventory_expiry,
        row.remaining_doses,
        row.expiry_flag
      ]),
      expected
    );
  }
  assert.equal(background.getBadgeText(), '2');
  await chartQueue.clear();
  assert.equal(chartQueue.count, 0);
  assert.equal(background.getBadgeText(), '');

  assert.match(inventory.exportCsv(), /^vaxlink-inventory-.*\.csv$/);
  const [header, ...rows] = (await exported.text()).split('\r\n');
  const columns = header.split(',');
  assert.deepEqual(
    rows.map((row) => {
      const cells = row.split(',');
      return [
        'scan_index',
        'lot',
        'tradename',
        'nvc_lot_expiry',
        'total_doses'
      ].map((column) => cells[columns.indexOf(column)]);
    }),
    vaccines.map(({ lot, tradename, totalDoses }, index) =>
      [index + 1, lot, tradename, expiry, totalDoses].map((value) =>
        JSON.stringify(String(value))
      )
    )
  );

  const multidose = inventory.rows[0];
  await inventory.setDoseCounts(multidose.id, '5');
  assert.equal(inventory.getById(multidose.id).remaining_doses, 5);
  await inventory.remove(multidose.id);
  assert.deepEqual(
    Array.from(background.storageData.get(inventoryKey), ({ lot }) => lot),
    ['FLU502']
  );
});
