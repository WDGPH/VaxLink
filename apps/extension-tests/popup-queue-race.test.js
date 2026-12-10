/**
 * Popup/background write race on multiple_inject_queue_v1.
 *
 * The popup's ScanQueueManager keeps an in-memory copy of the queue and used
 * to persist the whole array from that copy. With the popup open during
 * hands-free scanning, a scan appended by the background worker between the
 * popup's last sync and its next mutation was silently clobbered (or a
 * removal resurrected rows). Mutations now use the serialized background writer.
 *
 * The chrome mock here deliberately does NOT fire onChanged, simulating the
 * stale-popup window where the sync hasn't arrived yet.
 */

import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

const QUEUE_KEY = 'multiple_inject_queue_v1';
const chartUrl =
  'https://panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/details';
const chartSender = {
  id: 'vaxlink-test',
  url: chartUrl,
  frameId: 0,
  tab: { id: 1, url: chartUrl }
};

const worker = createBackgroundHarness(makeTestNvcBundle());
globalThis.chrome = worker.createPopupChrome();
const store = worker.storageData;
const { ScanQueueManager } = await import('../extension/popup-inventory.js');

async function consumeChartDose(id) {
  const result = await worker.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: QUEUE_KEY,
      operation: 'consume',
      payload: { id }
    },
    chartSender
  );
  assert.equal(result.success, true, result.error);
  return result.record;
}

function makeManager() {
  return new ScanQueueManager({
    storageKey: QUEUE_KEY,
    summaryEl: null,
    listEl: null,
    clearButton: null
  });
}

function row(id, extra = {}) {
  return { id, tradename: `Vaccine-${id}`, lot: `LOT-${id}`, ...extra };
}

test('a background append during a popup remove is not clobbered', async () => {
  store.set(QUEUE_KEY, [row('a'), row('b')]);
  const manager = makeManager();
  await manager.load();

  // Hands-free scan lands via the background worker; popup hasn't synced.
  store.set(QUEUE_KEY, [row('a'), row('b'), row('scan-c')]);

  await manager.remove('a');

  const stored = Array.from(store.get(QUEUE_KEY), (r) => r.id);
  assert.deepEqual(
    stored,
    ['b', 'scan-c'],
    'remove must keep the concurrently appended scan'
  );
});

test('a popup add does not resurrect rows removed elsewhere', async () => {
  store.set(QUEUE_KEY, [row('a'), row('b')]);
  const manager = makeManager();
  await manager.load();

  // Another context (HUD remove / queue drain) deleted row b.
  store.set(QUEUE_KEY, [row('a')]);

  await manager.add(row('popup-d'));

  const stored = Array.from(store.get(QUEUE_KEY), (r) => r.id);
  assert.deepEqual(
    stored,
    ['a', 'popup-d'],
    'add must not bring back the deleted row'
  );
});

test('a quantity edit retains a concurrent append and rejects a changed dose', async () => {
  const counted = row('vial', { total_doses: 5, remaining_doses: 5 });
  const incoming = row('scan');
  store.set(QUEUE_KEY, [counted]);
  const manager = makeManager();
  await manager.load();
  assert.equal(
    (await worker.appendQueueRecord(QUEUE_KEY, incoming)).success,
    true
  );
  const edited = await manager.setDoseCounts('vial', '3');
  assert.equal(edited.remaining_doses, 3);
  assert.equal(store.get(QUEUE_KEY)[1].id, incoming.id);

  await consumeChartDose('vial');
  await assert.rejects(
    manager.setDoseCounts('vial', '4'),
    /saved dose changed/
  );
  await assert.rejects(manager.setDoseCounts('vial', '1.5'), /whole number/);
  assert.equal(store.get(QUEUE_KEY)[0].remaining_doses, 2);
  assert.equal(store.get(QUEUE_KEY)[1].id, incoming.id);
});

test('new single-use rows, pinned rows, and older unknown counts keep their dose rules', async () => {
  store.set(QUEUE_KEY, [row('legacy')]);
  const manager = makeManager();
  await manager.load();
  await manager.add(row('new'));
  assert.equal(manager.getById('new').dose_tracking, 'single_use');

  assert.equal((await consumeChartDose('legacy')).id, 'legacy');

  const pin = (pinned) => {
    const current = manager.getById('new');
    return manager.mutateRows('setDosePinned', {
      id: current.id,
      pinned,
      expected: JSON.stringify([
        current.dose_tracking,
        current.total_doses,
        current.remaining_doses
      ])
    });
  };
  assert.equal((await pin(true)).dose_tracking, 'retained');
  assert.equal((await consumeChartDose('new')).dose_tracking, 'retained');
  assert.equal((await pin(false)).dose_tracking, 'single_use');
  assert.equal(await consumeChartDose('new'), null);
  assert.deepEqual(
    Array.from(store.get(QUEUE_KEY), (item) => item.id),
    ['legacy']
  );
});

