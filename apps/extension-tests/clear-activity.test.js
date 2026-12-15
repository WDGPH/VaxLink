import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

test('a full reset requires confirmation and clears held doses once active writes stop', async () => {
  const tray = 'multiple_inject_queue_v1';
  const workflow = 'vaxlink_workflow_mode_v1';
  const rows = [{ id: 'in-use', dose_reservations: [{ token: 'reserved' }] }];
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { [tray]: rows, [workflow]: 'inventory' }
  });
  const request = { action: 'clearLocalActivity', confirmed: true };
  for (const [message, sender] of [
    [request, { ...popupSender, url: popupSender.url + '#carry-support' }],
    [{ action: request.action }, popupSender],
    [{ ...request, extra: true }, popupSender]
  ])
    assert.equal((await worker.sendMessage(message, sender)).success, false);
  const response = await worker.sendMessage(request, popupSender);
  assert.equal(response.success, false);
  assert.match(response.error, /Nothing reset\..*dose in progress/);
  assert.deepEqual(worker.storageData.get(tray), rows);
  assert.equal(worker.storageData.get(workflow), 'inventory');
  worker.storageData.set(tray, [
    { id: 'held', dose_reservations: [{ token: 'held', review: true }] }
  ]);
  assert.equal((await worker.sendMessage(request, popupSender)).success, true);
  assert.equal(worker.storageData.has(tray), false);
});

test('Reset clears a previous chart hold only after confirming inactivity and checking for new fills', async () => {
  const key = 'multiple_inject_queue_v1';
  const dose = { token: 'old', tabId: 1, documentId: 'old-chart' };
  const rows = (token) => [
    {
      id: 'held',
      dose_reservations: [
        { ...dose, token },
        { token: 'other', review: true }
      ]
    }
  ];
  let response;
  let replace = false;
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { [key]: rows('old') },
    tabsApi: {
      sendMessage(id, message, options, reply) {
        assert.equal(message.action, 'isDoseReservationActive');
        if (replace) worker.storageData.set(key, rows('new'));
        reply(response);
      }
    }
  });
  for (response of [undefined, { active: true }])
    assert.equal((await resetSections(worker, ['trays'])).success, false);
  response = { active: false };
  replace = true;
  assert.equal((await resetSections(worker, ['trays'])).success, false);
  assert.deepEqual(worker.storageData.get(key), rows('new'));
  replace = false;
  assert.equal((await resetSections(worker, ['trays'])).success, true);
  assert.equal(worker.storageData.get(key).length, 0);
});

test('a manual entry from another popup cannot restore a tray after clear', async () => {
  const worker = createBackgroundHarness(makeTestNvcBundle());
  const storageKey = 'inventory_scan_batch_v1';
  const startedAt = Date.now();
  const clear = await worker.sendMessage(
    { action: 'clearLocalActivity', confirmed: true },
    popupSender
  );
  assert.equal(clear.success, true);
  const append = (startedAt) =>
    worker.sendMessage(
      {
        action: 'mutateQueue',
        storageKey,
        operation: 'add',
        payload: { startedAt, records: [{ id: 'sample', lot: 'TRAIN-A' }] }
      },
      popupSender
    );
  assert.equal((await append(startedAt)).success, false);
  assert.equal(worker.storageData.has(storageKey), false);
  const cutoff = worker.storageData.get('vaxlink_analytics_v1').resetAt;
  assert.equal((await append(cutoff + 1)).success, true);
  assert.equal(worker.storageData.get(storageKey)[0].lot, 'TRAIN-A');
});

