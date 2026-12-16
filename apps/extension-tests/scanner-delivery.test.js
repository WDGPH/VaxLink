import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addTestGtin,
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';
import {
  LIVE_SSI_PROFILE_ID,
  LONG_RANGE_PROFILE_ID
} from '../extension/scanner/scanner-daemon-shared.js';

const inbox = 'vaxlink_pending_scan_inbox_v1';
const workflowKey = 'vaxlink_workflow_mode_v1';
const immunizationTray = 'multiple_inject_queue_v1';
const inventoryTray = 'inventory_scan_batch_v1';
const tab = {
  id: 44,
  active: true,
  url: 'https://panorama.prod.ehealthontario.ca/phsdsm/ImmsWeb/pages/recordImms/recordImms.xhtml'
};
const otherTab = { id: 45, active: false, url: 'https://example.test/work' };
const popup = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/popup.html'
};
const chart = {
  id: 'vaxlink-test',
  tab,
  frameId: 0,
  url: tab.url,
  documentId: 'original-document'
};
const row = (rawText) => ({
  rawText,
  source: 'web-serial',
  capturedAt: '2026-07-28T12:00:00.000Z'
});
const capture = (h, rawText) => h.captureScannerScan(row(rawText));
const heldAction = (operation, scans, destination) => ({
  action: 'actOnHeldScannerScans',
  operation,
  scans,
  destination
});
const captureLongRange = (h, rawText, capturedAt = row(rawText).capturedAt) =>
  h.captureScannerScan({
    ...row(rawText),
    capturedAt,
    device: { profileId: LONG_RANGE_PROFILE_ID }
  });
const options = (extra = {}) => ({
  tabs: [tab],
  storage: { vaxlink_workflow_mode_v1: 'single' },
  tabResponse: {
    supported: true,
    contextToken: 'document-1',
    accepted: true,
    success: true,
    status: 'missing_lot'
  },
  ...extra
});
const harness = (extra, bundle = makeTestNvcBundle()) =>
  createBackgroundHarness(bundle, options(extra));

function gate() {
  let release;
  let start;
  return {
    started: new Promise((resolve) => {
      start = resolve;
    }),
    hold(resume) {
      release = resume;
      start();
    },
    release() {
      release();
    }
  };
}

test('single capture is saved before delivery and binds delivery to the captured context', async () => {
  const save = gate();
  let held = false;
  const h = harness({
    delayStorageSet(values, resume) {
      if (inbox in values && !held) {
        held = true;
        save.hold(resume);
        return true;
      }
      return false;
    }
  });
  const result = capture(h, 'first');
  await save.started;
  assert.equal(
    h.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ),
    false
  );
  save.release();
  await result;
  assert.deepEqual(
    h.tabMessages.map(({ message }) => message.action),
    ['getPanoramaIntegration', 'vaxlinkScanCaptured']
  );
  assert.equal(h.tabMessages[1].tabId, tab.id);
  assert.equal(h.tabMessages[1].message.contextToken, 'document-1');
  assert.ok(h.tabMessages[1].message.scannerRoute.startBy > Date.now());
  assert.equal(h.storageData.get(inbox).length, 0);
});

test('a confirmed Single catalogue miss follows the active held capture until dismissal', async () => {
  const h = harness({
    tabResponse: {
      supported: true,
      contextToken: 'document-1',
      accepted: false,
      status: 'unknown_agent',
      missingCatalogueVersion: '1.138'
    }
  });
  await capture(h, '10UNLISTED');
  const [scan] = h.storageData.get(inbox);
  assert.equal(scan.reviewState, 'unknown_agent');
  assert.equal(scan.missing_catalogue_version, '1.138');
  assert.equal(h.storageData.has(immunizationTray), false);
  const result = await h.sendMessage(
    {
      action: 'dismissHeldCatalogueNotice',
      id: scan.captureId
    },
    popup
  );
  assert.equal(result.success, true);
  const [dismissed] = h.storageData.get(inbox);
  assert.equal(dismissed.catalogue_notice_dismissed, true);
  assert.equal(dismissed.reviewState, 'unknown_agent');
});

