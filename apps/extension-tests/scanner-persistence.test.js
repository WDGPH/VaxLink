import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

const pending = 'vaxlink_pending_scan_inbox_v1';
const scan = (rawText) => ({
  rawText,
  source: 'web-serial',
  capturedAt: '2026-07-28T12:00:00.000Z'
});
const captured = (harness, rawText) =>
  harness.captureScannerScan(scan(rawText));
const warningKey = 'vaxlink_scanner_capture_error_v1';
const warningChart = {
  id: 18,
  active: true,
  url: 'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/test'
};
const warningSender = {
  id: 'vaxlink-test',
  frameId: 0,
  url: warningChart.url,
  tab: warningChart
};
const getWarning = (worker) =>
  worker.sendMessage({ action: 'getScannerCaptureWarning' }, warningSender);
const dismissWarning = (worker, warningId, sender = warningSender) =>
  worker.sendMessage(
    { action: 'acknowledgeScannerCaptureError', warningId },
    sender
  );

test('concurrent pending writes are serialized, including delayed saves', async () => {
  let release;
  let started;
  const startedPromise = new Promise((resolve) => {
    started = resolve;
  });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single' },
    delayStorageSet(values, resume) {
      if (!(pending in values) || release) return false;
      release = resume;
      started();
      return true;
    }
  });
  const first = captured(harness, 'first');
  await startedPromise;
  const second = captured(harness, 'second');
  release();
  assert.equal((await first).success, true);
  assert.equal((await second).success, true);
  assert.deepEqual(
    Array.from(harness.storageData.get(pending), (row) => row.rawText),
    ['first', 'second']
  );
});

test('reset clears an in-flight physical scan and keeps the next scan', async () => {
  let releaseFirstSave;
  let startFirstSave;
  const firstSave = new Promise((resolve) => (startFirstSave = resolve));
  let resetStarted = false;
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    tabs: [
      {
        id: 1,
        windowId: 1,
        active: false,
        url: 'https://panorama.prod.ehealthontario.ca/phsdsm/ImmsWeb/pages/recordImms/recordImms.xhtml'
      }
    ],
    tabResponse: { supported: true, contextToken: 'new-chart' },
    delayStorageSet(values, resume) {
      if (!(pending in values) || releaseFirstSave) return false;
      releaseFirstSave = resume;
      startFirstSave();
      return true;
    },
    onDeleteDatabase() {
      resetStarted = true;
    }
  });
  const first = captured(harness, 'before reset');
  await firstSave;
  const reset = harness.sendMessage(
    { action: 'clearLocalActivity', confirmed: true },
    popupSender
  );
  const receivedAt = '2026-07-28T12:05:00.000Z';
  const second = harness.captureScannerScan({
    ...scan('during reset'),
    capturedAt: receivedAt
  });
  harness.setIdleState('active');
  harness.activateTab(1);
  await Promise.resolve();
  assert.equal(resetStarted, false);
  releaseFirstSave();

  assert.equal((await first).success, true);
  assert.equal((await reset).success, true);
  assert.equal((await second).success, true);
  assert.deepEqual(
    harness.tabMessages.filter(({ message }) =>
      ['vaxlinkScanCaptured', 'vaxlinkGridScanCaptured'].includes(
        message.action
      )
    ),
    []
  );
  assert.deepEqual(
    Array.from(harness.storageData.get(pending), (row) => [
      row.rawText,
      row.capturedAt,
      row.reviewState,
      row.intendedTabId
    ]),
    [['during reset', receivedAt, 'inactive_chart', undefined]]
  );
  assert.equal((await captured(harness, 'after reset')).success, true);
  assert.ok(
    harness.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    )
  );
});