test('reset restores local defaults and retains the catalogue if Chrome leaves a scanner grant', async () => {
  const catalogue = makeTestNvcBundle();
  const permissionWarning = 'Could not remove all scanner permissions.';
  for (const [manifestName, enabled] of [
    ['VaxLink', false],
    ['VaxLink Alpha', true]
  ]) {
    const worker = createBackgroundHarness(catalogue, {
      manifestName,
      storage: {
        nvc_bundle_override: catalogue,
        vaxlink_recent_activity_enabled: !enabled,
        vaxlink_serial_scanner_profile_v1: 'sample-profile',
        vaxlink_workflow_mode_v1: 'inventory',
        vaxlink_administered_date_autofill_v1: false,
        vaxlink_administered_time_autofill_v1: false,
        vaxlink_reason_autofill_v1: false,
        vaxlink_consent_autofill_v1: false,
        vaxlink_audio_feedback_enabled_v1: false
      },
      runtimeSendMessage(message, reply) {
        reply({
          success: true,
          ...(message.action === 'scannerDaemon.forgetAll' && {
            permissionWarning
          })
        });
      }
    });
    const result = await worker.sendMessage(
      { action: 'clearLocalActivity', confirmed: true },
      popupSender
    );
    assert.equal(result.success, true);
    assert.equal(result.warning, permissionWarning);
    assert.equal(await worker.context.hasScannerDaemonDocument(), false);
    assert.deepEqual(worker.storageData.get('nvc_bundle_override'), catalogue);
    for (const key of [
      'vaxlink_recent_activity_enabled',
      'vaxlink_serial_scanner_profile_v1',
      'vaxlink_workflow_mode_v1',
      'vaxlink_administered_date_autofill_v1',
      'vaxlink_administered_time_autofill_v1',
      'vaxlink_reason_autofill_v1',
      'vaxlink_consent_autofill_v1',
      'vaxlink_audio_feedback_enabled_v1'
    ])
      assert.equal(worker.storageData.has(key), false, key);
    const debug = await worker.sendMessage(
      { action: 'getRecentActivity' },
      popupSender
    );
    assert.equal(debug.enabled, enabled);
  }
});
function resetSections(worker, sections) {
  return worker.sendMessage(
    { action: 'resetSelectedData', confirmed: true, sections },
    popupSender
  );
}

test('selected sections clear only their own data, while a reserved tray blocks the entire selection', async () => {
  const recent = 'vaxlink_recent_chart_lots_v1';
  const held = 'vaxlink_pending_scan_inbox_v1';
  const skipped = 'vaxlink_skipped_dose_history_v1';
  const receipts = 'vaxlink_verified_tray_deductions_v1';
  const tray = 'multiple_inject_queue_v1';
  const inventory = 'inventory_scan_batch_v1';
  const position = 'vaxlink_hud_position_v1';
  const data = [{ id: 'sample' }];
  const sessionStorage = new Map([[recent, data]]);
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: {
      [tray]: [{ id: 'reserved', dose_reservations: [{ token: 'active' }] }],
      [inventory]: data,
      [held]: data,
      [skipped]: data,
      [receipts]: data,
      [position]: { x: 50, y: 60 },
      vaxlink_hud_hidden_v1: true,
      vaxlink_recent_activity_enabled: false,
      vaxlink_serial_scanner_profile_v1: 'scanner'
    }
  });
  const sections = ['trays', 'analytics', 'recent', 'hud', 'debug', 'scanner'];
  for (const invalid of [[], ['recent', 'recent'], ['all'], 'trays', Array(1)])
    assert.equal((await resetSections(worker, invalid)).success, false);
  const action = { action: 'resetSelectedData', confirmed: true, sections };
  for (const [request, sender] of [
    [action, { ...popupSender, url: popupSender.url + '#carry-support' }],
    [{ ...action, confirmed: false }, popupSender],
    [{ ...action, extra: true }, popupSender]
  ])
    assert.equal((await worker.sendMessage(request, sender)).success, false);
  assert.match(
    (await resetSections(worker, sections)).error,
    /Nothing reset\..*dose in progress/
  );
  assert.ok(worker.storageData.has(position));
  assert.ok(sessionStorage.has(recent));
  assert.deepEqual(worker.storageData.get(inventory), data);
  assert.equal(
    worker.storageData.get('vaxlink_serial_scanner_profile_v1'),
    'scanner'
  );
  assert.equal(
    (await resetSections(worker, ['recent', 'hud', 'debug'])).success,
    true
  );
  assert.equal(worker.storageData.has(position), false);
  assert.equal(sessionStorage.has(recent), false);
  for (const key of [held, skipped])
    assert.equal(worker.storageData.has(key), false, key);
  for (const key of [inventory, receipts])
    assert.deepEqual(worker.storageData.get(key), data);
  assert.equal(worker.storageData.get(tray)[0].id, 'reserved');
  assert.equal(worker.storageData.get('vaxlink_hud_hidden_v1'), true);
  assert.equal(
    worker.storageData.get('vaxlink_recent_activity_enabled'),
    false
  );
  assert.equal(
    worker.storageData.get('vaxlink_serial_scanner_profile_v1'),
    'scanner'
  );
});