test('a held contradiction survives re-use even when the raw lot resolves by itself', async () => {
  const h = harness({
    tabResponse: {
      supported: true,
      contextToken: 'document-1',
      accepted: true,
      status: 'product_review',
      vaccine: {
        tradename: 'Test vaccine',
        nvc_product_status: 'resolved',
        nvc_product_source: 'gtin',
        nvc_lot_status: 'conflict',
        nvc_concept_code: '123',
        nvc_generic_code: '456',
        nvc_lot_expiry: '2098-01-01',
        nvc_lot_matched: true
      }
    }
  });
  await capture(h, '10TESTLOT');
  const [held] = h.storageData.get(inbox);
  assert.equal(held.reviewState, 'product_review');
  assert.equal(held.vaccine.nvc_lot_status, 'conflict');
  assert.equal(held.vaccine.nvc_lot_matched, false);
  assert.equal(held.vaccine.nvc_lot_expiry, undefined);

  const moved = await h.sendMessage(
    heldAction('move', [held], 'multiple'),
    popup
  );
  assert.equal(moved.count, 1);
  const [saved] = h.storageData.get(immunizationTray);
  assert.equal(saved.raw_barcode, '10TESTLOT');
  assert.equal(saved.scanned_at, held.capturedAt);
  assert.equal(saved.nvc_lot_status, 'conflict');
  assert.equal(saved.nvc_concept_code, '123');
  assert.equal(saved.nvc_lot_expiry, '');

  for (const row of [saved, { ...saved, lot: '', nvc_lot_status: 'missing' }]) {
    h.storageData.set(immunizationTray, [row]);
    const claim = await h.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: immunizationTray,
        operation: 'reserve_dose',
        payload: { id: row.id, token: crypto.randomUUID() }
      },
      chart
    );
    assert.equal(claim.success, false);
    assert.equal(
      h.storageData.get(immunizationTray)[0].dose_reservations,
      undefined
    );
  }
});

test('using a pre-resolution tray row checks its GTIN and refuses a contradictory batch before reserving it', async () => {
  const bundle = makeTestNvcBundle('LEGACYLOT');
  const products = bundle.entry[0].resource.compose.include[0].concept;
  const gtin = '00012345600012';
  const other = { code: 'trade-2', display: 'Other vaccine' };
  products.push(other);
  addTestGtin(bundle, other, gtin, '00000002');
  const legacy = {
    id: 'sample-legacy',
    lot: 'LEGACYLOT',
    gtin,
    tradename: 'Test vaccine',
    nvc_lot_matched: true,
    raw_barcode: '01' + gtin + '10LEGACYLOT',
    barcode_expiry: '12/31/2099',
    scanned_at: '2026-04-01T15:01:02Z',
    nvc_lot_expiry: '2098-01-01',
    dose_tracking: 'single_use',
    remaining_doses: 1
  };
  const h = createBackgroundHarness(
    bundle,
    options({ storage: { [immunizationTray]: [legacy] } })
  );
  const result = await h.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: immunizationTray,
      operation: 'reserve_dose',
      payload: { id: legacy.id, token: crypto.randomUUID() }
    },
    chart
  );
  assert.equal(result.success, false);
  const [saved] = h.storageData.get(immunizationTray);
  assert.equal(saved.nvc_lot_status, 'conflict');
  assert.equal(saved.nvc_lot_matched, false);
  assert.ok(!saved.nvc_lot_expiry && !saved.dose_reservations);
  for (const field of [
    'id',
    'scanned_at',
    'raw_barcode',
    'barcode_expiry',
    'remaining_doses'
  ])
    assert.equal(saved[field], legacy[field]);
});

test('verified product-only tray doses keep their presentation when reused from Recent', async () => {
  const sessionStorage = new Map();
  const stored = {
    id: 'known-product',
    scanned_at: '2026-07-28T12:00:00.000Z',
    lot: 'UNLISTED',
    barcode_expiry: '',
    inventory_expiry: '',
    tradename: 'Training vaccine',
    strength: '5',
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'missing',
    nvc_concept_code: '123',
    nvc_generic_code: '456',
    dose_tracking: 'single_use'
  };
  const h = harness({
    sessionStorage,
    storage: { [immunizationTray]: [stored] }
  });
  const token = crypto.randomUUID();
  const mutate = (operation, id, sender = chart) =>
    h.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: immunizationTray,
        operation,
        payload: { id, token, confirmed: true }
      },
      sender
    );
  assert.equal((await mutate('reserve_dose', stored.id)).reserved, true);
  assert.equal((await mutate('consume', stored.id)).success, true);
  const [recent] = sessionStorage.get('vaxlink_recent_chart_lots_v1');
  const { record } = await mutate('add_from_history', recent.id, popup);
  assert.equal(record.nvc_lot_matched, false);
  assert.equal(record.nvc_lot_status, 'missing');
  assert.equal(record.nvc_concept_code, '123');
  assert.equal(record.nvc_generic_code, '456');
  assert.equal(record.strength, '5');
  assert.equal(record.scanned_at, stored.scanned_at);
  assert.equal(record.barcode_expiry, '');
  assert.equal(record.expiry_flag, 'unknown');
});

test('unacknowledged chart attempts retain their scan', async () => {
  for (const tabResponse of [
    { supported: true, contextToken: 'document-1', success: true },
    { supported: true, contextToken: 'document-1', accepted: true }
  ]) {
    const h = harness({ tabResponse });
    await capture(h, 'held');
    assert.equal(h.storageData.get(inbox)[0].rawText, 'held');
  }
});

