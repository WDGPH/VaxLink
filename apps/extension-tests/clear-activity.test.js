import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

test('only a confirmed popup request can clear activity, after reserved doses are reviewed', async () => {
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
  assert.match(response.error, /reserved dose/);
  assert.deepEqual(worker.storageData.get(tray), rows);
  assert.equal(worker.storageData.get(workflow), 'inventory');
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
        vaxlink_administered_datetime_autofill_v1: false,
        vaxlink_reason_consent_autofill_v1: false,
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
      'vaxlink_administered_datetime_autofill_v1',
      'vaxlink_reason_consent_autofill_v1',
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
