import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

const historyKey = 'vaxlink_recent_chart_lots_v1';
const archiveKey = 'vaxlink_skipped_dose_history_v1';
const immunization = 'multiple_inject_queue_v1';
const inventory = 'inventory_scan_batch_v1';
const workMode = 'vaxlink_workflow_mode_v1';
const barcode = '10TESTLOT\x1d21CASE01';

function fixture(extra = {}) {
  return {
    id: 'manual-entry',
    tradename: 'Test vaccine',
    lot: 'TESTLOT',
    raw_barcode: barcode,
    serial: 'ignored serial',
    ...extra
  };
}

function change(harness, storageKey, operation, payload) {
  return harness.sendMessage(
    { action: 'mutateQueue', storageKey, operation, payload },
    popupSender
  );
}

test('ordinary saves from either tray share one lot and preserve verified history', async () => {
  const previous = {
    id: 'verified-entry',
    chartVerified: true,
    lot: 'TESTLOT',
    tradename: 'Test vaccine',
    nvc_concept_code: 'trade-1',
    nvc_product_status: 'resolved',
    nvc_product_source: 'lot',
    nvc_lot_status: 'matched',
    manufacturer: 'Previously verified manufacturer'
  };
  const sessionStorage = new Map([[historyKey, [previous]]]);
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: { [workMode]: 'inventory' }
  });

  const scan = await harness.captureScannerScan({
    rawText: barcode,
    source: 'web-serial'
  });
  assert.equal(scan.success, true);
  assert.equal(harness.storageData.get(inventory).length, 1);
  const captured = harness.storageData.get(inventory)[0];
  assert.equal(
    (
      await change(harness, immunization, 'add', {
        records: [{ ...captured, id: 'manual-entry', serial: 'ignored serial' }]
      })
    ).success,
    true
  );
  const rows = sessionStorage.get(historyKey);
  assert.equal(rows.length, 1);
  const [recent] = rows;
  assert.equal(recent.id, previous.id);
  assert.equal(recent.chartVerified, true);
  assert.equal(recent.manufacturer, previous.manufacturer);
  assert.equal(recent.raw_barcode, barcode);
  for (const field of ['serial', 'dose_reservations', 'remaining_doses'])
    assert.equal(field in recent, false);
  for (const tray of [immunization, inventory]) {
    const result = await change(harness, tray, 'add_from_history', {
      id: recent.id,
      confirmed: true
    });
    assert.equal(result.alreadyInTray, true);
    assert.equal(harness.storageData.get(tray).length, 1);
  }
});

test('a saved lot without chart verification cannot override a new scan', async () => {
  const previous = fixture({ id: 'old', manufacturer: 'Previous' });
  const sessionStorage = new Map([[historyKey, [previous]]]);
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage
  });
  const fresh = fixture({ manufacturer: 'Current' });
  await change(harness, inventory, 'add', { records: [fresh] });
  const [recent] = sessionStorage.get(historyKey);
  assert.equal(recent.id, previous.id);
  assert.equal(recent.chartVerified, false);
  assert.equal(recent.manufacturer, fresh.manufacturer);
});