test('forgetting scanners preserves reserved doses and reports any remaining permissions', async () => {
  const tray = [{ id: 'reserved', dose_reservations: [{ token: 'active' }] }];
  const held = [{ captureId: 'held' }];
  const warning = 'Could not remove all scanner permissions.';
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    storage: {
      multiple_inject_queue_v1: tray,
      vaxlink_pending_scan_inbox_v1: held,
      vaxlink_serial_scanner_profile_v1: 'sample-profile'
    },
    runtimeSendMessage(message, reply) {
      reply({
        success: true,
        ...(message.action === 'scannerDaemon.forgetAll' && {
          permissionWarning: warning
        })
      });
    }
  });
  const result = await resetSections(worker, ['scanner']);
  assert.equal(result.success, true);
  assert.equal(result.warning, warning);
  assert.equal(
    worker.storageData.has('vaxlink_serial_scanner_profile_v1'),
    false
  );
  assert.deepEqual(worker.storageData.get('multiple_inject_queue_v1'), tray);
  assert.deepEqual(
    worker.storageData.get('vaxlink_pending_scan_inbox_v1'),
    held
  );
});

test('empty trays invalidates a pending popup entry and restore receipts while keeping Recent Scans', async () => {
  const savedAt = Date.now();
  const key = 'inventory_scan_batch_v1';
  const recent = 'vaxlink_recent_chart_lots_v1';
  const skipped = 'vaxlink_skipped_dose_history_v1';
  const receipts = 'vaxlink_verified_tray_deductions_v1';
  const rows = [{ id: 'sample' }];
  const sessionStorage = new Map([[recent, rows]]);
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: { [key]: rows, [skipped]: rows, [receipts]: rows }
  });
  assert.equal((await resetSections(worker, ['trays'])).success, true);
  for (const cleared of [key, receipts, 'multiple_inject_queue_v1'])
    assert.equal(worker.storageData.get(cleared).length, 0);
  assert.deepEqual(sessionStorage.get(recent), rows);
  assert.deepEqual(worker.storageData.get(skipped), rows);
  const add = (startedAt) =>
    worker.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: key,
        operation: 'add',
        payload: { startedAt, records: [{ id: 'added', lot: 'SAMPLE' }] }
      },
      popupSender
    );
  assert.equal((await add(savedAt)).success, false);
  assert.equal(
    (await add(worker.storageData.get('vaxlink_tray_reset_at_v1') + 1)).success,
    true
  );
});

test('clearing counts keeps workstation identity and drops late observations from the old counts', async () => {
  const worker = createBackgroundHarness(makeTestNvcBundle());
  const key = 'vaxlink_analytics_v1';
  const log = (startedAt) =>
    worker.sendMessage(
      {
        action: 'logAnalyticsEvent',
        eventType: 'popup_open',
        payload: { startedAt }
      },
      popupSender
    );
  await log(Date.now());
  const before = worker.storageData.get(key);
  assert.ok(Object.keys(before.days).length);
  assert.equal((await resetSections(worker, ['analytics'])).success, true);
  const after = worker.storageData.get(key);
  assert.equal(after.deviceId, before.deviceId);
  assert.equal(after.firstSeenAt, before.firstSeenAt);
  assert.equal(after.resetAt, before.resetAt);
  await log(after.countsResetAt - 1);
  assert.equal(Object.keys(worker.storageData.get(key).days).length, 0);
  await log(after.countsResetAt + 1);
  assert.equal(Object.keys(worker.storageData.get(key).days).length, 1);
});

test('clearing Recent Scans allows a concurrent manual tray save to finish', async () => {
  const reading = Promise.withResolvers();
  const key = 'inventory_scan_batch_v1';
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    delayStorageGet(keys, reply) {
      if (keys.length !== 1 || keys[0] !== key) return false;
      reading.resolve(reply);
      return true;
    }
  });
  const adding = worker.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: key,
      operation: 'add',
      payload: {
        startedAt: Date.now(),
        records: [{ id: 'sample', lot: 'SAMPLE' }]
      }
    },
    popupSender
  );
  const resume = await reading.promise;
  const clearing = resetSections(worker, ['recent']);
  resume();
  assert.equal((await adding).success, true);
  assert.equal((await clearing).success, true);
  assert.equal(worker.storageData.get(key)[0].lot, 'SAMPLE');
});
