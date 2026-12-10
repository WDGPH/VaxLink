import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { LONG_RANGE_PROFILE_ID } from '../extension/scanner/scanner-daemon-shared.js';
import '../extension/shared/tray-doses.js';
import {
  addTestGtin,
  createBackgroundHarness,
  createContentHarness,
  deliverScannerScanToChart,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const preference = 'vaxlink_recent_activity_enabled';
const popup = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/popup.html'
};
const chartUrl =
  'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form';
const chart = {
  id: 'vaxlink-test',
  frameId: 0,
  url: chartUrl,
  tab: { id: 4, url: chartUrl }
};
const row = (ms = 0) => ({
  event: 'scan',
  operation: 1,
  ms,
  mode: 'single',
  stage: 'none',
  decision: 'accepted'
});

function fixture({
  catalogueVersion,
  catalogue = makeTestNvcBundle(),
  ...options
} = {}) {
  if (catalogueVersion) catalogue.entry[1].resource.version = catalogueVersion;
  const worker = createBackgroundHarness(catalogue, options);
  const manage = (action, payload = {}, sender = popup) =>
    worker.sendMessage({ action, ...payload }, sender);
  const open = () => manage('openRecentActivity', {}, chart);
  const append = ({ token, source }, rows) =>
    manage('appendRecentActivity', { token, source, rows }, chart);
  return { ...worker, manage, open, append };
}

function productionFixture(options) {
  return fixture({
    ...options,
    manifestName: 'VaxLink',
    storage: { ...options.storage, [preference]: true }
  });
}

function replayInput() {
  return {
    stage: 'detail',
    step: 1,
    total: 1,
    ready: true,
    identityReady: true,
    reordered: false,
    deleting: false,
    verifiedThrough: 0,
    rows: [
      {
        row: 1,
        agent: 'exact',
        date: true,
        active: true,
        scanned: true,
        lotEvidence: 'native_option',
        blankFinal: false,
        lotGroup: 1,
        clearable: false,
        defaultLot: 'none',
        visibleLot: false
      }
    ],
    removed: [],
    review: {
      expired: false,
      incoming: false,
      reported: false,
      deletePresent: false,
      staffRetry: false
    }
  };
}

test('Detail Debug exports exact replay observations and marks oversized input without exporting it', async () => {
  const worker = fixture();
  const input = replayInput();
  const sent = [];
  const { context, storageListeners } = createContentHarness({
    setTimeout: () => 1,
    clearTimeout() {}
  });
  context.chrome.runtime.sendMessage = (message) => {
    const reply = worker.sendMessage(message, chart);
    sent.push(reply);
    return reply;
  };
  for (const listener of storageListeners)
    listener({ [preference]: { newValue: true } }, 'local');
  await Promise.all(sent);

  const activity = vm.runInContext('chartActivity', context);
  const visit = activity.begin('multiple', 'detail');
  const { chooseNextDetailAction } = context.VaxLinkDetailDecision;
  const { validDetailReplayEvent } = context.VaxLinkDebugFields;
  const chosen = chooseNextDetailAction(input);
  activity.recordDetailAction(visit, input, chosen);
  activity.recordDetailAction(
    visit,
    {
      ...input,
      rows: Array(101).fill(input.rows[0])
    },
    chosen
  );
  activity.recordDetailAction(visit, input, chosen, 'verified');
  activity.recordDetailAction(
    activity.begin('multiple', 'detail'),
    input,
    chosen
  );
  input.rows[0].lotEvidence = 'PRIVATE-LOT';
  activity.flush();
  await Promise.all(sent);

  const { rows, overwritten } = await worker.manage('exportRecentActivity');
  assert.equal(overwritten, 0);
  assert.deepEqual(
    Array.from(rows, ({ event, sequence, outcome }) => [
      event,
      sequence,
      outcome
    ]),
    [
      ['detail_action', 1, undefined],
      ['detail_action_gap', 2, undefined],
      ['detail_action', 3, 'verified'],
      ['detail_action', 1, undefined]
    ]
  );
  assert.equal(rows[0].action, 'fill');
  assert.equal(rows[0].row, 1);
  assert.equal(rows[1].reason, 'input_unavailable');
  assert.equal(rows[1].input, undefined);
  assert.equal(rows[0].operation, rows[2].operation);
  assert.notEqual(rows[0].operation, rows[3].operation);
  assert.ok(rows.every((row) => validDetailReplayEvent(row)));
  assert.deepEqual(JSON.parse(JSON.stringify(rows[0].input)), replayInput());
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE-LOT/);

  const ticket = await worker.open();
  const { receivedAt, ...observation } = rows[0];
  const request = { ...observation, operation: 1 };
  for (const invalid of [
    { ...request, chartId: 'PRIVATE-CHART' },
    { ...request, row: '1' },
    { ...request, action: { toString: null, valueOf: null } },
    { ...request, reason: 'PRIVATE-REASON' },
    { ...request, outcome: 'PRIVATE-OUTCOME' },
    { ...request, outcome: 'committed' },
    { ...request, input: { ...request.input, ready: 'true' } },
    { ...request, input: { ...request.input, rows: input.rows } }
  ]) {
    assert.equal(
      (await worker.append(ticket, [row(), invalid])).success,
      false
    );
  }
  assert.equal(
    (await worker.manage('exportRecentActivity')).retained,
    rows.length
  );
});

test('packaged Alpha defaults on while other builds and an explicit opt-out default off', async () => {
  for (const [manifestName, saved, enabled] of [
    ['VaxLink Alpha', undefined, true],
    ['VaxLink Alpha', false, false],
    ['VaxLink', undefined, false],
    ['VaxLink Development', undefined, false],
    ['VaxLink', true, true]
  ]) {
    const worker = fixture({
      manifestName,
      storage: saved === undefined ? {} : { [preference]: saved }
    });
    assert.equal((await worker.manage('getRecentActivity')).enabled, enabled);
    assert.equal(!!(await worker.open()).token, enabled);
  }
});