test('reset forgets scanner grants and clears any setup test owner', async () => {
  const keys = [
    'vaxlink_serial_scanner_profile_v1',
    'vaxlink_serial_scanner_port_info_v1',
    'vaxlink_scanner_daemon_enabled_v1',
    'vaxlink_scanner_status_snapshot_v1'
  ];
  const owner = 'vaxlink_scanner_test_owner_v1';
  const sessionStorage = new Map([[owner, 4]]);
  const requests = [];
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage,
    storage: {
      [keys[0]]: 'zebra-ds8178-ssi-live',
      [keys[1]]: { usbVendorId: 0x05e0 },
      [keys[2]]: true,
      [keys[3]]: { state: 'connected', captureCount: 7 }
    },
    runtimeSendMessage(message, callback) {
      requests.push(message.action);
      queueMicrotask(() => callback({ success: true }));
    }
  });
  const reset = await harness.sendMessage(
    { action: 'clearLocalActivity', confirmed: true },
    popupSender
  );
  assert.equal(reset.success, true);
  assert.ok(requests.includes('scannerDaemon.forgetAll'));
  assert.ok(keys.every((key) => !harness.storageData.has(key)));
  assert.equal(sessionStorage.has(owner), false);

  await harness.sendMessage(
    { action: 'scannerDaemon.endTest' },
    {
      id: 'vaxlink-test',
      url: 'chrome-extension://vaxlink-test/scanner-pairing.html',
      tab: { id: 4 }
    }
  );
  assert.ok(!requests.includes('scannerDaemon.connectGranted'));
  await harness.sendMessage({
    target: 'scannerDaemonBackground',
    action: 'scannerDaemon.statusUpdate',
    status: { state: 'connected', captureCount: 8 }
  });
  assert.ok(keys.every((key) => !harness.storageData.has(key)));
  const { status } = await harness.sendMessage({
    action: 'scannerDaemon.getStatus'
  });
  assert.equal(status.state, 'never_configured');
  assert.equal(status.captureCount, 0);
});

test('pairing cannot configure a scanner while a full clear is forgetting ports', async () => {
  const forgetting = Promise.withResolvers();
  const forgotten = Promise.withResolvers();
  let discardedStatus;
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    runtimeSendMessage(message, reply) {
      if (message.action === 'scannerDaemon.forgetAll') {
        forgetting.resolve();
        void forgotten.promise.then(() => reply({ success: true }));
      } else {
        if (message.configurationCleared) discardedStatus = message;
        reply({ success: true });
      }
    }
  });
  const reset = harness.sendMessage(
    { action: 'clearLocalActivity', confirmed: true },
    popupSender
  );
  await forgetting.promise;
  const selected = await harness.sendMessage(
    {
      action: 'scannerDaemon.select',
      profileId: 'zebra-ds8178-usb-cdc',
      preferredPortInfo: { usbVendorId: 1504, usbProductId: 1 }
    },
    {
      id: 'vaxlink-test',
      url: 'chrome-extension://vaxlink-test/scanner-pairing.html'
    }
  );
  assert.equal(selected.success, false);
  assert.match(selected.error, /being cleared/);
  forgotten.resolve();
  assert.equal((await reset).success, true);
  assert.equal(discardedStatus.status.state, 'never_configured');
});

test('pending capacity and failed writes preserve existing records', async () => {
  const old = Array.from({ length: 250 }, (_, i) => scan(String(i)));
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single', [pending]: old }
  });
  const full = await captured(harness, 'new');
  assert.equal(full.success, false);
  assert.match(full.error, /full/i);
  assert.equal(harness.storageData.get(pending), old);
  const failing = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single', [pending]: [scan('old')] },
    failStorageSet: (values) => pending in values
  });
  assert.equal((await captured(failing, 'new')).success, false);
  assert.equal(failing.storageData.get(pending).length, 1);
  const tooLarge = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single' }
  });
  assert.equal(
    (await captured(tooLarge, 'x'.repeat(1024 * 1024))).success,
    false
  );
  assert.equal(tooLarge.storageData.has(pending), false);
});

test('analytics failure does not report a persisted scan as failed', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { vaxlink_workflow_mode_v1: 'multiple' },
    failStorageSet: (values) => 'vaxlink_analytics_v1' in values
  });
  const response = await captured(
    harness,
    '01001234567890121727123110LOCKLOT1'
  );
  assert.equal(response.success, true);
  assert.equal(response.queued, true);
  assert.equal(harness.storageData.get('multiple_inject_queue_v1').length, 1);
});