test('disabled, unidentified and unready forms save to the Immunization tray', async () => {
  for (const overrides of [
    { tabs: [] },
    { storage: { vaxlink_single_scan_autofill_v1: false } },
    { tabResponse: { supported: false } },
    {
      tabResponse: {
        supported: true,
        contextToken: 'document-1',
        formContext: { kind: 'provider_single', ready: false }
      }
    }
  ]) {
    const h = harness(overrides);
    const result = await capture(h, '(10)TESTLOT');
    assert.equal(result.workflow, 'immunization');
    assert.equal(result.queuedToWorkflow, true);
    assert.equal(h.storageData.get('multiple_inject_queue_v1').length, 1);
    assert.equal(h.storageData.has(inbox), false);
    assert.ok(
      h.tabMessages.every(
        ({ message }) => message.action !== 'vaxlinkScanCaptured'
      )
    );
  }
});

test('a grid receives only the new saved row when automatic grid entry is enabled', async () => {
  for (const enabled of [false, true]) {
    const key = 'multiple_inject_queue_v1';
    const h = harness({
      storage: {
        [key]: [{ id: 'older', lot: 'OLDLOT' }],
        vaxlink_grid_scan_autofill_v1: enabled
      },
      tabResponse: {
        supported: true,
        contextToken: 'grid-document',
        formContext: { kind: 'multiple_grid', ready: true },
        status: 'grid_added'
      }
    });
    const result = await capture(h, '(10)TESTLOT');
    const rows = h.storageData.get(key);
    const writes = h.tabMessages.filter(
      ({ message }) => message.action === 'vaxlinkGridScanCaptured'
    );
    assert.equal(rows.length, 2);
    assert.equal(result.queuedToWorkflow, true);
    assert.equal(result.routed, enabled);
    assert.equal(writes.length, Number(enabled));
    if (enabled) assert.equal(writes[0].message.recordId, rows[1].id);
  }
});

test('a conflicting grid scan shows chart feedback and stays in the tray without filling a row', async () => {
  const bundle = makeTestNvcBundle('CONFLICT');
  const other = { code: 'trade-2', display: 'Other vaccine' };
  bundle.entry[0].resource.compose.include[0].concept.push(other);
  addTestGtin(bundle, other, '00012345600012', '00000002');
  const feedback = Promise.withResolvers();
  const h = harness(
    {
      tabResponse: {
        supported: true,
        ready: true,
        contextToken: 'grid-document',
        formContext: { kind: 'multiple_grid', ready: true }
      },
      delayTabMessage(_tabId, message) {
        if (message.action === 'showScannerBarcodeFeedback') feedback.resolve();
        return false;
      }
    },
    bundle
  );
  const result = await capture(h, '010001234560001210CONFLICT');
  await feedback.promise;
  assert.equal(result.routed, false);
  const [saved] = h.storageData.get(immunizationTray);
  assert.equal(saved.nvc_lot_status, 'conflict');
  const messages = h.tabMessages.map(({ message }) => message);
  assert.ok(
    messages.some(
      ({ feedback }) =>
        feedback?.status === 'product_review' && feedback.recordId === saved.id
    )
  );
  assert.ok(
    !messages.some(({ action }) => action === 'vaxlinkGridScanCaptured')
  );
});

test('grid fills follow scan receipt order when the first chart probe is delayed', async () => {
  const firstProbe = gate();
  let probeCount = 0;
  let secondSaved;
  const secondInTray = new Promise((resolve) => {
    secondSaved = resolve;
  });
  const bundle = makeTestNvcBundle('FIRST');
  bundle.entry[1].resource.concept.push(
    makeTestNvcBundle('SECOND').entry[1].resource.concept[0]
  );
  const h = harness(
    {
      tabResponse: {
        supported: true,
        contextToken: 'grid-document',
        formContext: { kind: 'multiple_grid', ready: true },
        status: 'grid_added'
      },
      delayTabMessage(_tabId, message, resume) {
        if (message.action !== 'getPanoramaIntegration' || ++probeCount !== 1)
          return false;
        firstProbe.hold(resume);
        return true;
      },
      delayStorageSet(values) {
        if (values[immunizationTray]?.some((row) => row.lot === 'SECOND'))
          secondSaved();
        return false;
      }
    },
    bundle
  );
  const first = capture(h, '10FIRST');
  await firstProbe.started;
  const second = capture(h, '10SECOND');
  await secondInTray;
  firstProbe.release();
  assert.ok((await Promise.all([first, second])).every(({ routed }) => routed));
  const lots = new Map(
    Array.from(h.storageData.get(immunizationTray), ({ id, lot }) => [id, lot])
  );
  assert.deepEqual(
    h.tabMessages
      .filter(({ message }) => message.action === 'vaxlinkGridScanCaptured')
      .map(({ message }) => lots.get(message.recordId)),
    ['FIRST', 'SECOND']
  );
});