test('only Alpha carries Debug events into a new session and marks the boundary once', async () => {
  const key = 'vaxlink_recent_activity_v1';
  for (const manifestName of [
    'VaxLink Alpha',
    'VaxLink',
    'VaxLink Development'
  ]) {
    const alpha = manifestName === 'VaxLink Alpha';
    const sessionStorage = new Map();
    const first = fixture({
      manifestName,
      storage: { [preference]: true },
      sessionStorage
    });
    assert.equal(
      (await first.append(await first.open(), [row()])).success,
      true
    );
    assert.equal(first.storageData.has(key), alpha);
    assert.equal(sessionStorage.has(key), !alpha);

    // Waking another worker in this browser session preserves the log.
    const storage = Object.fromEntries(first.storageData);
    const awake = fixture({ manifestName, storage, sessionStorage });
    assert.deepEqual(
      Array.from(
        (await awake.manage('exportRecentActivity')).rows,
        (r) => r.event
      ),
      ['scan']
    );

    const restarted = fixture({ manifestName, storage });
    const { rows } = await restarted.manage('exportRecentActivity');
    const events = Array.from(rows, (r) => r.event);
    assert.deepEqual(events, alpha ? ['scan', 'debug_session_started'] : []);
    if (!alpha) continue;
    // A delayed Chrome startup event must not duplicate the boundary.
    restarted.startup();
    assert.equal((await restarted.manage('getRecentActivity')).retained, 2);
    const marker = rows[1];
    assert.equal(marker.mode, 'browser');
    assert.equal(marker.stage, 'none');
    assert.ok(marker.observedAt >= rows[0].receivedAt);
    const { receivedAt, ...spoofed } = marker;
    assert.equal(
      (
        await restarted.append(await restarted.open(), [
          { ...spoofed, operation: 1 }
        ])
      ).success,
      false
    );
    await restarted.manage('setRecentActivity', { enabled: false });
    assert.equal(restarted.storageData.has(key), false);
    const optedOut = fixture({
      manifestName,
      storage: Object.fromEntries(restarted.storageData)
    });
    optedOut.startup();
    assert.equal((await optedOut.manage('getRecentActivity')).enabled, false);
    assert.equal(optedOut.storageData.has(key), false);
  }
});

test('Debug rejects unexpected fields and requires a chart sender to append and the popup to export', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  assert.equal((await worker.manage('openRecentActivity')).success, false);
  assert.equal(
    (await worker.manage('openRecentActivity', {}, { ...chart, frameId: 1 }))
      .success,
    false
  );
  assert.equal(
    (await worker.manage('exportRecentActivity', {}, chart)).success,
    false
  );
  assert.equal(
    (await worker.append(ticket, [{ ...row(), patient: 'FICTIONAL' }])).success,
    false
  );
  const malformed = {
    event: 'barcode',
    operation: 1,
    ms: 0,
    mode: 'single',
    stage: 'none',
    result: 'malformed',
    reason: 'invalid_expiry',
    inputLength: 30,
    identifiers: { gtin: '00012345600012', lot: null, expiry: null }
  };
  for (const invalid of [
    { ...malformed, barcode: '0100012345600012PRIVATE' },
    { ...malformed, identifiers: { ...malformed.identifiers, lot: 'PRIVATE' } },
    {
      ...malformed,
      identifiers: { ...malformed.identifiers, gtin: '00012345600013' }
    }
  ]) {
    assert.equal((await worker.append(ticket, [invalid])).success, false);
  }
  assert.equal((await worker.append(ticket, [row()])).success, true);
  const exported = await worker.manage('exportRecentActivity');
  assert.equal(exported.retained, 1);
  assert.equal(exported.build.name, 'VaxLink Alpha');
  assert.equal(exported.token, undefined);
});

test('Debug records the locked capture destination and the catalogue used by the tray', async () => {
  const worker = fixture({ idleState: 'locked', catalogueVersion: '1.138' });
  const rawText = '01001234567890121729123110SAMPLE-LOCK';
  assert.equal((await worker.captureScannerScan({ rawText })).locked, true);
  await new Promise(setImmediate);
  const exported = await worker.manage('exportRecentActivity');
  assert.ok(exported.rows.some(({ event }) => event === 'lock_observed'));
  assert.equal(
    exported.rows.find(({ event }) => event === 'locked_capture').result,
    'tray'
  );
  assert.equal(
    exported.rows.find(({ event }) => event === 'scan').decision,
    'accepted'
  );
  const lookup = exported.rows.find(({ event }) => event === 'nvc_lookup');
  assert.equal(lookup.result, 'not_found');
  assert.equal(lookup.catalogueVersion, '1.138');
  assert.deepEqual(structuredClone(lookup.identifiers), {
    gtin: '00123456789012',
    lot: 'SAMPLE-LOCK',
    expiry: '12/31/2029'
  });
  assert.doesNotMatch(JSON.stringify(exported), /lockedAt|captureId/);
});

test('popup lookup Debug records barcode evidence once and rejects a delayed result from an old session', async () => {
  const catalogue = makeTestNvcBundle();
  const product = catalogue.entry[0].resource.compose.include[0].concept[0];
  product.display = 'Gardasil 9';
  const gtin = '00012345600012';
  addTestGtin(catalogue, product, gtin, '02243676');
  const worker = fixture({ catalogue, catalogueVersion: '1.140' });
  const recorder = vm.runInContext('recentActivity', worker.context);
  const append = recorder.append;
  let recorded = Promise.withResolvers();
  recorder.append = (...args) => {
    const write = append(...args);
    write.then(recorded.resolve, recorded.reject);
    return write;
  };
  const request = {
    popupMode: 'multiple',
    waitForDownload: true,
    startedAt: Date.now(),
    lot: 'UNLISTED',
    gtin,
    barcodeIdentifiers: { lot: 'UNLISTED', gtin, expiry: '12/31/2099' }
  };
  await worker.manage('lookupVaccineInfo', request, chart);
  await worker.manage('lookupVaccineInfo', request);
  assert.equal((await recorded.promise).success, true);
  recorded = Promise.withResolvers();
  await worker.manage('lookupVaccineInfo', {
    ...request,
    lot: 'PRIVATE-TYPED-LOT',
    barcodeIdentifiers: undefined
  });
  assert.equal((await recorded.promise).success, true);
  const { rows } = await worker.manage('exportRecentActivity');
  const lookups = rows.filter(({ event }) => event === 'nvc_lookup');
  assert.equal(lookups.length, 2);
  const [barcode, typed] = lookups;
  assert.equal(barcode.result, 'product_only');
  assert.equal(barcode.nvc_product_source, 'gtin');
  assert.equal(barcode.catalogueVersion, '1.140');
  assert.deepEqual(
    structuredClone(barcode.identifiers),
    request.barcodeIdentifiers
  );
  assert.ok(barcode.ruleIndexes.length);
  assert.deepEqual(structuredClone(typed.identifiers), {
    lot: null,
    gtin: null,
    expiry: null
  });
  assert.doesNotMatch(JSON.stringify(lookups), /PRIVATE-TYPED-LOT/);

  const lookup = worker.context.lookupVaccineInfo;
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  worker.context.lookupVaccineInfo = async (...args) => {
    started.resolve();
    await release.promise;
    return lookup(...args);
  };
  recorded = Promise.withResolvers();
  const pending = worker.manage('lookupVaccineInfo', request);
  await started.promise;
  await worker.manage('setRecentActivity', { enabled: false });
  await worker.manage('setRecentActivity', { enabled: true });
  release.resolve();
  await pending;
  assert.equal((await recorded.promise).stale, true);
  const afterReset = await worker.manage('exportRecentActivity');
  assert.equal(afterReset.rows.length, 0);

  // The next line of an older submission starts after another popup cleared
  // local data. It can finish its read-only lookup without recording a row.
  worker.context.lookupVaccineInfo = lookup;
  assert.equal(
    (await worker.manage('clearLocalActivity', { confirmed: true })).success,
    true
  );
  const staleLookup = await worker.manage('lookupVaccineInfo', request);
  assert.equal(staleLookup.nvc_product_status, 'resolved');
  const restart = worker.storageData.get('vaxlink_analytics_v1').resetAt;
  recorded = Promise.withResolvers();
  await worker.manage('lookupVaccineInfo', {
    ...request,
    startedAt: restart + 1,
    lot: 'FRESH',
    barcodeIdentifiers: { ...request.barcodeIdentifiers, lot: 'FRESH' }
  });
  assert.equal((await recorded.promise).success, true);
  const fresh = await worker.manage('exportRecentActivity');
  assert.equal(fresh.rows.length, 1);
  assert.equal(fresh.rows[0].identifiers.lot, 'FRESH');
});

