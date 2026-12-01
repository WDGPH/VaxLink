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