test('long-range frames bypass ready Single and Multiple forms and keep repeated scans in receipt order', async () => {
  for (const kind of ['provider_single', 'multiple_grid']) {
    const h = harness({
      tabResponse: {
        supported: true,
        contextToken: 'ready-chart',
        formContext: { kind, ready: true }
      }
    });
    const results = await Promise.all([
      captureLongRange(h, '10TESTLOT'),
      captureLongRange(h, '10TESTLOT'),
      // A clock change must not reorder frames in an upload.
      captureLongRange(h, '10OTHER', '2026-07-28T11:59:59.000Z')
    ]);
    assert.ok(results.every((result) => result.queuedToWorkflow));
    const rows = h.storageData.get(immunizationTray);
    assert.deepEqual(
      Array.from(rows, ({ lot }) => lot),
      ['TESTLOT', 'TESTLOT', 'OTHER']
    );
    assert.equal(new Set(Array.from(rows, ({ id }) => id)).size, 3);
    assert.equal(rows[2].scanned_at, '2026-07-28T11:59:59.000Z');
    assert.deepEqual(h.tabMessages, []);
  }
});

test('workflow commands select the following frames while earlier tray writes wait', async () => {
  const save = gate();
  let blocked = false;
  const h = harness({
    tabs: [],
    delayStorageSet(values, resume) {
      if (blocked || !(immunizationTray in values)) return false;
      blocked = true;
      save.hold(resume);
      return true;
    }
  });
  const first = captureLongRange(h, '10BEFORE');
  await save.started;
  const earlier = captureLongRange(h, '10EARLIER');
  const inventory = captureLongRange(h, ' VaxLink: INVENTORY ');
  const middle = captureLongRange(h, '10BETWEEN');
  const immunization = capture(h, 'VAXLINK:MULTIPLE');
  const ignored = captureLongRange(h, 'VAXLINK:UNKNOWN');
  const last = captureLongRange(h, '10AFTER');
  try {
    assert.equal((await inventory).workflow, 'inventory');
    assert.equal((await immunization).workflow, 'immunization');
    assert.equal((await ignored).commandHandled, true);
    assert.equal(h.storageData.get(workflowKey), 'immunization');
  } finally {
    save.release();
  }
  await Promise.all([first, earlier, middle, last]);
  assert.deepEqual(
    Array.from(h.storageData.get(immunizationTray), ({ lot }) => lot),
    ['BEFORE', 'EARLIER', 'AFTER']
  );
  assert.deepEqual(
    Array.from(h.storageData.get(inventoryTray), ({ lot }) => lot),
    ['BETWEEN']
  );
  assert.equal(h.storageData.has(inbox), false);
});

test('long-range rejections stay visible in held scans and expired stock stays flagged in Inventory', async () => {
  const h = harness({ tabs: [] });
  const expiredBarcode = '1720010110EXPIRED';
  const charts = await captureLongRange(h, expiredBarcode);
  assert.equal(charts.response?.status, 'expired');
  assert.equal(h.storageData.has(immunizationTray), false);

  await captureLongRange(h, 'VAXLINK:INVENTORY');
  const garbage = await captureLongRange(h, 'not a vaccine barcode');
  const noLot = await captureLongRange(h, '00123456789012');
  const inventory = await captureLongRange(h, expiredBarcode);
  assert.equal(garbage.response?.status, 'parse_error');
  assert.equal(noLot.response?.status, 'missing_lot');
  assert.equal(inventory.queuedToWorkflow, true);
  assert.equal(h.storageData.get(inventoryTray)[0].expiry_flag, 'expired');
  assert.deepEqual(
    Array.from(h.storageData.get(inbox), ({ reviewState }) => reviewState),
    ['expired', 'parse_error', 'missing_lot']
  );
});

