import assert from 'node:assert/strict';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

const analyticsKey = 'vaxlink_analytics_v1';
const trayKey = 'multiple_inject_queue_v1';
const scannerProfileKey = 'vaxlink_serial_scanner_profile_v1';
const scannerEnabledKey = 'vaxlink_scanner_daemon_enabled_v1';
const grantCleanupKey = 'vaxlink_legacy_scanner_grants_pending';

test('the 1.x update clears local storage before reads or scanner startup', async () => {
  const clear = Promise.withResolvers();
  const forgetting = Promise.withResolvers();
  const forget = Promise.withResolvers();
  const scannerCommands = [];
  const databases = new Set(['vaxlink_inventory_ops_v2', 'unrelated']);
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    beforeStorageClear: () => clear.promise,
    indexedDatabases: databases,
    runtimeSendMessage(request, reply) {
      scannerCommands.push(request.action);
      if (request.action === 'scannerDaemon.forgetAll') {
        forgetting.resolve();
        void forget.promise.then(reply);
      } else queueMicrotask(() => reply?.({ success: true }));
    },
    storage: {
      [analyticsKey]: {
        deviceId: 'old-device',
        days: { '2026-04-01': {} },
        recentEvents: []
      },
      [trayKey]: [{ id: 'old-dose' }],
      inventory_scan_batch_v1: [{ id: 'old-inventory' }],
      vaxlink_pending_scan_inbox_v1: [{ id: 'old-hold' }],
      vaxlink_popup_mode_v1: 'inventory',
      [scannerProfileKey]: 'generic-usb-cdc',
      [scannerEnabledKey]: true,
      vaxlink_scanner_status_snapshot_v1: { state: 'connected' }
    }
  });
  worker.install({ reason: 'update', previousVersion: '1.1.5' });
  let ready = false;
  const readiness = worker
    .sendMessage({ action: 'waitForVaxLinkStorage' }, popupSender)
    .then((response) => {
      ready = true;
      return response;
    });
  const report = worker.sendMessage({ action: 'getAnalyticsExport' });
  const scanner = worker.sendMessage({ action: 'scannerDaemon.getStatus' });
  await setImmediate();
  assert.equal(ready, false);
  assert.equal(worker.getBadgeText(), '');
  assert.equal(worker.alarms.length, 0);
  assert.equal(worker.offscreenCreations.length, 0);
  clear.resolve();
  await forgetting.promise;
  assert.equal(ready, false);
  forget.resolve({ success: true });

  assert.equal((await readiness).success, true);
  const { data } = await report;
  assert.notEqual(data.deviceId, 'old-device');
  assert.equal(data.days['2026-04-01'], undefined);
  assert.equal((await scanner).status.state, 'never_configured');
  assert.equal(worker.storageData.has(trayKey), false);
  assert.equal(worker.storageData.has('inventory_scan_batch_v1'), false);
  assert.equal(worker.storageData.has('vaxlink_pending_scan_inbox_v1'), false);
  assert.equal(worker.storageData.has('vaxlink_popup_mode_v1'), false);
  assert.equal(worker.storageData.has('nvc_bundle_override'), false);
  assert.equal(worker.offscreenCreations.length, 1);
  assert.equal(scannerCommands.includes('scannerDaemon.connectGranted'), false);
  assert.equal(worker.storageData.has(scannerProfileKey), false);
  assert.equal(worker.storageData.has(scannerEnabledKey), false);
  assert.equal(worker.storageData.has(grantCleanupKey), false);
  assert.deepEqual([...databases], ['unrelated']);
});

test('a failed grant cleanup retries at browser startup without pairing', async () => {
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    storage: {
      [scannerProfileKey]: 'generic-usb-cdc',
      [scannerEnabledKey]: true
    },
    runtimeSendMessage(request, reply) {
      assert.notEqual(request.action, 'scannerDaemon.connectGranted');
      queueMicrotask(() =>
        reply?.({
          success: false,
          error: 'Scanner host failed to forget ports'
        })
      );
    }
  });
  worker.install({ reason: 'update', previousVersion: '1.1.5' });
  const ready = { action: 'waitForVaxLinkStorage' };
  assert.equal((await worker.sendMessage(ready, popupSender)).success, true);
  assert.equal(worker.storageData.get(grantCleanupKey), true);
  assert.equal(worker.storageData.get(scannerEnabledKey), undefined);
  assert.equal(worker.storageData.get(scannerProfileKey), undefined);

  const scannerCommands = [];
  const restarted = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    storage: Object.fromEntries(worker.storageData),
    runtimeSendMessage(request, reply) {
      if (request.target === 'scannerDaemon')
        scannerCommands.push(request.action);
      queueMicrotask(() => reply?.({ success: true }));
    }
  });
  restarted.startup();
  assert.equal((await restarted.sendMessage(ready, popupSender)).success, true);
  assert.equal(restarted.storageData.has(grantCleanupKey), false);
  assert.deepEqual(scannerCommands, ['scannerDaemon.forgetAll']);
});

test('an explicit new scanner selection supersedes the upgrade retry', async () => {
  const scannerCommands = [];
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    storage: {
      [grantCleanupKey]: true,
      [scannerProfileKey]: 'generic-usb-cdc'
    },
    runtimeSendMessage(request, reply) {
      scannerCommands.push(request.action);
      queueMicrotask(() => reply?.({ success: true }));
    }
  });
  worker.startup();
  const response = await worker.sendMessage(
    { action: 'waitForVaxLinkStorage' },
    popupSender
  );
  assert.equal(response.success, true);
  assert.equal(worker.storageData.has(grantCleanupKey), false);
  assert.equal(worker.storageData.get(scannerProfileKey), 'generic-usb-cdc');
  assert.equal(scannerCommands.includes('scannerDaemon.forgetAll'), false);
});

test('updates between 2.0 release candidates retain data', async () => {
  const databases = new Set(['vaxlink_inventory_ops_v2']);
  const rows = [{ id: 'current-dose' }];
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    indexedDatabases: databases,
    storage: {
      [analyticsKey]: {
        deviceId: 'current-device',
        firstSeenAt: '2026-04-01T12:00:00Z',
        days: { '2026-04-01': { eventCount: 2 } }
      },
      [trayKey]: rows
    }
  });
  worker.install({ reason: 'update', previousVersion: '2.0.0.5' });
  const { summary } = await worker.sendMessage({
    action: 'getAnalyticsSummary'
  });
  assert.equal(summary.deviceId, 'current-device');
  assert.equal(summary.daysTracked, 1);
  assert.deepEqual(worker.storageData.get(trayKey), rows);
  assert.equal(worker.getBadgeText(), '1');
  assert.deepEqual([...databases], []);
});

test('an older candidate store with 1.x analytics starts a new history', async () => {
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    manifestVersion: '2.0.0.6',
    storage: {
      [analyticsKey]: {
        deviceId: 'mixed-device',
        firstSeenAt: '2026-04-01T12:00:00Z',
        days: { '2026-04-01': { eventCount: 2 } },
        recentEvents: []
      }
    }
  });
  worker.install({ reason: 'update', previousVersion: '2.0.0.5' });
  const { summary } = await worker.sendMessage({
    action: 'getAnalyticsSummary'
  });
  assert.notEqual(summary.deviceId, 'mixed-device');
  assert.equal(summary.daysTracked, 0);
  const stored = worker.storageData.get(analyticsKey);
  assert.equal(stored.deviceId, summary.deviceId);
  assert.equal(Object.hasOwn(stored, 'recentEvents'), false);
});