test('lookup evidence survives a Debug export with validated product and batch identifiers', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  const fields = createContentHarness().context.VaxLinkBarcodeDebug.lookup(
    { gtin: '00012345600012', lot: 'SAMPLE' },
    {
      nvc_product_status: 'resolved',
      nvc_lot_status: 'missing',
      nvc_product_source: 'gtin',
      nvc_gtin_din: '00000001',
      nvc_concept_code: '12345678',
      catalogueVersion: '1.140'
    }
  );
  const lookup = {
    operation: 1,
    ms: 1,
    mode: 'single',
    stage: 'none',
    event: 'nvc_lookup',
    ...fields
  };
  assert.equal(lookup.result, 'product_only');
  for (const invalid of [
    { nvc_product_source: 'staff note' },
    { nvc_candidate_codes: ['private'] }
  ]) {
    assert.equal(
      (await worker.append(ticket, [{ ...lookup, ...invalid }])).success,
      false
    );
  }
  assert.equal((await worker.append(ticket, [lookup])).success, true);
  const exported = (await worker.manage('exportRecentActivity')).rows[0];
  assert.equal(exported.nvc_gtin_din, '00000001');
  assert.equal(exported.nvc_lot_status, 'missing');
});

test('Debug records safe fields for unreadable tray scans and looks up held scans during review', async () => {
  const worker = fixture({ catalogueVersion: '1.138', idleError: true });
  const rawText = '01000123456000121729PRIVATE🙂';
  const trayCapture = await worker.captureScannerScan({
    rawText,
    device: { profileId: LONG_RANGE_PROFILE_ID }
  });
  assert.equal(trayCapture.response?.status, 'parse_error');
  const known = await worker.captureScannerScan({
    rawText: '(01)00012345600012(17)991231(10)TESTLOT'
  });
  assert.equal(known.pendingCount, 2);
  let { rows } = await worker.manage('exportRecentActivity');
  const barcode = rows.find(({ event }) => event === 'barcode');
  assert.equal(barcode.reason, 'invalid_expiry');
  assert.equal(barcode.inputLength, rawText.length);
  assert.deepEqual(structuredClone(barcode.identifiers), {
    gtin: '00012345600012',
    lot: null,
    expiry: null
  });
  assert.equal(
    rows.find(
      ({ event, operation }) =>
        event === 'nvc_lookup' && operation === barcode.operation
    ).result,
    'not_attempted'
  );
  assert.equal(
    rows.some(({ result }) => result === 'found'),
    false
  );
  const { scans } = await worker.manage('getHeldScannerScans');
  assert.equal(
    (
      await worker.manage('actOnHeldScannerScans', {
        operation: 'export',
        scans
      })
    ).success,
    true
  );
  ({ rows } = await worker.manage('exportRecentActivity'));
  const found = rows.find(({ result }) => result === 'found');
  assert.equal(found.catalogueVersion, '1.138');
  assert.deepEqual(structuredClone(found.identifiers), {
    gtin: '00012345600012',
    lot: 'TESTLOT',
    expiry: '12/31/2099'
  });
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE|🙂/u);
  const { data } = await worker.manage('getAnalyticsExport');
  assert.equal(
    data.rollup.parsing.error,
    1,
    'review does not recount the rejected scan'
  );
  assert.doesNotMatch(JSON.stringify(data), /00012345600012|TESTLOT|PRIVATE/);
});

test('workflow Debug links the kept scan to the saved tray without exporting identifiers', async () => {
  const kept = '1795816890000-kept01';
  const removed = '1795816890001-drop02';
  const worker = fixture({
    storage: {
      multiple_inject_queue_v1: [
        {
          id: kept,
          lot: 'PRIVATE-LOT',
          dose_tracking: 'single_use',
          dose_reservations: [{ token: 'PRIVATE-TOKEN', review: true }]
        }
      ],
      vaxlink_skipped_dose_history_v1: [{ id: removed, lot: 'PRIVATE-LOT' }]
    }
  });
  const ticket = await worker.open();
  const base = { operation: 1, ms: 0, mode: 'multiple', stage: 'grid' };
  const archived = {
    ...base,
    event: 'skipped_dose',
    action: 'remove',
    result: 'removed',
    scanKey: removed
  };
  const timeline = [
    {
      ...base,
      event: 'grid_handoff',
      row: 1,
      step: 0,
      result: 'assigned',
      scanKey: kept
    },
    {
      ...base,
      event: 'grid_keep_choice',
      row: 1,
      alternatives: 1,
      result: 'selected'
    },
    archived,
    { ...base, event: 'hud_render', rows: 1, displayed: 1, removing: 0 },
    {
      ...base,
      event: 'detail_notice_action',
      action: 'delete',
      result: 'submitted',
      step: 1,
      total: 2
    }
  ];
  assert.equal((await worker.append(ticket, timeline)).success, true);
  assert.equal(
    (await worker.append(ticket, [{ ...archived, scanKey: 'patient-name' }]))
      .success,
    false
  );
  const log = await worker.manage('exportRecentActivity');
  assert.equal(log.trayAtExport.rows, 1);
  assert.equal(log.trayAtExport.review, 1);
  assert.match(log.rows[0].scanRef, /^[0-9a-f]{16}$/);
  assert.equal(log.trayAtExport.scans[0].scanRef, log.rows[0].scanRef);
  assert.equal(log.trayAtExport.recentlyRemoved[0], log.rows[2].scanRef);
  assert.notEqual(log.rows[0].scanRef, log.rows[2].scanRef);
  assert(log.rows.every((row) => Number.isSafeInteger(row.receivedAt)));
  assert.doesNotMatch(
    JSON.stringify(log),
    /kept01|drop02|PRIVATE-LOT|PRIVATE-TOKEN|patient-name/
  );
});