test('product-only captures retain their Inventory identity when live, long-range or held', async () => {
  const bundle = makeTestNvcBundle();
  const gtin = '09504000059118';
  const rawBarcode = ']d201' + gtin;
  addTestGtin(
    bundle,
    bundle.entry[0].resource.compose.include[0].concept[0],
    gtin,
    '09876543'
  );
  const sounds = [];
  const h = harness(
    {
      tabs: [],
      storage: { [workflowKey]: 'inventory' },
      runtimeSendMessage(message, callback) {
        if (message.feedbackToken)
          sounds.push([message.feedbackToken, message.result]);
        callback?.({ success: true });
      }
    },
    bundle
  );
  const sendLive = (feedbackToken) =>
    h.sendMessage(
      {
        action: 'scannerScanCaptured',
        scan: {
          ...row(rawBarcode),
          device: { profileId: LIVE_SSI_PROFILE_ID }
        },
        feedbackToken
      },
      {
        id: 'vaxlink-test',
        url: 'chrome-extension://vaxlink-test/scanner-daemon.html'
      }
    );
  const accepted = sendLive('inventory');
  const command = captureLongRange(h, 'VAXLINK:IMMUNIZATION');
  const rejected = sendLive('immunization');
  assert.equal((await accepted).queuedToWorkflow, true);
  await command;
  assert.equal((await rejected).response.status, 'missing_lot');
  assert.equal(
    (await captureLongRange(h, rawBarcode)).response.status,
    'missing_lot'
  );
  assert.equal(h.storageData.has(immunizationTray), false);
  assert.equal(
    h.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ),
    false
  );
  const [held] = h.storageData.get(inbox);
  assert.equal(
    (await h.sendMessage(heldAction('move', [held], 'multiple'), popup)).count,
    0
  );
  assert.equal(
    (await h.sendMessage(heldAction('move', [held], 'inventory'), popup)).count,
    1
  );
  await captureLongRange(h, 'VAXLINK:INVENTORY');
  assert.equal((await captureLongRange(h, rawBarcode)).queuedToWorkflow, true);
  assert.deepEqual(sounds, [
    ['inventory', 'works'],
    ['immunization', 'attention']
  ]);
  const stored = h.storageData.get(inventoryTray);
  assert.equal(stored.length, 3);
  for (const record of stored) {
    assert.equal(record.raw_barcode, rawBarcode);
    assert.equal(record.gtin, gtin);
    assert.equal(record.nvc_product_status, 'resolved');
    assert.equal(record.nvc_concept_code, 'trade-1');
    assert.equal(record.barcode_lot_missing, true);
    assert.equal(record.lot, '');
    assert.equal(record.nvc_lot_status, 'missing');
    assert.equal(record.nvc_lot_matched, false);
    assert.equal(record.nvc_lot_expiry, '');
    assert.equal(h.context.VaxLinkNvcLotReport.isCatalogueMiss(record), false);
  }
  const reloaded = {
    ...structuredClone(stored[0]),
    lot: 'MANUAL',
    name: 'Renamed vaccine'
  };
  h.storageData.set(inventoryTray, [reloaded]);
  assert.match(
    h.context.VaxLinkScanData.productUseIssue(reloaded),
    /barcode has no lot/
  );
  assert.equal(h.context.VaxLinkNvcLotReport.isCatalogueMiss(reloaded), false);
  const transfer = await h.sendMessage(
    {
      action: 'mutateQueue',
      storageKey: inventoryTray,
      operation: 'transfer',
      payload: { ids: [reloaded.id] }
    },
    popup
  );
  assert.match(transfer.error, /scan needs a lot number/);
  assert.equal(h.storageData.has(immunizationTray), false);
});

test('long-range scans save to the selected tray while locked', async () => {
  const h = harness({ idleState: 'locked' });
  await captureLongRange(h, '10IMMLOT');
  await captureLongRange(h, 'VAXLINK:INVENTORY');
  await captureLongRange(h, '10INVLOT');
  const immunization = h.storageData.get(immunizationTray)[0];
  const inventory = h.storageData.get(inventoryTray)[0];
  assert.equal(immunization.lot, 'IMMLOT');
  assert.equal(immunization.captured_while_locked, true);
  assert.equal(inventory.lot, 'INVLOT');
  assert.equal(inventory.captured_while_locked, true);
  assert.equal(inventory.lock_session_id, immunization.lock_session_id);
  assert.equal(h.storageData.has(inbox), false);
});

test('held scans are not replayed on startup, unlock, or a drain request', async () => {
  const h = harness({
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single', [inbox]: [row('old')] }
  });
  h.startup();
  h.setIdleState('active');
  await h.sendMessage(
    { action: 'drainPendingScannerScans' },
    { id: 'vaxlink-test', tab, frameId: 0, url: tab.url }
  );
  assert.equal(h.tabMessages.length, 0);
  assert.equal(h.storageData.get(inbox)[0].rawText, 'old');
});

test('a delayed delivery does not block capture and only its own row is removed', async () => {
  const delivery = gate();
  let held = false;
  const h = harness({
    delayTabMessage(_id, message, resume) {
      if (message.action === 'vaxlinkScanCaptured' && !held) {
        held = true;
        delivery.hold(resume);
        return true;
      }
      return false;
    }
  });
  const first = capture(h, 'first');
  await delivery.started;
  await capture(h, 'second');
  const pending = h.storageData.get(inbox);
  assert.deepEqual(
    Array.from(pending, (item) => item.rawText),
    ['first']
  );
  assert.ok(pending[0].captureId);
  delivery.release();
  await first;
  assert.equal(h.storageData.get(inbox).length, 0);
});

test('failed removal after acknowledgement retains the captured scan', async () => {
  const h = harness({
    failStorageSet: (values) =>
      Array.isArray(values[inbox]) && values[inbox].length === 0
  });
  await capture(h, 'held');
  assert.equal(h.storageData.get(inbox)[0].rawText, 'held');
});

test('only the popup can inspect or discard a held scan', async () => {
  const h = harness({ tabs: [], idleState: 'unknown' });
  await capture(h, 'held');
  const listed = await h.sendMessage({ action: 'getHeldScannerScans' }, popup);
  assert.equal(listed.success, true);
  assert.equal(listed.scans[0].rawText, 'held');
  const request = heldAction('clear', listed.scans);
  const untrusted = { id: 'vaxlink-test', tab, url: tab.url };
  assert.notEqual(
    (await h.sendMessage({ action: 'getHeldScannerScans' }, untrusted))
      ?.success,
    true
  );
  assert.notEqual((await h.sendMessage(request, untrusted))?.success, true);
  assert.equal(h.storageData.get(inbox).length, 1);
  await capture(h, 'held');
  assert.equal((await h.sendMessage(request, popup)).success, true);
  assert.equal(h.storageData.get(inbox).length, 1);
  assert.notEqual(
    h.storageData.get(inbox)[0].captureId,
    listed.scans[0].captureId
  );
});