test('duplicate queue capture is reported without another saved event', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { vaxlink_workflow_mode_v1: 'multiple' }
  });
  const first = await captured(harness, '01001234567890121727123110LOCKLOT1');
  const second = await captured(harness, '01001234567890121727123110LOCKLOT1');
  assert.equal(first.queued, true);
  assert.equal(second.queued, false);
  assert.equal(second.duplicate_ignored, true);
  assert.equal(harness.storageData.get('multiple_inject_queue_v1').length, 1);
});

test('a full scanner issues list still allows a valid locked scan to reach the tray', async () => {
  const old = Array.from({ length: 250 }, (_, i) => scan(String(i)));
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single', [pending]: old }
  });
  const valid = await captured(harness, '01099990000000081727123110TEST');
  assert.equal(valid.queuedToWorkflow, true);
  assert.equal(harness.storageData.get('multiple_inject_queue_v1').length, 1);
  assert.equal(harness.storageData.get(pending), old);
});

test('warning badge survives queue updates and failed acknowledgement', async () => {
  let failAck = true;
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    tabs: [warningChart],
    storage: { vaxlink_workflow_mode_v1: 'single' },
    failStorageSet: (values) =>
      values.vaxlink_scanner_capture_error_v1 === false && failAck
  });
  assert.equal(
    (await captured(harness, 'x'.repeat(1024 * 1024))).success,
    false
  );
  assert.equal(harness.getBadgeText(), '!');
  await harness.appendQueueRecord('multiple_inject_queue_v1', {
    id: 'queue-1'
  });
  assert.equal(harness.getBadgeText(), '!');
  const { warningId } = await getWarning(harness);
  assert.ok(warningId);
  assert.equal((await dismissWarning(harness, warningId)).success, false);
  assert.equal(harness.getBadgeText(), '!');
  failAck = false;
  assert.equal((await dismissWarning(harness, warningId)).success, true);
  assert.equal(harness.getBadgeText(), '1');
});

test('a new capture failure during acknowledgement keeps the warning', async () => {
  let release;
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    idleState: 'locked',
    tabs: [warningChart],
    storage: { vaxlink_workflow_mode_v1: 'single' },
    delayStorageSet(values, resume) {
      if (values.vaxlink_scanner_capture_error_v1 !== false || release)
        return false;
      release = resume;
      started();
      return true;
    }
  });
  await captured(harness, 'x'.repeat(1024 * 1024));
  const { warningId } = await getWarning(harness);
  const ack = dismissWarning(harness, warningId);
  await waiting;
  await captured(harness, 'x'.repeat(1024 * 1024));
  release();
  const result = await ack;
  assert.equal(result.captureError, true);
  assert.notEqual(result.warningId, warningId);
  assert.equal(harness.getBadgeText(), '!');
  const status = await harness.sendMessage({
    action: 'scannerDaemon.getStatus'
  });
  assert.equal(status.captureError, true);
});

test('capture warnings require a stored warning ID', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    tabs: [warningChart],
    storage: { [warningKey]: true }
  });
  assert.equal((await getWarning(harness)).warningId, null);
  assert.notEqual(harness.getBadgeText(), '!');
  assert.equal((await dismissWarning(harness, true)).success, false);
});