test('Debug attributes committed tray changes to the worker and links their anonymous scan references', async () => {
  const queue = 'multiple_inject_queue_v1';
  const owner = { ...chart, documentId: 'sample-chart' };
  const [grid, detail, verified, hud, removed, cleared] = Array.from(
    { length: 6 },
    (_, index) => ({
      id: `179581689000${index}-scan${index}`,
      lot: 'SAMPLE-LOT',
      dose_tracking: 'single_use'
    })
  );
  const reservation = {
    token: crypto.randomUUID(),
    tabId: owner.tab.id,
    documentId: owner.documentId
  };
  for (const scan of [grid, detail]) scan.unused_dose_release = reservation;
  verified.dose_reservations = [reservation];
  let failWrite = false;
  const worker = fixture({
    storage: { [queue]: [grid, detail, verified, hud, removed, cleared] },
    failStorageSet: (values) => failWrite && Object.hasOwn(values, queue)
  });
  await worker.open();
  const initial = await worker.manage('exportRecentActivity');
  const change = (operation, payload, sender, extra) =>
    worker.manage(
      'mutateQueue',
      { storageKey: queue, operation, payload, ...extra },
      sender
    );
  const clear = (sender) =>
    change(
      'clear',
      {
        expectedRows: worker.storageData
          .get(queue)
          .map(globalThis.VaxLinkTrayDoses.trayClearRow)
      },
      sender
    );
  const archive = (scan, archiveSource) =>
    change(
      'remove_skipped_dose',
      {
        id: scan.id,
        expectedSingleUseLot: scan.lot,
        releaseToken: reservation.token
      },
      owner,
      { archiveSource }
    );
  assert.equal((await archive(grid, 'invalid')).success, false);
  assert.equal((await archive(grid, 'grid')).success, true);
  assert.equal((await archive(detail, 'detail')).success, true);
  assert.equal(
    (
      await change(
        'consume',
        { id: verified.id, token: reservation.token },
        owner
      )
    ).success,
    true
  );
  failWrite = true;
  assert.equal((await change('remove', { id: hud.id }, owner)).success, false);
  const beforeFailedClear = worker.storageData.get(queue);
  assert.equal((await clear(popup)).success, false);
  assert.equal(worker.storageData.get(queue), beforeFailedClear);
  failWrite = false;
  const removedRows = await Promise.all([
    change('remove', { id: hud.id }, owner),
    change('remove', { id: removed.id }, popup)
  ]);
  assert(removedRows.every(({ success }) => success));
  assert.equal((await change('remove', { id: hud.id }, owner)).success, true);
  assert.equal((await clear(popup)).clearedCount, 1);
  assert.equal((await clear(popup)).clearedCount, 0);
  assert.equal(
    (await change('restore_skipped_dose', { id: grid.id }, popup)).success,
    true
  );
  assert.equal((await clear(owner)).clearedCount, 1);

  const exported = await worker.manage('exportRecentActivity');
  const mutations = exported.rows.filter(
    ({ event }) => event === 'tray_mutation'
  );
  const references = Array.from(
    initial.trayAtExport.scans,
    ({ scanRef }) => scanRef
  );
  assert.deepEqual(
    Array.from(mutations, ({ action, source, result, scanRef }) => [
      action,
      source,
      result,
      scanRef
    ]),
    [
      ['archive', 'grid', 'archived', references[0]],
      ['archive', 'detail', 'archived', references[1]],
      ['consume', 'verified_fill', 'removed', references[2]],
      ['clear', 'popup', 'write_failed', undefined],
      ['remove', 'hud', 'removed', references[3]],
      ['remove', 'popup', 'removed', references[4]],
      ['clear', 'popup', 'cleared', undefined],
      ['restore', 'popup', 'restored', references[0]],
      ['clear', 'hud', 'cleared', undefined]
    ]
  );
  assert.equal(
    new Set(mutations.map(({ operation }) => operation)).size,
    mutations.length
  );
  assert.equal(exported.trayAtExport.rows, 0);
  assert.doesNotMatch(
    JSON.stringify(exported),
    /SAMPLE-LOT|scan[0-5]|sample-chart/
  );
  const forged = { ...mutations[0], operation: 1 };
  delete forged.receivedAt;
  delete forged.scanRef;
  assert.equal(
    (await worker.append(await worker.open(), [forged])).success,
    false
  );
});

test('Debug records visible notice changes without duplicating a category or reading its text', async () => {
  const worker = fixture();
  let observe;
  const integration = createContentHarness({
    location: new URL(chartUrl),
    MutationObserver: class {
      constructor(callback) {
        observe = callback;
      }
      observe() {}
    },
    setTimeout: () => 1,
    clearTimeout() {}
  });
  const { context, storageListeners } = integration;
  const sent = [];
  context.chrome.runtime.sendMessage = (message) => {
    const reply = worker.sendMessage(message, chart);
    sent.push(reply);
    return reply;
  };
  context.getPanoramaMultiStepIndicatorKey = () => 'sample-detail';
  const notice = (type, shown = true) => ({
    getAttribute: () => type,
    classList: { contains: () => shown },
    get textContent() {
      throw new Error('Debug must not read notice text');
    }
  });
  const detail = { firstElementChild: null };
  const undo = { firstElementChild: null };
  const unclassified = { firstElementChild: null };
  context.observeToastActivity({ children: [detail, undo, unclassified] });
  detail.firstElementChild = notice('carry_warning');
  observe();
  for (const listener of storageListeners)
    listener({ [preference]: { newValue: true } }, 'local');
  await Promise.all(sent);

  unclassified.firstElementChild = notice('SAMPLE-LOT');
  observe();
  detail.firstElementChild = notice('detail_lot');
  observe();
  detail.firstElementChild = notice('detail_lot');
  undo.firstElementChild = notice('scan_removed');
  observe();
  detail.firstElementChild = notice('funding');
  observe();
  detail.firstElementChild = notice('funding', false);
  observe();
  detail.firstElementChild = null;
  observe();
  detail.firstElementChild = notice('tray_receipt');
  observe();
  undo.firstElementChild = notice('locked_tray_review');
  observe();

  vm.runInContext('chartActivity.flush()', context);
  await Promise.all(sent);
  const { rows } = await worker.manage('exportRecentActivity');
  assert.deepEqual(
    Array.from(rows, ({ event, notice, previous, stage }) => [
      event,
      notice,
      previous,
      stage
    ]),
    [
      ['notice_change', 'detail_lot', 'carry_warning', 'detail'],
      ['notice_change', 'scan_removed', null, 'detail'],
      ['notice_change', 'funding', 'detail_lot', 'detail'],
      ['notice_change', null, 'funding', 'detail'],
      ['notice_change', 'tray_receipt', null, 'detail'],
      ['notice_change', 'locked_tray_review', 'scan_removed', 'detail']
    ]
  );
  const ticket = await worker.open();
  for (const notice of ['SAMPLE-LOT', 'funding'])
    assert.equal(
      (
        await worker.append(ticket, [
          {
            event: 'notice_change',
            operation: 1,
            ms: 0,
            mode: 'multiple',
            stage: 'detail',
            notice,
            previous: 'funding'
          }
        ])
      ).success,
      false
    );
});