test('review moves retain scan copies and commit both lists together', async () => {
  const expired = { ...row('(17)200101(10)TESTLOT'), reviewState: 'expired' };
  const scans = [
    { ...expired, captureId: 'first' },
    { ...expired, captureId: 'second' },
    {
      ...row('not a barcode'),
      captureId: 'unreadable',
      reviewState: 'parse_error'
    },
    {
      ...row('(10)PENDING'),
      captureId: 'pending',
      reviewState: 'checking_chart'
    }
  ];
  let fail = true;
  const h = harness({
    storage: { [inbox]: scans },
    failStorageSet: (values) => fail && immunizationTray in values
  });
  const move = heldAction('move', scans, 'multiple');
  assert.equal((await h.sendMessage(move, popup)).success, false);
  assert.equal(h.storageData.get(inbox).length, 4);
  assert.equal(h.storageData.has(immunizationTray), false);
  fail = false;
  const results = await Promise.all([
    h.sendMessage(move, popup),
    h.sendMessage(move, popup)
  ]);
  assert.deepEqual(results.map(({ count }) => count).sort(), [0, 2]);
  const tray = h.storageData.get(immunizationTray);
  assert.equal(tray.length, 2);
  assert.ok(
    tray.every(
      (item) =>
        item.reference_only &&
        item.lot === 'TESTLOT' &&
        item.scanned_at === expired.capturedAt
    )
  );
  assert.deepEqual(
    Array.from(h.storageData.get(inbox), (scan) => scan.captureId),
    ['unreadable', 'pending']
  );
  assert.deepEqual(h.tabMessages, []);
});

test('review export returns readable fields and the raw capture for unreadable scans', async () => {
  const scans = [
    { ...row('(10)TESTLOT'), captureId: 'readable' },
    { ...row('unreadable'), captureId: 'unreadable' }
  ];
  const h = harness({ storage: { [inbox]: scans } });
  const response = await h.sendMessage(heldAction('export', scans), popup);
  assert.equal(response.success, true);
  assert.equal(response.records[0].lot, 'TESTLOT');
  assert.equal(response.records[1].lot, '');
  assert.equal(response.records[1].raw_barcode, 'unreadable');
  assert.equal(response.records[1].scanned_at, scans[1].capturedAt);
  assert.equal(h.storageData.get(inbox).length, 2);
});

test('a timed-out delivery remains held even if its callback arrives late', async () => {
  const delivery = gate();
  const sessionStorage = new Map();
  let timeout;
  const h = harness({
    sessionStorage,
    setTimeout(fn, ms, ...args) {
      if (ms === 10000) {
        timeout = () => fn(...args);
        return 1;
      }
      return setTimeout(fn, ms, ...args);
    },
    delayTabMessage(_id, message, resume) {
      if (message.action !== 'vaxlinkScanCaptured') return false;
      delivery.hold(resume);
      return true;
    }
  });
  const result = capture(h, 'uncertain');
  await delivery.started;
  const { scan, contextToken, scannerRoute } = h.tabMessages[1].message;
  const claim = { captureId: scan.captureId, contextToken, scannerRoute };
  assert.equal(
    (await h.sendMessage({ action: 'checkScannerChart', ...claim }, chart))
      .success,
    true
  );
  const replacement = harness({
    sessionStorage,
    storage: Object.fromEntries(h.storageData)
  });
  assert.equal(
    (
      await replacement.sendMessage(
        { action: 'checkScannerChart', ...claim },
        chart
      )
    ).reason,
    'delivery_unavailable'
  );
  assert.equal(
    (
      await replacement.sendMessage(
        {
          action: 'verifyScannerChartFields',
          ...claim,
          verified: true
        },
        chart
      )
    ).success,
    false
  );
  assert.equal(replacement.storageData.get(inbox)[0].rawText, 'uncertain');
  assert.deepEqual(replacement.tabMessages, []);
  timeout();
  await result;
  assert.equal(h.storageData.get(inbox)[0].rawText, 'uncertain');
  delivery.release();
  await Promise.resolve();
  assert.equal(h.storageData.get(inbox)[0].rawText, 'uncertain');
});

test('failed initial persistence never sends the scan', async () => {
  const h = harness({ failStorageSet: (values) => inbox in values });
  assert.equal((await capture(h, 'unsaved')).success, false);
  assert.equal(
    h.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ),
    false
  );
});