test('recent scans keep distinct clinical expiry evidence for the same product and lot', async () => {
  const catalogue = {
    inventory_expiry: '2099-06-01',
    nvc_lot_expiry: '2099-06-01'
  };
  const verified = fixture({
    ...catalogue,
    id: 'verified',
    barcode_expiry: '2099-05-01'
  });
  const printedEarlier = fixture({
    ...catalogue,
    id: 'earlier',
    barcode_expiry: '2099-03-01',
    raw_barcode: '1799030110TESTLOT'
  });
  const printedLater = fixture({
    ...catalogue,
    id: 'later',
    barcode_expiry: '2099-08-01',
    raw_barcode: '1799080110TESTLOT'
  });
  const recordedEarlier = fixture({
    ...printedLater,
    id: 'recorded-earlier',
    expiry: '2099-07-01'
  });
  const sessionStorage = new Map([[historyKey, [verified]]]);
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage
  });
  const scans = [printedEarlier, printedLater, recordedEarlier];
  assert.equal(
    (await change(harness, inventory, 'add', { records: scans })).success,
    true
  );
  const history = sessionStorage.get(historyKey);
  assert.deepEqual(
    Array.from(history, ({ barcode_expiry, expiry }) => [
      barcode_expiry,
      expiry
    ]),
    [
      ['2099-08-01', '2099-07-01'],
      ['2099-08-01', undefined],
      ['2099-03-01', undefined],
      ['2099-05-01', undefined]
    ]
  );
  assert.equal(history.at(-1).id, verified.id);
  assert.equal(history[2].sourceRecordId, printedEarlier.id);
  for (const entry of history) {
    const add = () =>
      change(harness, immunization, 'add_from_history', {
        id: entry.id,
        confirmed: true
      });
    const { record } = await add();
    assert.equal(record.barcode_expiry, entry.barcode_expiry);
    assert.equal(record.inventory_expiry, catalogue.inventory_expiry);
    assert.equal(record.nvc_lot_expiry, catalogue.nvc_lot_expiry);
    assert.equal(record.expiry, entry.expiry);
    assert.equal(record.raw_barcode, entry.raw_barcode || '');
    assert.equal((await add()).alreadyInTray, true);
  }
  assert.equal(harness.storageData.get(immunization).length, 4);
});

test('history excludes expired, product-only and unverified rows', async () => {
  const sessionStorage = new Map();
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage
  });
  const scans = [
    fixture({ id: 'expired', barcode_expiry: '2000-01-01' }),
    fixture({ id: 'product-only', lot: '', barcode_lot_missing: true }),
    fixture({ id: 'unresolved', nvc_product_status: 'unidentified' }),
    fixture({ id: 'mismatch', lot: 'DIFFERENT' }),
    fixture({ id: 'manual text', raw_barcode: 'not a barcode' })
  ];
  assert.equal(
    (await change(harness, inventory, 'add', { records: scans })).success,
    true
  );
  assert.equal(harness.storageData.get(inventory).length, scans.length);
  assert.equal(sessionStorage.has(historyKey), false);
});

test('ordinary history stays bounded and cannot reappear after a concurrent clear', async () => {
  const sessionStorage = new Map();
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage
  });
  const session = harness.context.chrome.storage.session;
  const set = session.set.bind(session);
  let beginWrite;
  const writing = new Promise((resolve) => {
    beginWrite = resolve;
  });
  let finishWrite;
  const pending = new Promise((resolve) => {
    finishWrite = resolve;
  });
  session.set = async (values) => {
    if (historyKey in values) {
      beginWrite();
      await pending;
    }
    return set(values);
  };
  const scans = Array.from({ length: 22 }, (_, i) =>
    fixture({ id: String(i), lot: `LOT-${i}`, raw_barcode: `10LOT-${i}` })
  );
  const save = change(harness, inventory, 'add', { records: scans });
  await writing;
  assert.equal(harness.storageData.get(inventory).length, 22);
  const clear = harness.sendMessage(
    { action: 'clearLocalActivity', confirmed: true },
    popupSender
  );
  finishWrite();
  assert.equal((await save).success, true);
  const history = sessionStorage.get(historyKey);
  assert.equal(history.length, 20);
  assert.equal(history[0].lot, 'LOT-21');
  assert.equal(history.at(-1).lot, 'LOT-2');
  assert.equal(history[0].chartVerified, false);
  assert.equal((await clear).success, true);
  assert.equal(sessionStorage.has(historyKey), false);
  assert.equal(harness.storageData.has(inventory), false);
});

test('a history write failure leaves a confirmed tray save successful', async () => {
  const sessionStorage = new Map();
  const write = sessionStorage.set.bind(sessionStorage);
  sessionStorage.set = (key, value) => {
    if (key === historyKey) throw new Error('session write unavailable');
    return write(key, value);
  };
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage
  });
  const result = await change(harness, immunization, 'add', {
    records: [fixture()]
  });
  assert.equal(result.success, true);
  assert.equal(harness.storageData.get(immunization).length, 1);
  assert.equal(sessionStorage.has(historyKey), false);
});