test('Debug accepts bounded Resume and tray actions through their supported senders', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  const base = { operation: 1, ms: 0, mode: 'multiple', stage: 'grid' };
  const resume = {
    ...base,
    event: 'locked_resume',
    trigger: 'automatic',
    result: 'started',
    count: 2
  };
  const use = { ...base, event: 'tray_use', source: 'hud', result: 'selected' };
  const clear = {
    ...base,
    event: 'tray_clear',
    source: 'hud',
    result: 'confirm_requested'
  };
  assert.equal(
    (await worker.append(ticket, [resume, use, clear])).success,
    true
  );
  assert.equal(
    (await worker.append(ticket, [{ ...resume, trigger: 'unknown' }])).success,
    false
  );
  const trayUse = { event: 'tray_use', mode: 'multiple' };
  const record = (payload, sender) =>
    worker.manage('recordPopupTrayAction', payload, sender);
  for (const [payload, sender] of [
    [{ result: 'selected' }, chart],
    [{ result: 'selected' }, { ...popup, url: `${popup.url}#carry-support` }],
    [{ result: 'unknown' }, popup],
    [{ result: 'selected', recordId: 'FIXTURE' }, popup]
  ]) {
    assert.equal(
      (await record({ ...trayUse, ...payload }, sender)).success,
      false
    );
  }
  assert.equal((await record({ ...trayUse, result: 'blocked' })).success, true);
  assert.equal(
    (
      await record({
        event: 'tray_clear',
        mode: 'inventory',
        result: 'confirm_requested'
      })
    ).success,
    true
  );
  assert.equal(
    (
      await record({
        event: 'tray_clear',
        mode: 'inventory',
        result: 'cleared'
      })
    ).success,
    false
  );
  const { rows } = await worker.manage('exportRecentActivity');
  assert.deepEqual(
    Array.from(rows, ({ event, result, source, stage }) => [
      event,
      result,
      source,
      stage
    ]),
    [
      ['locked_resume', 'started', undefined, 'grid'],
      ['tray_use', 'selected', 'hud', 'grid'],
      ['tray_clear', 'confirm_requested', 'hud', 'grid'],
      ['tray_use', 'blocked', 'popup', 'none'],
      ['tray_clear', 'confirm_requested', 'popup', 'none']
    ]
  );
  await worker.manage('setRecentActivity', { enabled: false });
  assert.equal(
    (await record({ ...trayUse, result: 'selected' })).success,
    true
  );
});

test('Debug keeps readiness reasons alongside a scan-order decision and staff action', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  const routing = {
    workflow: 'immunization',
    form: 'multiple_grid',
    chartReady: true,
    formReady: false,
    singleAutofill: true,
    gridAutofill: true
  };
  const blocked = ['agent_control_unavailable', 'date_control_unavailable'].map(
    (formBlockedBy) => ({ ...row(), routing: { ...routing, formBlockedBy } })
  );
  const detail = { operation: 2, ms: 0, mode: 'multiple', stage: 'detail' };
  const decision = {
    ...detail,
    event: 'grid_detail_decision',
    row: 2,
    step: 1,
    total: 2,
    reason: 'candidate_ready',
    waitExpired: false,
    alias: false,
    reordered: false,
    lotEvidence: 'native_option',
    funding: ''
  };
  const action = {
    ...detail,
    event: 'multiple_form_action',
    action: 'delete',
    result: 'step_changed',
    step: 1,
    total: 2
  };
  const batch = [
    ...blocked,
    decision,
    { ...decision, scanOrder: true },
    action,
    { ...action, result: 'marker_declined' },
    {
      ...detail,
      event: 'grid_handoff',
      row: 2,
      step: 1,
      result: 'release_unconfirmed'
    }
  ];
  const reply = await worker.append(ticket, batch);
  assert.equal(reply.success, true);
  const exported = await worker.manage('exportRecentActivity');
  assert.equal(exported.retained, batch.length);
  assert.equal(exported.rows[3].scanOrder, true);
  assert.equal(exported.rows[4].result, 'step_changed');
});

test('a carry report opens Debug in the background and only the extension page can export', async () => {
  const opened = [];
  const worker = fixture({ createTab: async (tab) => opened.push(tab) });
  const reportPage = { ...popup, url: `${popup.url}#carry-support` };
  assert.equal((await worker.manage('openCarrySupport')).success, false);
  assert.equal(
    (await worker.manage('openCarrySupport', { url: popup.url }, chart))
      .success,
    false
  );
  assert.equal(
    (await worker.manage('openCarrySupport', {}, chart)).success,
    true
  );
  assert.equal(opened.length, 1);
  assert.equal(opened[0].url, reportPage.url);
  assert.equal(opened[0].active, false);
  assert.equal(
    (await worker.manage('exportRecentActivity', {}, chart)).success,
    false
  );
  assert.equal(
    (await worker.manage('exportRecentActivity', {}, reportPage)).success,
    true
  );
});

test('Debug retains only the newest 3,000 rows across worker restarts', async () => {
  const sessionStorage = new Map();
  const worker = productionFixture({ sessionStorage });
  const ticket = await worker.open();
  const detail = {
    event: 'detail_action',
    operation: 2,
    mode: 'multiple',
    stage: 'detail',
    ms: 0,
    observedAt: Date.now(),
    version: 1,
    sequence: 1,
    input: replayInput(),
    action: 'fill',
    reason: 'candidate_ready',
    row: 1
  };
  assert.equal((await worker.append(ticket, [detail])).success, true);
  for (let start = 0; start < 3040; start += 32) {
    assert.equal(
      (
        await worker.append(
          ticket,
          Array.from({ length: 32 }, (_, n) => row(start + n))
        )
      ).success,
      true
    );
  }
  assert.equal(
    (await worker.append(ticket, [{ ...detail, sequence: 2 }])).success,
    true
  );
  const reopened = productionFixture({ sessionStorage });
  const exported = await reopened.manage('exportRecentActivity');
  assert.equal(exported.retained, 3000);
  assert.equal(exported.overwritten, 42);
  assert.equal(exported.rows[0].ms, 41);
  assert.equal(exported.rows.at(-2).ms, 3039);
  const decisions = exported.rows.filter(
    ({ event }) => event === 'detail_action'
  );
  assert.deepEqual(
    Array.from(decisions, ({ sequence }) => sequence),
    [2]
  );
  assert.equal((await reopened.manage('getRecentActivity')).retained, 3000);
});

test('export and disable are ordered with a delayed append, then old tickets are stale', async () => {
  const appending = Promise.withResolvers();
  const wait = Promise.withResolvers();
  const worker = productionFixture({
    async beforeSessionSet(values) {
      if (!Object.values(values)[0].rows?.length) return;
      appending.resolve();
      await wait.promise;
    }
  });
  const ticket = await worker.open();
  const append = worker.append(ticket, [row()]);
  await appending.promise;
  const exporting = worker.manage('exportRecentActivity');
  const disabling = worker.manage('setRecentActivity', { enabled: false });
  const staleAppend = worker.append(ticket, [row(1)]);
  wait.resolve();
  assert.equal((await append).success, true);
  assert.equal((await exporting).retained, 1);
  assert.equal((await disabling).retained, 0);
  assert.equal((await staleAppend).stale, true);
  assert.equal(
    (await worker.manage('setRecentActivity', { enabled: true })).enabled,
    true
  );
  assert.equal((await worker.append(ticket, [row()])).stale, true);
});