test('delivery stays held when the original tab loses focus, even if staff return', async () => {
  for (const returnToOriginal of [false, true]) {
    const save = gate();
    let held = false;
    const tabs = [{ ...tab }, { ...otherTab }];
    const h = harness({
      tabs,
      delayStorageSet(values, resume) {
        if (!(inbox in values) || held) return false;
        held = true;
        save.hold(resume);
        return true;
      }
    });
    const result = capture(h, 'pinned');
    await save.started;
    h.activateTab(45);
    if (returnToOriginal) h.activateTab(44);
    save.release();
    await result;
    assert.equal(h.tabMessages.length, 1);
    assert.equal(h.storageData.get(inbox)[0].intendedTabId, 44);
    assert.equal(h.storageData.get(inbox)[0].reviewState, 'inactive_chart');
  }
});

test('late acknowledgement cannot remove a newer identical capture', async () => {
  const delivery = gate();
  const tabs = [{ ...tab }];
  const h = harness({
    tabs,
    delayTabMessage(_id, message, resume) {
      if (message.action !== 'vaxlinkScanCaptured') return false;
      delivery.hold(resume);
      return true;
    }
  });
  const first = capture(h, 'same');
  await delivery.started;
  const old = h.storageData.get(inbox)[0];
  await h.sendMessage(heldAction('clear', [old]), popup);
  tabs[0].active = false;
  h.setIdleState('locked');
  await capture(h, 'same');
  const newer = h.storageData.get(inbox)[0];
  assert.notEqual(newer.captureId, old.captureId);
  delivery.release();
  await first;
  assert.equal(h.storageData.get(inbox)[0].captureId, newer.captureId);
});

test('review actions require a unique capture ID even for identical barcodes', async () => {
  const scan = row('(10)TESTLOT');
  const valid = { ...scan, captureId: 'first' };
  const duplicate = { ...scan, captureId: 'repeated' };
  const scans = [scan, valid, duplicate, { ...duplicate }];
  const h = harness({ storage: { [inbox]: scans } });
  for (const action of ['clear', 'move', 'export']) {
    for (const selection of [scan, { ...scan, captureId: ' ' }]) {
      const request = heldAction(action, [selection], 'inventory');
      assert.equal((await h.sendMessage(request, popup)).success, false);
    }
    const result = await h.sendMessage(
      heldAction(action, [duplicate], 'inventory'),
      popup
    );
    if (action === 'export') assert.equal(result.success, false);
    else assert.equal(result.count, 0);
  }
  assert.equal(h.storageData.has(inventoryTray), false);
  assert.equal(h.storageData.get(inbox).length, 4);
  const cleared = await h.sendMessage(heldAction('clear', [valid]), popup);
  assert.equal(cleared.count, 1);
  assert.deepEqual(Array.from(h.storageData.get(inbox)), [
    scan,
    duplicate,
    duplicate
  ]);
});

test('a same-tab chart change during autofill setting reads cannot select a new context', async () => {
  const read = gate();
  let waiting = false;
  const response = {
    supported: true,
    contextToken: 'chart-A',
    accepted: true,
    success: true
  };
  const h = harness({
    tabResponse: response,
    delayStorageGet(keys, resume) {
      if (
        waiting ||
        !Array.isArray(keys) ||
        !keys.includes('vaxlink_single_scan_autofill_v1')
      )
        return false;
      waiting = true;
      read.hold(resume);
      return true;
    },
    delayTabMessage(_id, message) {
      if (message.action === 'vaxlinkScanCaptured') {
        response.accepted = message.contextToken === response.contextToken;
        response.success = response.accepted;
      }
      return false;
    }
  });
  const result = capture(h, 'chart-A scan');
  await read.started;
  response.contextToken = 'chart-B';
  read.release();
  await result;
  assert.equal(
    h.tabMessages.find(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ).message.contextToken,
    'chart-A'
  );
  assert.equal(h.storageData.get(inbox)[0].rawText, 'chart-A scan');
});

test('only the hidden scanner host can submit a physical capture', async () => {
  const h = harness();
  const host = {
    id: 'vaxlink-test',
    url: 'chrome-extension://vaxlink-test/scanner-daemon.html'
  };
  for (const sender of [
    popup,
    { id: host.id, frameId: 0, tab, url: tab.url },
    { ...host, id: 'another-extension' }
  ]) {
    const response = await h.sendMessage(
      { action: 'scannerScanCaptured', scan: row('10TESTLOT') },
      sender
    );
    assert.equal(response.success, false);
  }
  assert.deepEqual(h.tabMessages, []);
  assert.equal(h.storageData.has(inbox), false);
});