test('history cannot bypass lot, expiry or original chart review', async () => {
  const recent = [
    fixture({ id: 'needs-review' }),
    fixture({ id: 'expired', lot: 'EXPIRED', barcode_expiry: '2000-01-01' }),
    fixture({ id: 'product-only', lot: '', barcode_lot_missing: true })
  ];
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage: new Map([[historyKey, recent]]),
    storage: {
      [immunization]: [{ ...recent[0], dose_reservations: [{ review: true }] }]
    }
  });
  const add = (tray, id, confirmExpired = false) =>
    change(harness, tray, 'add_from_history', {
      id,
      confirmed: true,
      confirmExpired
    });
  assert.match(
    (await add(inventory, 'needs-review')).error,
    /immunization record/
  );
  assert.match(
    (await add(immunization, 'product-only')).error,
    /no lot number/
  );
  assert.match((await add(immunization, 'expired')).error, /Confirm before/);
  const { record } = await add(immunization, 'expired', true);
  assert.equal(record.reference_only, true);
  assert.equal(record.expiry_flag, 'expired');
  assert.equal(record.barcode_expiry, '2000-01-01');
});

test('discarding a tray row requires an unambiguous scan ID', async () => {
  const rows = [fixture(), fixture({ lot: 'SECOND' })];
  for (const key of [immunization, inventory]) {
    const harness = createBackgroundHarness(makeTestNvcBundle(), {
      storage: { [key]: rows }
    });
    const result = await change(harness, key, 'remove', { id: rows[0].id });
    assert.equal(result.success, false);
    assert.deepEqual(harness.storageData.get(key), rows);
  }
});

test('discard removes only the selected history entry and its hidden copy', async () => {
  const archived = fixture({ id: 'skipped' });
  const other = fixture({ id: 'other' });
  const sessionStorage = new Map([
    [
      historyKey,
      [fixture({ id: 'hidden', sourceRecordId: archived.id }), other]
    ]
  ]);
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: { [archiveKey]: [archived], [inventory]: [other] }
  });
  const discard = {
    action: 'discardRecentScan',
    id: archived.id,
    archived: true
  };
  assert.equal(
    (
      await harness.sendMessage(discard, {
        ...popupSender,
        url: 'https://example.org'
      })
    ).success,
    false
  );
  assert.equal(
    (
      await harness.sendMessage(
        { ...discard, id: 'hidden', archived: false },
        popupSender
      )
    ).success,
    false
  );
  assert.equal((await harness.sendMessage(discard, popupSender)).success, true);
  assert.equal(
    (await harness.sendMessage(discard, popupSender)).success,
    false
  );
  assert.deepEqual(harness.storageData.get(archiveKey), []);
  assert.deepEqual(sessionStorage.get(historyKey), [other]);
  assert.deepEqual(harness.storageData.get(inventory), [other]);
});

test('an archived source has one restore path across both trays', async () => {
  const archived = fixture({
    id: 'removed',
    barcode_expiry: '2000-01-01',
    dose_tracking: 'single_use'
  });
  const sameLot = fixture({ barcode_expiry: archived.barcode_expiry });
  const sessionStorage = new Map([
    [
      historyKey,
      [
        { ...sameLot, id: 'same-capture', sourceRecordId: archived.id },
        { ...sameLot, id: 'other-capture', sourceRecordId: 'other-original' }
      ]
    ]
  ]);
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: { [archiveKey]: [archived] }
  });
  const add = (id) =>
    change(harness, inventory, 'add_from_history', { id, confirmed: true });
  assert.match((await add('same-capture')).error, /removed from the tray/);
  assert.equal((await add('other-capture')).success, true);
  const restore = (tray) =>
    change(harness, tray, 'restore_skipped_dose', { id: archived.id });
  const [toInventory, toImmunization] = await Promise.all([
    restore(inventory),
    restore(immunization)
  ]);
  assert.equal(toInventory.success, true);
  assert.deepEqual({ ...toInventory.record }, archived);
  assert.equal(toImmunization.success, false);
  assert.equal(harness.storageData.get(archiveKey).length, 0);
  assert.equal(harness.storageData.get(inventory).length, 2);
  assert.equal(harness.storageData.get(immunization), undefined);
});