test('consumption uses the latest dose count and preserves concurrent appends', async () => {
  store.set(QUEUE_KEY, [row('vial', { total_doses: 10, remaining_doses: 10 })]);
  await consumeChartDose('vial');
  await worker.appendQueueRecord(QUEUE_KEY, row('scan-e'));
  const consumed = await consumeChartDose('vial');
  assert.equal(consumed.remaining_doses, 8);
  assert.equal(store.get(QUEUE_KEY)[0].remaining_doses, 8);
  assert.deepEqual(
    Array.from(store.get(QUEUE_KEY), (r) => r.id),
    ['vial', 'scan-e']
  );
});

test('a chart consume removes the row when the latest count says last dose', async () => {
  store.set(QUEUE_KEY, [row('vial', { total_doses: 10, remaining_doses: 2 })]);
  await consumeChartDose('vial');

  const consumed = await consumeChartDose('vial');
  assert.equal(consumed, null, 'last dose consumed — row must be removed');
  assert.deepEqual(store.get(QUEUE_KEY), []);
});

test('background append waits for an in-flight queue removal', async () => {
  let release;
  let started;
  const pending = new Promise((resolve) => {
    started = resolve;
  });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { [QUEUE_KEY]: [row('a')] },
    delayStorageSet(values, resume) {
      if (!(QUEUE_KEY in values) || release) return false;
      release = resume;
      started();
      return true;
    }
  });
  const remove = harness.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: QUEUE_KEY,
      operation: 'remove',
      payload: { id: 'a' }
    },
    popupSender
  );
  await pending;
  const append = harness.appendQueueRecord(QUEUE_KEY, row('new'));
  release();
  assert.equal((await remove).success, true);
  assert.equal((await append).success, true);
  assert.deepEqual(
    Array.from(harness.storageData.get(QUEUE_KEY), (item) => item.id),
    ['new']
  );
});

test('consuming a duplicate ID changes only the first matching record', async () => {
  const first = row('duplicate', { lot: 'first', remaining_doses: 3 });
  const second = row('duplicate', { lot: 'second', remaining_doses: 1 });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { [QUEUE_KEY]: [first, second] }
  });
  const result = await harness.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: QUEUE_KEY,
      operation: 'consume',
      payload: { id: 'duplicate' }
    },
    popupSender
  );
  assert.equal(result.success, true);
  assert.equal(result.consumed.lot, 'first');
  const saved = harness.storageData.get(QUEUE_KEY);
  assert.equal(saved.length, 2);
  assert.equal(saved[0].remaining_doses, 2);
  assert.deepEqual(saved[1], second);
});

test('queue mutations require an authorized sender and a valid payload', async () => {
  const url =
    'https://panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form';
  const chartSender = {
    id: 'vaxlink-test',
    frameId: 0,
    url,
    tab: { id: 44, url }
  };
  const original = [row('saved')];
  const confirmed = {
    expectedRows: original.map(globalThis.VaxLinkTrayDoses.trayClearRow)
  };
  const harness = createBackgroundHarness(makeTestNvcBundle());
  for (const [sender, operation, payload, accepted] of [
    [{ ...popupSender, id: 'another-extension' }, 'clear', confirmed, false],
    [{ id: 'vaxlink-test' }, 'clear', confirmed, false],
    [
      {
        ...popupSender,
        url: 'chrome-extension://vaxlink-test/scanner-daemon.html'
      },
      'clear',
      confirmed,
      false
    ],
    [{ ...chartSender, frameId: 1 }, 'clear', confirmed, false],
    [
      { ...chartSender, url: 'https://example.org/chart' },
      'clear',
      confirmed,
      false
    ],
    [
      { ...chartSender, tab: { id: 44, url: 'https://example.org/chart' } },
      'clear',
      confirmed,
      false
    ],
    [popupSender, 'add', {}, false],
    [popupSender, 'consume', {}, false],
    [
      popupSender,
      'setDoseCount',
      { id: 'saved', quantity: -1, expected: '[null,null,null]' },
      false
    ],
    // A valid request must still work after a rejected mutation.
    [popupSender, 'clear', confirmed, true],
    [chartSender, 'clear', confirmed, true]
  ]) {
    harness.storageData.set(QUEUE_KEY, original);
    const result = await harness.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: QUEUE_KEY,
        operation,
        payload
      },
      sender
    );
    assert.equal(result.success, accepted);
    const saved = harness.storageData.get(QUEUE_KEY);
    if (accepted) assert.equal(saved.length, 0);
    else assert.equal(saved, original);
  }
});

