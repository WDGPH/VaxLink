import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

test('only a confirmed popup request can clear activity, after reserved doses are reviewed', async () => {
  const tray = 'multiple_inject_queue_v1';
  const rows = [{ id: 'in-use', dose_reservations: [{ token: 'reserved' }] }];
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { [tray]: rows }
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