test('Debug export includes popup tray observations requested before it', async () => {
  const writing = Promise.withResolvers();
  const wait = Promise.withResolvers();
  const worker = productionFixture({
    async beforeSessionSet() {
      writing.resolve();
      await wait.promise;
    }
  });
  const record = (result) =>
    worker.manage('recordPopupTrayAction', {
      event: 'tray_use',
      mode: 'multiple',
      result
    });
  const before = record('selected');
  await writing.promise;
  const exporting = worker.manage('exportRecentActivity');
  const after = record('blocked');
  wait.resolve();

  const results = ({ rows }) =>
    Array.from(
      rows.filter(({ event }) => event === 'tray_use'),
      (row) => row.result
    );
  assert.equal((await before).success, true);
  assert.deepEqual(results(await exporting), ['selected']);
  assert.equal((await after).success, true);
  assert.deepEqual(results(await worker.manage('exportRecentActivity')), [
    'selected',
    'blocked'
  ]);
});

test('Debug exports the tray and committed removal events at the same write boundary', async () => {
  const queue = 'multiple_inject_queue_v1';
  const firstScan = '1795816890000-first';
  const secondScan = '1795816890001-second';
  const savingFirst = Promise.withResolvers();
  const formatting = Promise.withResolvers();
  let holdWrite = true;
  let holdExport = true;
  const worker = fixture({
    storage: { [queue]: [{ id: firstScan }, { id: secondScan }] },
    delayStorageSet(values, resume) {
      if (!holdWrite || !Object.hasOwn(values, queue)) return false;
      savingFirst.resolve(resume);
      return true;
    },
    delayStorageGet(keys, resume) {
      if (!holdExport || !keys?.includes('vaxlink_auto_resolve_funding_v1'))
        return false;
      formatting.resolve(resume);
      return true;
    }
  });
  const remove = (id) =>
    worker.manage('mutateQueue', {
      storageKey: queue,
      operation: 'remove',
      payload: { id }
    });
  const first = remove(firstScan);
  const finishFirst = await savingFirst.promise;
  const exporting = worker.manage('exportRecentActivity');
  const second = remove(secondScan);
  const nextTurn = () => new Promise((resolve) => setImmediate(resolve));
  const beganDuringWrite = await Promise.race([formatting.promise, nextTurn()]);
  holdWrite = false;
  finishFirst();
  const finishExport = await formatting.promise;
  const secondWhileFormatting = await Promise.race([second, nextTurn()]);
  holdExport = false;
  finishExport();
  const exported = await exporting;

  assert.equal(beganDuringWrite, undefined);
  assert.equal((await first).success, true);
  assert.equal(secondWhileFormatting?.success, true);
  const mutations = (output) =>
    output.rows.filter(({ event }) => event === 'tray_mutation');
  assert.equal(mutations(exported).length, 1);
  assert.equal(exported.trayAtExport.rows, 1);
  const laterExport = await worker.manage('exportRecentActivity');
  assert.equal(laterExport.trayAtExport.rows, 0);
  assert.equal(mutations(laterExport).length, 2);
  assert.equal(
    exported.trayAtExport.scans[0].scanRef,
    mutations(laterExport)[1].scanRef
  );
});

test('Debug storage can fail without delaying capture, and disabling preserves Local Activity', async () => {
  const appending = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  const worker = productionFixture({
    storage: { vaxlink_workflow_mode_v1: 'inventory' },
    async beforeSessionSet(values) {
      if (!Object.values(values)[0].rows?.length) return;
      appending.resolve();
      await waiting.promise;
      throw new Error('test write failure');
    }
  });
  try {
    const capture = worker.captureScannerScan({ rawText: '(10)TRAIN-01' });
    await appending.promise;
    assert.equal(
      (
        await Promise.race([
          capture,
          new Promise((resolve) => setImmediate(resolve))
        ])
      )?.queued,
      true
    );
    const report = await Promise.race([
      worker.manage('getAnalyticsExport'),
      new Promise((resolve) => setImmediate(resolve))
    ]);
    assert.equal(report?.data.rollup.workflows.inventory.liveScans, 1);
  } finally {
    waiting.resolve();
  }
  assert.equal(
    (await worker.manage('setRecentActivity', { enabled: false })).enabled,
    false
  );
  assert.equal(
    (await worker.captureScannerScan({ rawText: '(10)TRAIN-02' })).queued,
    true
  );
  assert.equal((await worker.manage('getRecentActivity')).retained, 0);
  const { data } = await worker.sendMessage({ action: 'getAnalyticsExport' });
  assert.equal(data.rollup.workflows.inventory.liveScans, 2);
  assert.equal(worker.storageData.get('inventory_scan_batch_v1').length, 2);
});