test('Clear requires the same confirmed rows and dose counts in both trays', async () => {
  const trayClearRow = globalThis.VaxLinkTrayDoses.trayClearRow;
  const first = row('first', { dose_tracking: 'manual', remaining_doses: 1 });
  const second = row('second');
  const reserved = { ...first, dose_reservations: [{ token: 'held' }] };
  const changed = { ...first, remaining_doses: 2 };
  const pinned = { ...second, dose_tracking: 'retained' };
  const clear = (sender, storageKey, rows, payload) => {
    store.set(storageKey, rows);
    return worker.sendMessage(
      {
        action: 'mutateQueue',
        storageKey,
        operation: 'clear',
        payload
      },
      sender
    );
  };
  for (const [sender, storageKey] of [
    [chartSender, QUEUE_KEY],
    [popupSender, QUEUE_KEY],
    [popupSender, 'inventory_scan_batch_v1']
  ]) {
    for (const [rows, payload, error] of [
      [[first], {}, /Refresh VaxLink and confirm/],
      [[first], { expectedRows: [null] }, /Refresh VaxLink and confirm/],
      [
        [first, second],
        { expectedRows: [trayClearRow(first)] },
        /tray changed/
      ],
      [
        [reserved],
        { expectedRows: [trayClearRow(first)] },
        /reserved doses.*original chart/
      ],
      [[changed], { expectedRows: [trayClearRow(first)] }, /tray changed/],
      [[pinned], { expectedRows: [trayClearRow(second)] }, /tray changed/],
      [
        [second, first],
        { expectedRows: [first, second].map(trayClearRow) },
        /tray changed/
      ]
    ]) {
      assert.match(
        (await clear(sender, storageKey, rows, payload)).error,
        error
      );
      assert.equal(store.get(storageKey), rows);
    }
    for (const rows of [[first], [first, second], []]) {
      const result = await clear(sender, storageKey, rows, {
        expectedRows: rows.map(trayClearRow)
      });
      assert.equal(result.success, true);
      assert.equal(result.clearedCount, rows.length);
      assert.equal(store.get(storageKey).length, 0);
    }
  }
});

test('queue append enforces chart sender and record boundaries', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle());
  const url =
    'https://panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form';
  const chart = { id: 'vaxlink-test', frameId: 0, url, tab: { id: 44 } };
  const request = {
    action: 'appendQueueRecord',
    storageKey: QUEUE_KEY,
    record: row('saved')
  };
  for (const [message, sender] of [
    [request, { ...chart, frameId: 1 }],
    [request, { ...chart, url: new URL('/login', url).href }],
    [{ ...request, storageKey: 'vaxlink_workflow_mode_v1' }, chart],
    [{ ...request, record: [] }, chart]
  ]) {
    assert.equal((await harness.sendMessage(message, sender)).success, false);
  }
  assert.equal(harness.storageData.has(QUEUE_KEY), false);
  assert.equal((await harness.sendMessage(request, chart)).success, true);
  assert.equal(harness.storageData.get(QUEUE_KEY).length, 1);
});

test('an expired manual dose requires confirmation and remains reference only', async () => {
  store.set(QUEUE_KEY, []);
  const manager = makeManager();
  const expired = row('expired', { barcode_expiry: '2000-11-23' });
  await assert.rejects(manager.add(expired), /Confirm saving/);
  assert.equal(store.get(QUEUE_KEY).length, 0);
  await manager.add(expired, { confirmExpired: true });
  assert.equal(store.get(QUEUE_KEY)[0].reference_only, true);
  await manager.setDoseCounts('expired', '2');
  const [saved] = store.get(QUEUE_KEY);
  assert.equal(saved.remaining_doses, 2);
  assert.equal(saved.reference_only, true);
  assert.equal(saved.expiry_flag, 'expired');
});