test('only the active chart can acknowledge a warning, and an old close cannot dismiss a newer warning', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    tabs: [warningChart],
    storage: { [warningKey]: 'first-warning' }
  });
  const { warningId } = await getWarning(harness);
  assert.equal(warningId, 'first-warning');
  assert.equal(
    (await dismissWarning(harness, warningId, popupSender)).success,
    false
  );
  assert.equal(
    (
      await dismissWarning(harness, warningId, {
        ...warningSender,
        tab: { ...warningChart, id: 19 }
      })
    ).success,
    false
  );
  assert.equal(
    await harness.context
      .recordCaptureWarning()
      .then(() => harness.getBadgeText()),
    '!'
  );
  const current = await getWarning(harness);
  assert.notEqual(current.warningId, warningId);
  assert.equal(
    (await dismissWarning(harness, warningId)).warningId,
    current.warningId
  );
  assert.equal(harness.getBadgeText(), '!');

  const restarted = createBackgroundHarness(makeTestNvcBundle(), {
    tabs: [warningChart],
    storage: { [warningKey]: harness.storageData.get(warningKey) }
  });
  assert.equal((await getWarning(restarted)).warningId, current.warningId);
  assert.equal(
    (await dismissWarning(restarted, current.warningId)).warningId,
    null
  );
});

test('unreadable and lotless captures never enter the Immunization tray', async () => {
  for (const idleState of ['active', 'locked']) {
    const harness = createBackgroundHarness(null, {
      idleState,
      storage: { vaxlink_workflow_mode_v1: 'multiple' }
    });
    const scans = ['036000291452', '(01)00036000291452', 'not a barcode'];
    for (const barcode of scans) {
      const response = await captured(harness, barcode);
      if (idleState === 'active')
        assert.equal(
          response.response?.status,
          barcode === 'not a barcode' ? 'parse_error' : 'missing_lot'
        );
      assert.equal(response.queuedToWorkflow, false);
    }
    assert.equal(harness.storageData.has('multiple_inject_queue_v1'), false);
    assert.deepEqual(
      Array.from(
        harness.storageData.get(pending) || [],
        ({ rawText }) => rawText
      ),
      idleState === 'locked' ? scans : []
    );
  }
});

test('an expired scanner capture stays out of Immunization but Inventory can retain the stock', async () => {
  const expired = '01001234567890121700010110TRAINING';
  for (const idleState of ['active', 'locked']) {
    const harness = createBackgroundHarness(null, {
      idleState,
      storage: { vaxlink_workflow_mode_v1: 'multiple' }
    });
    const rejected = await captured(harness, expired);
    if (idleState === 'active')
      assert.equal(rejected.response?.status, 'expired');
    assert.equal(rejected.queuedToWorkflow, false);
    assert.equal(harness.storageData.has('multiple_inject_queue_v1'), false);
    assert.equal(
      harness.storageData.get(pending)?.[0].rawText,
      idleState === 'locked' ? expired : undefined
    );
    if (idleState === 'locked') continue;
    harness.storageData.set('vaxlink_workflow_mode_v1', 'inventory');
    assert.equal((await captured(harness, expired)).queued, true);
    const [stock] = harness.storageData.get('inventory_scan_batch_v1');
    assert.equal(stock.expiry_flag, 'expired');
    assert.equal(stock.raw_barcode, expired);
  }
});
test('a held lot-only scan retains its resolved product and the catalogue expiry that blocked it', async () => {
  const bundle = makeTestNvcBundle('TRAINING');
  bundle.entry[1].resource.concept[0].property.push({
    code: 'expiryDate',
    valueDateTime: '2001-01-31'
  });
  const harness = createBackgroundHarness(bundle, {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'multiple' }
  });
  await captured(harness, '10TRAINING');
  const [held] = harness.storageData.get(pending);
  assert.equal(held.reviewState, 'expired');
  assert.equal(held.expiryAtCapture, '2001-01-31');
  assert.equal(held.vaccine.tradename, 'Test vaccine');
});

test('the tray keeps capture order when a scan finishes processing later', async () => {
  const harness = createBackgroundHarness(makeTestNvcBundle());
  await harness.captureScannerScan({
    rawText: '10SECOND',
    capturedAt: '2026-07-28T12:00:01Z'
  });
  await harness.captureScannerScan({
    rawText: '10FIRST',
    capturedAt: '2026-07-28T12:00:00Z'
  });
  assert.deepEqual(
    Array.from(
      harness.storageData.get('multiple_inject_queue_v1'),
      (item) => item.lot
    ),
    ['FIRST', 'SECOND']
  );
});