test('barcode problems and a funding prompt stay in Debug while Local Activity stays identifier-free', async () => {
  const catalogue = makeTestNvcBundle();
  addTestGtin(
    catalogue,
    catalogue.entry[0].resource.compose.include[0].concept[0],
    '00123456789012',
    '00000001'
  );
  const worker = fixture({ catalogue, storage: { [preference]: false } });
  const requests = [];
  const integration = createContentHarness({
    location: new URL(chartUrl),
    setTimeout: () => 1,
    clearTimeout() {}
  });
  const { context, storageListeners, windowListeners, storageReads } =
    integration;
  storageReads
    .find(({ keys }) => keys.includes('vaxlink_workflow_mode_v1'))
    .callback({});
  const toast = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll: () => []
  };
  const form = { isConnected: true, querySelectorAll: () => [] };
  Object.assign(context, {
    toast,
    getPanoramaAutofillForm: () => form,
    getPanoramaFormContext: () => ({ kind: 'provider_single', ready: true }),
    getPanoramaMultiStepIndicatorKey: () => '',
    getPanoramaAgentCandidates: () => ['Training vaccine'],
    showChartCatalogueNotice() {},
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    playAudioCue() {},
    isPanoramaImmunizationPage: () => true
  });
  vm.runInContext(
    'toastReviewSlot = {}; toastRoutineSlot = { querySelector: () => null }; toastFundingSlot = toast;',
    context
  );
  context.chrome.runtime.sendMessage = (message, done) => {
    if (message.action === 'checkScannerChart')
      return Promise.resolve({ success: true });
    const response = worker.sendMessage(message, chart);
    requests.push(done ? response.then(done) : response);
    return response;
  };
  context.applyAutofillSettings({ vaxlink_auto_resolve_funding_v1: false });
  const setDebug = async (enabled) => {
    await worker.manage('setRecentActivity', { enabled });
    for (const listener of storageListeners)
      listener({ [preference]: { newValue: enabled } }, 'local');
    await Promise.all(requests);
  };

  const malformed = ']d2(01)00012345600012(17)29SECRET';
  const lotless = ']d2(01)00012345600012(243)SAMPLE(99)SECRET10FALSE';
  for (const [enabled, lot] of [
    [false, 'TRAIN-OFF'],
    [true, 'TRAIN-ON']
  ]) {
    await setDebug(enabled);
    for (const [raw, status] of [
      [malformed, 'parse_error'],
      [lotless, 'missing_lot']
    ]) {
      const rejected = await deliverScannerScanToChart(integration, raw);
      assert.equal(rejected.status, status);
      if (status === 'missing_lot') {
        assert.equal(rejected.success, false);
        assert.equal(rejected.barcodeReason, 'packaging_component');
        assert.match(
          vm.runInContext('toastReviewSlot.innerHTML', context),
          /This packaging barcode has no lot number/
        );
      }
    }
    const result = await deliverScannerScanToChart(
      integration,
      `01001234567890121799123110${lot}\x1d21VALID-SERIAL`
    );
    assert.equal(result.activityRecording, enabled, result.error);
    assert.equal(result.pending, true, result.error);
    assert.match(toast.innerHTML, /Choose vaccine funding/);
    if (!enabled)
      assert.equal((await worker.manage('getRecentActivity')).retained, 0);
  }
  for (const listener of windowListeners.get('pagehide')) listener();
  await Promise.all(requests);
  const exported = await worker.manage('exportRecentActivity');
  const [
    badBarcode,
    noLookup,
    badScan,
    missingLot,
    noLot,
    lotlessScan,
    ...funding
  ] = exported.rows;
  assert.equal(badBarcode.reason, 'invalid_expiry');
  assert.equal(badBarcode.inputLength, malformed.length);
  assert.equal(badBarcode.identifiers.gtin, '00012345600012');
  assert.equal(noLookup.result, 'not_attempted');
  assert.equal(badScan.outcome, 'parse_error');
  assert.equal(missingLot.reason, 'packaging_component');
  assert.equal(missingLot.inputLength, lotless.length);
  assert.equal(noLot.result, 'no_lot');
  assert.equal(lotlessScan.outcome, 'missing_lot');
  assert.doesNotMatch(JSON.stringify(exported), /SECRET/);
  assert.deepEqual(
    Array.from(funding, (row) => row.event),
    ['barcode', 'nvc_lookup', 'detail_readback', 'funding_prompt', 'scan']
  );
  assert.equal(new Set(Array.from(funding, (row) => row.operation)).size, 1);
  assert.equal(funding[1].result, 'product_only');
  assert.equal(funding[1].nvc_lot_status, 'missing');
  assert.equal(funding[2].visible, 'missing');
  assert.equal(funding.at(-1).outcome, 'awaiting_verification');
  assert.deepEqual(structuredClone(funding[0].identifiers), {
    gtin: '00123456789012',
    lot: 'TRAIN-ON',
    expiry: '12/31/2099'
  });
  assert.match(funding[0].barcode, /TRAIN-ON\x1d21VALID-SERIAL$/);
  await setDebug(false);
  const { data } = await worker.sendMessage({ action: 'getAnalyticsExport' });
  assert.deepEqual(structuredClone(data.rollup.parsing), {
    success: 2,
    error: 2,
    missingLot: 2
  });
  assert.deepEqual(structuredClone(data.rollup.lookup), {
    success: 0,
    error: 0
  });
  assert.equal(data.rollup.funding.prompts, 2);
  assert.equal(data.rollup.autofill.attempts, 2);
  assert.equal(data.rollup.autofill.failure, 0);
  assert.doesNotMatch(
    JSON.stringify(data),
    /TRAIN-ON|TRAIN-OFF|00123456789012|SECRET|VALID-SERIAL/
  );
});

test('clearing local activity rejects an old Debug batch and creates a new recording', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  await worker.captureScannerScan({ rawText: '(01)00012345600012' });
  const before = await worker.manage('getAnalyticsExport');
  assert.equal(before.data.rollup.parsing.missingLot, 1);
  const trace = await worker.manage('exportRecentActivity');
  assert.ok(trace.rows.some(({ event }) => event === 'barcode'));

  const reset = await worker.manage('clearLocalActivity', { confirmed: true });
  assert.equal(reset.success, true);
  const prompt = {
    event: 'funding_prompt',
    reason: 'both',
    operation: 1,
    ms: 0,
    mode: 'single',
    stage: 'detail'
  };
  assert.equal((await worker.append(ticket, [prompt])).stale, true);
  const freshTicket = await worker.open();
  assert.notEqual(freshTicket.token, ticket.token);
  assert.equal((await worker.append(freshTicket, [prompt])).success, true);
  const after = await worker.manage('exportRecentActivity');
  assert.deepEqual(
    Array.from(after.rows, (row) => row.event),
    ['funding_prompt']
  );
  assert.equal((await worker.manage('getAnalyticsExport')).data.daysTracked, 0);
});

test('detailed Debug checks retain statuses under the byte cap and reject field values', async () => {
  const worker = fixture();
  const ticket = await worker.open();
  const statuses = {
    date: 'not_requested',
    time: 'not_requested',
    reason: 'not_requested',
    consent: 'not_requested'
  };
  const check = {
    event: 'check',
    operation: 999999,
    ms: 86000000,
    mode: 'inventory',
    stage: 'detail',
    wake: 'fallback',
    agent: 'not_requested',
    lot: 'not_requested',
    trade: 'not_requested',
    deferred: 'not_requested',
    deferredCheck: { before: statuses, after: statuses }
  };
  assert.equal(
    (
      await worker.append(ticket, [
        {
          ...check,
          deferredCheck: {
            before: statuses,
            after: { ...statuses, time: '09:30' }
          }
        }
      ])
    ).success,
    false
  );
  const observation = {
    event: 'detail_readback',
    operation: 1,
    ms: 10,
    mode: 'multiple',
    stage: 'detail',
    funding: 'PUBLICLY_FUNDED',
    native: 'requested',
    visible: 'blank',
    time: 'partial',
    changed: ['lot', 'label']
  };
  assert.equal(
    (await worker.append(ticket, [{ ...observation, time: '09:30' }])).success,
    false
  );
  assert.equal(
    (
      await worker.append(ticket, [
        { ...observation, changed: ['patient text'] }
      ])
    ).success,
    false
  );
  for (let start = 0; start < 3000; start += 32) {
    const count = Math.min(32, 3000 - start);
    assert.equal(
      (await worker.append(ticket, Array(count).fill(check))).success,
      true
    );
  }
  const exported = await worker.manage('exportRecentActivity');
  const saved = worker.storageData.get('vaxlink_recent_activity_v1');
  const bytes = Buffer.byteLength(JSON.stringify(saved));
  assert.ok(
    exported.retained < 3000,
    'the byte cap evicts rows before the count cap'
  );
  assert.equal(exported.retained + exported.overwritten, 3000);
  assert.ok(bytes <= 1024 * 1024);
  assert.ok(
    Buffer.byteLength(
      JSON.stringify({
        ...saved,
        rows: [saved.rows[0], ...saved.rows],
        overwritten: saved.overwritten - 1
      })
    ) >
      1024 * 1024,
    'the byte cap keeps as many rows as fit'
  );
});