test('batch expiry confirmation applies only to one named row and leaves the other amount intact', async () => {
  store.set(QUEUE_KEY, []);
  const manager = makeManager();
  const expired = row('expired', { barcode_expiry: '2000-11-23' });
  const valid = row('valid', { remaining_doses: 3, dose_tracking: 'manual' });
  await assert.rejects(
    manager.addMany([expired, { ...expired }], Date.now(), ['expired']),
    /Invalid confirmation/
  );
  assert.deepEqual(store.get(QUEUE_KEY), []);
  await manager.addMany([expired, valid], Date.now(), ['expired']);
  const [savedExpired, savedValid] = store.get(QUEUE_KEY);
  assert.equal(savedExpired.reference_only, true);
  assert.equal(savedValid.reference_only, undefined);
  assert.equal(savedValid.remaining_doses, 3);
});

test('selection and reorder use stable IDs when a concurrent scan changes the displayed rows', async () => {
  store.set(QUEUE_KEY, [row('a'), row('b'), row('c')]);
  const manager = makeManager();
  await manager.load();
  manager.selectedIds.add('b');
  manager.selectedIds.add('c');

  const newer = [row('a'), row('b'), row('c'), row('scanner')];
  store.set(QUEUE_KEY, newer);
  manager.handleStorageChanged({ [QUEUE_KEY]: { newValue: newer } }, 'local');
  assert.deepEqual(
    manager.getSelectedRows().map(({ id }) => id),
    ['b', 'c']
  );

  await manager.reorder('c', 'a', false);
  assert.deepEqual(
    Array.from(store.get(QUEUE_KEY), ({ id }) => id),
    ['c', 'a', 'b', 'scanner']
  );
  assert.deepEqual(
    manager.getSelectedRows().map(({ id }) => id),
    ['c', 'b']
  );
});

test('moving expired stock requires confirmation and preserves quantities and unrelated rows', async () => {
  const inventory = 'inventory_scan_batch_v1';
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: {
      [inventory]: [
        row('exp', {
          barcode_expiry: '2000-11-23',
          total_doses: 4,
          remaining_doses: 3
        }),
        row('spare')
      ],
      [QUEUE_KEY]: [row('existing')]
    }
  });
  const move = (ids, confirmExpired) =>
    harness.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: inventory,
        operation: 'transfer',
        payload: { ids, confirmExpired }
      },
      popupSender
    );

  assert.match((await move(['exp', 'gone'], true)).error, /changed/);
  assert.match((await move(['exp'], false)).error, /Confirm/);
  assert.equal(harness.storageData.get(inventory).length, 2);
  assert.equal((await move(['exp'], true)).moved, 1);
  assert.equal(harness.storageData.get(inventory)[0].id, 'spare');
  const [existing, added] = harness.storageData.get(QUEUE_KEY);
  assert.equal(existing.id, 'existing');
  assert.notEqual(added.id, 'exp');
  assert.equal(added.total_doses, 4);
  assert.equal(added.remaining_doses, 3);
  assert.equal(added.reference_only, true);
});

test('moving a selected set with a reserved dose preserves every source row', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: {
      [QUEUE_KEY]: [
        row('allowed'),
        row('reserved', {
          dose_reservations: [
            {
              token: '4ee10f3c-e9df-4100-a10d-364c8dc83f0c',
              tabId: 44,
              documentId: 'current-chart'
            }
          ]
        })
      ]
    }
  });
  const result = await harness.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: QUEUE_KEY,
      operation: 'transfer',
      payload: { ids: ['allowed', 'reserved'] }
    },
    popupSender
  );
  assert.match(result.error, /reserved dose/);
  assert.equal(harness.storageData.get(QUEUE_KEY).length, 2);
  assert.equal(harness.storageData.has('inventory_scan_batch_v1'), false);
});

test('confirmed recent lots are added once per tray with the correct dose policy', async () => {
  const historyKey = 'vaxlink_recent_chart_lots_v1';
  const history = row('recent', { barcode_expiry: '2099-01-01' });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage: new Map([[historyKey, [history]]])
  });
  const add = (storageKey, confirmed) =>
    harness.sendMessage(
      {
        action: 'mutateQueue',
        storageKey,
        operation: 'add_from_history',
        payload: { id: history.id, confirmed }
      },
      popupSender
    );

  assert.equal((await add(QUEUE_KEY, false)).success, false);
  const one = (await add(QUEUE_KEY, true)).record;
  const inventory = (await add('inventory_scan_batch_v1', true)).record;
  assert.equal(one.dose_tracking, 'single_use');
  assert.equal(inventory.dose_tracking, 'manual');
  assert.equal(inventory.total_doses, null);
  assert.equal(inventory.remaining_doses, null);
  assert.notEqual(one.id, history.id);
  assert.notEqual(inventory.id, one.id);
  assert.equal((await add(QUEUE_KEY, true)).alreadyInTray, true);
});