test('a restarted worker finalizes an acknowledged scan only for its original document', async () => {
  const delivery = gate();
  const sessionStorage = new Map();
  const recent = 'vaxlink_recent_chart_lots_v1';
  const h = harness({
    sessionStorage,
    tabResponse: {
      supported: true,
      contextToken: 'document-1',
      accepted: true,
      pending: true
    },
    delayTabMessage(_id, message, resume) {
      if (message.action !== 'vaxlinkScanCaptured') return false;
      delivery.hold(resume);
      return true;
    }
  });
  const original = ']d21799010110LOT1\x1d21CASE01';
  const captured = capture(h, original);
  await delivery.started;
  const { scan, contextToken, scannerRoute } = h.tabMessages[1].message;
  const claim = { captureId: scan.captureId, contextToken, scannerRoute };
  assert.equal(
    (await h.sendMessage({ action: 'checkScannerChart', ...claim }, chart))
      .success,
    true
  );
  const verification = {
    action: 'verifyScannerChartFields',
    ...claim,
    verified: true,
    vaccine: {
      tradename: 'Sample vaccine',
      lot: 'LOT1',
      barcode_expiry: '2099-01-01',
      raw_barcode: 'private fixture'
    }
  };
  delivery.release();
  assert.equal((await captured).queued, true);
  assert.equal(h.storageData.get(inbox)[0].reviewState, 'checking_chart');
  const replacement = harness({
    sessionStorage,
    storage: Object.fromEntries(h.storageData)
  });
  assert.equal(
    (
      await replacement.sendMessage(
        { action: 'checkScannerChart', ...claim },
        chart
      )
    ).success,
    true
  );
  for (const [request, from] of [
    [verification, { ...chart, documentId: 'replacement' }],
    [{ ...verification, contextToken: 'old' }, chart],
    [
      {
        ...verification,
        scannerRoute: { ...scannerRoute, epoch: 'old-worker' }
      },
      chart
    ],
    [verification, { ...chart, frameId: 1 }]
  ]) {
    assert.equal((await replacement.sendMessage(request, from)).success, false);
    assert.equal(replacement.storageData.get(inbox).length, 1);
    assert.equal(sessionStorage.has(recent), false);
  }
  const copies = await Promise.all([
    replacement.sendMessage(verification, chart),
    replacement.sendMessage(verification, chart)
  ]);
  assert.equal(copies.filter((result) => result.success).length, 1);
  assert.equal(replacement.storageData.get(inbox).length, 0);
  assert.equal(sessionStorage.get(recent).length, 1);
  assert.equal(sessionStorage.get(recent)[0].lot, 'LOT1');
  assert.equal(sessionStorage.get(recent)[0].raw_barcode, original);
  assert.deepEqual(replacement.tabMessages, []);
});

test('a grid handoff keeps its route across restart until focus changes or the machine locks', async () => {
  for (const invalidate of [
    (worker) => {
      worker.activateTab(45);
      worker.activateTab(44);
    },
    (worker) => {
      worker.setIdleState('locked');
      worker.setIdleState('active');
    }
  ]) {
    const tabs = [{ ...tab }, { ...otherTab }];
    const sessionStorage = new Map();
    const first = harness({ sessionStorage, tabs });
    const { scannerRoute } = await first.sendMessage(
      { action: 'checkScannerChart' },
      chart
    );
    const confirm = (worker) =>
      worker.sendMessage({ action: 'checkScannerChart', scannerRoute }, chart);
    const replacement = harness({ sessionStorage, tabs });
    assert.equal((await confirm(replacement)).success, true);
    const restore = gate();
    const restoring = harness({
      sessionStorage,
      tabs,
      beforeSessionGet(key) {
        if (key === 'vaxlink_scanner_chart_route_v1')
          return new Promise((resolve) => restore.hold(resolve));
      }
    });
    const check = confirm(restoring);
    await restore.started;
    invalidate(restoring);
    restore.release();
    assert.equal((await check).reason, 'route_changed');
    assert.equal((await confirm(restoring)).reason, 'route_changed');
    const restartedAgain = harness({ sessionStorage, tabs });
    assert.equal((await confirm(restartedAgain)).reason, 'route_changed');
  }
});

test('a route check that discovers a lock retires the old route after unlock', async () => {
  const sessionStorage = new Map();
  const first = harness({ sessionStorage });
  const { scannerRoute } = await first.sendMessage(
    { action: 'checkScannerChart' },
    chart
  );
  const confirm = (worker) =>
    worker.sendMessage({ action: 'checkScannerChart', scannerRoute }, chart);
  const locked = harness({ sessionStorage, idleState: 'locked' });
  assert.equal((await confirm(locked)).reason, 'inactive_chart');
  locked.setIdleState('active');
  assert.equal((await confirm(locked)).reason, 'route_changed');
  assert.equal(
    (await confirm(harness({ sessionStorage }))).reason,
    'route_changed'
  );
});

test('an unavailable or unknown lock check and a stale chart keep the original scan held', async () => {
  for (const [overrides, reason] of [
    [{ idleError: 'Idle service unavailable' }, 'lock_unavailable'],
    [{ idleState: 'unknown' }, 'lock_unknown'],
    [
      {
        tabResponse: {
          supported: true,
          contextToken: 'document-1',
          buildAtLoad: { version: 'old' }
        }
      },
      'stale_chart'
    ]
  ]) {
    const h = harness(overrides);
    await capture(h, 'held');
    assert.equal(h.storageData.get(inbox)[0].reviewState, reason);
    assert.equal(h.tabMessages.length, 1);
  }
});