test('Debug keeps the observed routing reason when a chart has no delivery token', async () => {
  const logged = Promise.withResolvers();
  const worker = productionFixture({
    buildId: 'training-build',
    storage: {
      vaxlink_workflow_mode_v1: 'single',
      vaxlink_administered_datetime_autofill_v1: false,
      vaxlink_administered_time_autofill_v1: true,
      vaxlink_grid_scan_autofill_v1: false,
      vaxlink_grid_detail_autofill_v1: null,
      vaxlink_reason_consent_autofill_v1: false,
      vaxlink_reason_autofill_v1: null,
      vaxlink_consent_autofill_v1: true,
      vaxlink_immunization_notes_enabled_v1: true,
      vaxlink_immunization_notes_text_v1: 'Sample directive for export test',
      vaxlink_auto_resolve_funding_v1: false,
      vaxlink_drain_immunization_tray_v1: false
    },
    tabs: [{ id: 4, active: true, url: chartUrl }],
    tabResponse: {
      supported: true,
      contextToken: null,
      ready: false,
      formContext: {
        kind: 'unknown',
        ready: false,
        blockedBy: 'form_missing_or_ambiguous'
      },
      buildAtLoad: {
        name: 'VaxLink',
        version: '1.1.5',
        versionName: '1.2.0-alpha',
        fingerprint: 'training-build'
      }
    },
    beforeSessionSet(values) {
      if (Object.values(values)[0].rows?.some(({ event }) => event === 'scan'))
        logged.resolve();
    }
  });
  const result = await worker.captureScannerScan({ rawText: '(10)TRAINING' });
  assert.equal(result.queuedToWorkflow, true);
  await logged.promise;
  worker.storageData.set('vaxlink_workflow_mode_v1', 'inventory');
  const exported = await worker.manage('exportRecentActivity');
  assert.equal(exported.build.fingerprint, 'training-build');
  const scan = exported.rows.find(({ event }) => event === 'scan');
  const routes = structuredClone(scan?.routing);
  assert.deepEqual(routes, {
    workflow: 'immunization',
    form: 'unknown',
    formBlockedBy: 'form_missing_or_ambiguous',
    chartReady: false,
    formReady: false,
    singleAutofill: true,
    gridAutofill: false
  });
  assert.equal(exported.settingsAtExport.workflow, 'inventory');
  assert.deepEqual(structuredClone(exported.settingsAtExport.autofill), {
    singleImmunization: true,
    multipleImmunizationsGrid: false,
    multipleImmunizationsDetails: true,
    administrationDate: false,
    administrationTime: true,
    routineReason: false,
    consentObtained: true,
    immunizationNotes: true,
    autoResolveFunding: false,
    drainImmunizationTray: false
  });
  assert.doesNotMatch(JSON.stringify(scan), /TRAINING|ehealthontario/);
  assert.doesNotMatch(
    JSON.stringify(exported),
    /Sample directive for export test/
  );
});

test('an expired scan on the Multiple grid is traced before chart entry', async () => {
  const logged = Promise.withResolvers();
  const worker = productionFixture({
    buildId: 'training-build',
    tabs: [{ id: 4, active: true, url: chartUrl }],
    tabResponse: {
      supported: true,
      contextToken: 'training-grid',
      formContext: { kind: 'multiple_grid', ready: true }
    },
    beforeSessionSet(values) {
      if (Object.values(values)[0].rows?.some(({ event }) => event === 'stop'))
        logged.resolve();
    }
  });
  const result = await worker.captureScannerScan({
    rawText: '01001234567890121700010110TRAINING'
  });
  assert.equal(result.response?.status, 'expired');
  await logged.promise;
  const { rows } = await worker.manage('exportRecentActivity');
  assert.equal(
    rows.find(({ event }) => event === 'scan').routing.form,
    'multiple_grid'
  );
  assert.equal(
    rows.find(({ event }) => event === 'nvc_lookup').result,
    'not_found'
  );
  const stop = rows.find(({ event }) => event === 'stop');
  assert.equal(stop.reason, 'expired');
  assert.equal(stop.mode, 'multiple');
  assert.equal(stop.stage, 'none');
});

test('a packaging scan reaches the Multiple grid only as missing lot feedback', async () => {
  const logged = Promise.withResolvers();
  const worker = productionFixture({
    buildId: 'training-build',
    tabs: [{ id: 4, active: true, url: chartUrl }],
    tabResponse: {
      supported: true,
      contextToken: 'training-grid',
      formContext: { kind: 'multiple_grid', ready: true }
    },
    beforeSessionSet(values) {
      if (Object.values(values)[0].rows?.some(({ event }) => event === 'scan'))
        logged.resolve();
    }
  });
  const result = await worker.captureScannerScan({
    rawText: '0100012345600012243SAMPLE\x1d99SECRET10FALSE'
  });
  assert.equal(result.response?.status, 'missing_lot');
  assert.equal(result.response?.barcodeReason, 'packaging_component');
  assert.equal(result.routed, false);
  assert.equal(result.queuedToWorkflow, false);
  assert.equal(
    worker.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkGridScanCaptured'
    ),
    false
  );
  await logged.promise;
  const { rows } = await worker.manage('exportRecentActivity');
  assert.equal(
    rows.find(({ event }) => event === 'scan').outcome,
    'missing_lot'
  );
  assert.equal(
    rows.find(({ event }) => event === 'nvc_lookup').result,
    'no_lot'
  );
  assert.doesNotMatch(JSON.stringify(rows), /SAMPLE|FALSE/);
});

test('resetting Debug discards buffered chart events and keeps recording in the open production chart', async () => {
  const worker = productionFixture({});
  const { context, storageListeners } = createContentHarness({
    setTimeout: () => 1,
    clearTimeout() {}
  });
  const sent = [];
  context.chrome.runtime.sendMessage = (message) => {
    const reply = worker.sendMessage(message, chart);
    sent.push(reply);
    return reply;
  };
  for (const listener of storageListeners) {
    worker.context.chrome.storage.onChanged.addListener(listener);
    listener({ [preference]: { newValue: true } }, 'local');
  }
  await Promise.all(sent);
  const recorder = vm.runInContext('chartActivity', context);
  const prior = recorder.begin('single', 'none');
  recorder.record(prior, 'scan', { decision: 'accepted' });
  const result = await worker.manage('resetSelectedData', {
    sections: ['debug'],
    confirmed: true
  });
  assert.equal(result.success, true);
  await Promise.all(sent);
  assert.equal(recorder.isCurrent(prior), false);
  assert.equal(worker.storageData.get(preference), true);
  const next = recorder.begin('multiple', 'none');
  recorder.record(next, 'scan', { decision: 'accepted' });
  recorder.flush();
  await Promise.all(sent);
  const { rows } = await worker.manage('exportRecentActivity');
  assert.deepEqual(
    Array.from(rows, (row) => row.mode),
    ['multiple']
  );
});
