import assert from 'node:assert/strict';
import test from 'node:test';
import { LONG_RANGE_PROFILE_ID } from '../extension/scanner/scanner-daemon-shared.js';

import {
  createBackgroundHarness,
  makeTestNvcBundle,
  popupSender
} from './helpers/clinic-sim.js';

const EMPTY_BUNDLE = makeTestNvcBundle();
const MULTIPLE_KEY = 'multiple_inject_queue_v1';
const INVENTORY_KEY = 'inventory_scan_batch_v1';
const PENDING_KEY = 'vaxlink_pending_scan_inbox_v1';

function makeScan(capturedAt) {
  return {
    type: 'vaxlink.scan',
    rawText: '01001234567890121727123110LOCKLOT1',
    source: 'web-serial',
    capturedAt
  };
}

test('locked captures from a saved Multiple preference each go straight to the tray', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'multiple' },
    tabs: [
      {
        id: 44,
        windowId: 9,
        active: true,
        currentWindow: true,
        url: 'https://www.panorama.prod.ehealthontario.ca/phsdsm/ImmsWeb/pages/recordImms/recordImms.xhtml'
      }
    ]
  });

  const first = await harness.captureScannerScan(
    makeScan('2026-07-28T12:00:00.000Z')
  );
  const second = await harness.captureScannerScan(
    makeScan('2026-07-28T12:00:01.000Z')
  );

  assert.equal(first.success, true);
  assert.equal(first.locked, true);
  assert.equal(first.pinnedTabId, 44);
  assert.equal(
    second.queueSizeAfter,
    2,
    'two deliberate identical scans must both survive lock capture'
  );

  const rows = harness.storageData.get(MULTIPLE_KEY);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].captured_while_locked, true);
  assert.equal(rows[0].lock_session_tab_id, 44);
  assert.equal(rows[0].lock_session_id, rows[1].lock_session_id);
  assert.equal(harness.storageData.has(PENDING_KEY), false);
});

test('scans captured while Windows is locked in Single mode go to the tray', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'single' },
    tabs: [
      {
        id: 44,
        windowId: 9,
        active: true,
        currentWindow: true,
        url: 'https://www.panorama.prod.ehealthontario.ca/phsdsm/ImmsWeb/pages/recordImms/recordImms.xhtml'
      }
    ]
  });

  const response = await harness.captureScannerScan(
    makeScan('2026-07-28T12:05:00.000Z')
  );

  assert.equal(response.success, true);
  assert.equal(response.locked, true);
  assert.equal(response.workflow, 'immunization');
  assert.equal(response.queueSizeAfter, 1);
  assert.equal(harness.storageData.has(PENDING_KEY), false);
  assert.equal(harness.storageData.get(MULTIPLE_KEY)[0].remaining_doses, 1);
  assert.equal(
    harness.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ),
    false
  );
});

test('an unlocked scan is not mislabeled as a locked queue record', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'active'
  });
  const response = await harness.captureScannerScan(
    makeScan('2026-07-28T12:10:00.000Z')
  );

  assert.equal(response.success, true);
  assert.equal(response.locked, undefined);
  assert.equal(
    harness.storageData.get(MULTIPLE_KEY)[0].captured_while_locked,
    undefined
  );
});

test('an upgraded Multiple preference goes to the tray unless there is a confirmed chart', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'active',
    storage: { vaxlink_workflow_mode_v1: 'multiple' },
    tabs: [
      {
        id: 44,
        active: true,
        currentWindow: true,
        url: 'https://www.panorama.prod.ehealthontario.ca/phsdsm/ImmsWeb/pages/recordImms/recordImms.xhtml'
      }
    ],
    tabResponse: { accepted: true, success: true }
  });

  const response = await harness.captureScannerScan(
    makeScan('2026-07-28T12:15:00.000Z')
  );

  assert.equal(response.success, true);
  assert.equal(response.queuedToWorkflow, true);
  assert.equal(response.workflow, 'immunization');
  assert.equal(harness.storageData.get(MULTIPLE_KEY).length, 1);
  assert.equal(
    harness.tabMessages.some(
      ({ message }) => message.action === 'vaxlinkScanCaptured'
    ),
    false
  );
});

test('a rapid locked scanner burst cannot lose tray rows to storage races', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'multiple' }
  });
  const scans = Array.from({ length: 20 }, (_, index) =>
    harness.captureScannerScan({
      ...makeScan(`2026-07-28T12:20:${String(index).padStart(2, '0')}.000Z`),
      rawText: `01001234567890121727123110BURST${String(index).padStart(2, '0')}`
    })
  );

  const responses = await Promise.all(scans);
  assert.equal(
    responses.every((response) => response.success && response.locked),
    true
  );
  const rows = harness.storageData.get(MULTIPLE_KEY);
  assert.equal(rows.length, 20);
  assert.equal(new Set(rows.map((row) => row.lock_session_id)).size, 1);
});

test('Inventory captures stay in Inventory while the machine is locked', async () => {
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'locked',
    storage: { vaxlink_workflow_mode_v1: 'inventory' }
  });
  const response = await harness.captureScannerScan(
    makeScan('2026-07-28T12:25:00.000Z')
  );
  assert.equal(response.locked, true);
  assert.equal(response.workflow, 'inventory');
  assert.equal(
    harness.storageData.get(INVENTORY_KEY)[0].captured_while_locked,
    true
  );
  assert.equal(harness.storageData.has(PENDING_KEY), false);
});

const LOCK_SESSION_KEY = 'vaxlink_scanner_lock_session_v1';
const STATUS_KEY = 'vaxlink_scanner_status_snapshot_v1';

function delayFirstLock() {
  let signal;
  const started = new Promise((resolve) => (signal = resolve));
  let delayed = false;
  return {
    started,
    delayStorageSet(values, resume) {
      if (delayed || values[LOCK_SESSION_KEY]?.state !== 'locked') return;
      delayed = true;
      signal(resume);
      return true;
    }
  };
}

for (const [workflow, storageKey] of [
  ['immunization', MULTIPLE_KEY],
  ['inventory', INVENTORY_KEY]
]) {
  test(`${workflow} preserves repeated captures when unlock overtakes lock storage`, async () => {
    const lock = delayFirstLock();
    const harness = createBackgroundHarness(EMPTY_BUNDLE, {
      idleState: 'active',
      storage: { vaxlink_workflow_mode_v1: workflow },
      delayStorageSet: lock.delayStorageSet
    });
    harness.setIdleState('locked');
    const resume = await lock.started;
    const scans = [
      harness.captureScannerScan(makeScan('2026-07-28T12:25:00.000Z')),
      harness.captureScannerScan(makeScan('2026-07-28T12:25:01.000Z'))
    ];
    harness.setIdleState('active');
    resume();

    const responses = await Promise.all(scans);
    assert.ok(
      responses.every((response) => response.success && response.locked)
    );
    const session = harness.storageData.get(LOCK_SESSION_KEY);
    const rows = harness.storageData.get(storageKey);
    assert.equal(session.state, 'active');
    assert.equal(rows.length, 2);
    assert.ok(rows.every((row) => row.lock_session_id === session.id));
    assert.equal(
      harness.tabMessages.some(
        ({ message }) => message.action === 'vaxlinkScanCaptured'
      ),
      false
    );
  });
}

test('a reader interruption received while locked survives a delayed lock and unlock without captures', async () => {
  const lock = delayFirstLock();
  const harness = createBackgroundHarness(EMPTY_BUNDLE, {
    idleState: 'active',
    storage: { [STATUS_KEY]: { state: 'connected' } },
    delayStorageSet: lock.delayStorageSet
  });
  harness.setIdleState('locked');
  const resume = await lock.started;
  const status = harness.sendMessage({
    target: 'scannerDaemonBackground',
    action: 'scannerDaemon.statusUpdate',
    status: { state: 'recovering' }
  });
  harness.setIdleState('active');
  resume();

  assert.equal((await status).success, true);
  const session = harness.storageData.get(LOCK_SESSION_KEY);
  assert.equal(session.state, 'active');
  assert.equal(session.interrupted, true);
  assert.equal(harness.storageData.has(PENDING_KEY), false);
  assert.equal(harness.storageData.has(INVENTORY_KEY), false);
});

function resumeFixture(kind = 'multiple_grid', extra = {}) {
  const tab = {
    id: 44,
    windowId: 9,
    active: true,
    url: 'https://www.panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/chart'
  };
  const anchor = '9d57447b-9d52-45cc-ac31-fcf702201787';
  const reply = {
    anchor,
    kind,
    ready: true,
    buildAtLoad: {
      name: 'VaxLink Alpha',
      version: '1.1.5',
      versionName: '1.2.0-alpha'
    }
  };
  const worker = createBackgroundHarness(makeTestNvcBundle('LOCKLOT1'), {
    tabs: [tab],
    tabResponse: reply,
    ...extra
  });
  const sender = {
    id: 'vaxlink-test',
    tab,
    url: tab.url,
    frameId: 0,
    documentId: 'original-document'
  };
  return {
    worker,
    reply,
    sender,
    capture: (data = {}) =>
      worker.captureScannerScan({ ...makeScan(), ...data }),
    offer: (capacity = 3, from = sender, retrySessionId, review) =>
      worker.sendMessage(
        {
          action: 'getLockedScanResume',
          anchor,
          kind,
          capacity,
          retrySessionId,
          ...(review && { review }),
          ...(reply.pauseAnchor && { pauseAnchor: reply.pauseAnchor })
        },
        from
      ),
    claim: ({ sessionId, captureId, manual }, from = sender) =>
      worker.sendMessage(
        {
          action: 'resumeLockedScan',
          anchor,
          kind,
          sessionId: manual ? sessionId : 'recent-tray',
          captureId,
          ...(!manual && { review: true }),
          ...(manual && { manual, pauseAnchor: reply.pauseAnchor }),
          token: crypto.randomUUID()
        },
        from
      )
  };
}

test('unwitnessed lock scans can be selected for review for 30 minutes after capture', async () => {
  const tabs = [];
  const { worker, sender, capture, offer, claim, reply } = resumeFixture(
    'multiple_grid',
    { tabs }
  );
  tabs.push(sender.tab);
  worker.setIdleState('locked');
  await capture({
    capturedAt: new Date(Date.now() - 31 * 60_000).toISOString()
  });
  await capture();
  await capture();
  worker.setIdleState('active');
  const { review } = await offer(2, sender, undefined, true);
  const tray = worker.storageData.get(MULTIPLE_KEY);
  assert.deepEqual(
    Array.from(review, ({ id }) => id),
    [tray[1].id, tray[2].id]
  );
  assert.ok(review.every(({ lot, label }) => lot && label));
  assert.equal(
    (await offer(2, sender, undefined, true)).autoSessionId,
    undefined
  );

  assert.equal(
    (
      await worker.sendMessage(
        {
          action: 'resumeLockedScan',
          anchor: reply.anchor,
          kind: reply.kind,
          sessionId: tray[2].lock_session_id,
          captureId: tray[2].id,
          token: crypto.randomUUID()
        },
        sender
      )
    ).success,
    false
  );
  const confirm = (captureId) => claim({ captureId });
  tabs.push({ ...sender.tab, id: sender.tab.id + 1, active: false });
  assert.equal((await confirm(tray[2].id)).success, false);
  tabs.pop();
  await offer(2, sender, undefined, true);
  const afterTabClose = await offer(2, sender, undefined, true);
  assert.equal(afterTabClose.review.length, 2);

  // The first selection expires while the checklist is open.
  tray[1].scanned_at = new Date(Date.now() - 30 * 60_000).toISOString();
  assert.equal((await confirm(tray[1].id)).success, false);
  assert.equal((await confirm(tray[2].id)).success, true);
  const saved = worker.storageData.get(MULTIPLE_KEY);
  assert.equal(saved[1].dose_reservations, undefined);
  assert.equal(saved[1].remaining_doses, 1);
  assert.equal(saved[2].dose_reservations.length, 1);
});

test('automatic unlock needs a complete batch from one uninterrupted lock', async () => {
  const { worker, sender, capture, offer, reply } = resumeFixture();
  const review = (capacity) => offer(capacity, sender, undefined, true);
  await review(2);
  worker.setIdleState('locked');
  await capture();
  await capture();
  worker.setIdleState('active');
  assert.equal((await review(1)).autoSessionId, undefined);
  const batch = await review(2);
  assert.ok(batch.autoSessionId);
  const claim = (index) =>
    worker.sendMessage(
      {
        action: 'resumeLockedScan',
        anchor: reply.anchor,
        kind: reply.kind,
        captureId: batch.review[index].id,
        token: crypto.randomUUID(),
        sessionId: 'recent-tray',
        review: true,
        autoSessionId: batch.autoSessionId
      },
      sender
    );
  assert.equal((await claim(1)).success, false);
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  const mixed = await review(3);
  assert.equal(mixed.review.length, 3);
  assert.equal(mixed.autoSessionId, undefined);
  assert.equal((await claim(0)).success, false);
  const dismiss = {
    action: 'keepLockedScansInTray',
    anchor: reply.anchor,
    kind: reply.kind,
    ids: [batch.review[0].id]
  };
  assert.equal(
    (await worker.sendMessage(dismiss, { ...sender, frameId: 3 })).success,
    false
  );
  assert.equal(
    (await worker.sendMessage({ ...dismiss, ids: [null] }, sender)).success,
    false
  );
  assert.equal((await review(3)).review.length, 3);
  assert.equal((await worker.sendMessage(dismiss, sender)).success, true);
  assert.equal((await review(3)).review.length, 2);
  assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 3);
});

test('a Single form replacement during lookup preserves the selected locked scan for review', async () => {
  const { worker, sender, capture, offer, claim, reply } =
    resumeFixture('provider_single');
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  const { review } = await offer(1, sender, undefined, true);
  const [original] = worker.storageData.get(MULTIPLE_KEY);
  assert.equal(review[0].id, original.id);

  const started = Promise.withResolvers();
  const lookup = Promise.withResolvers();
  worker.context.lookupVaccineInfo = () => {
    started.resolve();
    return lookup.promise;
  };
  const pending = claim({ captureId: original.id });
  await started.promise;
  reply.anchor = crypto.randomUUID();
  lookup.resolve(null);
  assert.equal((await pending).success, false);
  const [saved] = worker.storageData.get(MULTIPLE_KEY);
  assert.equal(saved.dose_reservations, undefined);
  assert.equal(saved.locked_resume_order, original.locked_resume_order);
});

test('scans from an ordinary pause and a later lock wait together for one confirmed grid', async () => {
  let focused = true;
  const options = {
    sessionStorage: new Map(),
    windows: {
      async getLastFocused() {
        return { focused, tabs: [fixture.sender.tab] };
      }
    }
  };
  let fixture = resumeFixture('multiple_grid', options);
  const pauseAnchor = crypto.randomUUID();
  fixture.reply.pauseAnchor = pauseAnchor;
  assert.equal((await fixture.offer()).count, 0);
  focused = false;
  const first = await fixture.capture();
  assert.equal(first.queued, true);
  const delayedFocus = await fixture.offer();
  assert.ok(delayedFocus.retrySessionId);
  assert.equal(delayedFocus.count, 0);
  focused = true;
  fixture.reply.ready = false;
  assert.equal((await fixture.offer()).count, 0);
  fixture.reply.ready = true;
  assert.equal(
    (await fixture.offer(2, fixture.sender, delayedFocus.retrySessionId))
      .manual,
    true
  );
  const debug = await fixture.worker.sendMessage(
    { action: 'exportRecentActivity' },
    popupSender
  );
  const scanRef = debug.trayAtExport.scans[0].scanRef;
  assert.match(scanRef, /^[0-9a-f]{16}$/);
  for (const [event, result] of [
    ['scan', undefined],
    ['tray_mutation', 'waiting_grid'],
    ['locked_resume_offer', 'anchor_busy']
  ])
    assert.ok(
      debug.rows.some(
        (row) =>
          row.event === event &&
          row.result === result &&
          row.scanRef === scanRef
      ),
      event
    );
  focused = false;
  assert.equal((await fixture.capture()).duplicate_ignored, true);
  fixture.worker.setIdleState('locked');
  await Promise.all([fixture.capture(), fixture.capture()]);
  fixture.worker.setIdleState('active');
  await fixture.offer();
  focused = true;
  const rows = fixture.worker.storageData.get(MULTIPLE_KEY);
  const ids = Array.from(rows, (row) => row.id);
  assert.equal(new Set(ids).size, 3);
  fixture = resumeFixture('multiple_grid', {
    ...options,
    storage: Object.fromEntries(fixture.worker.storageData)
  });
  fixture.reply.pauseAnchor = pauseAnchor;
  const offer = await fixture.offer(2);
  assert.equal(offer.manual, true);
  assert.equal(offer.total, 3);
  assert.deepEqual(Array.from(offer.ids), ids.slice(0, 2));
  assert.equal(
    (await fixture.claim({ ...offer, captureId: ids[2] })).success,
    false
  );
  const claims = await Promise.all([
    fixture.claim(offer),
    fixture.claim(offer)
  ]);
  assert.equal(claims.filter((reply) => reply.success).length, 1);
  assert.equal((await fixture.offer()).captureId, ids[1]);
  fixture.reply.pauseAnchor = crypto.randomUUID();
  assert.equal((await fixture.offer()).count, 0);
  assert.equal(fixture.worker.storageData.get(MULTIPLE_KEY).length, 3);
});

test('a scan arriving during a manual claim stays outside the confirmed batch', async () => {
  let focused = true;
  let holdClaim = false;
  const anchorRead = Promise.withResolvers();
  const fixture = resumeFixture('multiple_grid', {
    windows: {
      async getLastFocused() {
        return { focused, tabs: [fixture.sender.tab] };
      }
    },
    delayTabMessage(_tab, message, reply) {
      if (!holdClaim || message.action !== 'getLockedScanAnchor') return false;
      holdClaim = false;
      anchorRead.resolve(reply);
      return true;
    }
  });
  fixture.reply.pauseAnchor = crypto.randomUUID();
  await fixture.offer();
  focused = false;
  await fixture.capture({
    capturedAt: new Date(Date.now() - 10_000).toISOString()
  });
  focused = true;
  const confirmed = await fixture.offer();
  holdClaim = true;
  const claim = fixture.claim(confirmed);
  const releaseAnchor = await anchorRead.promise;
  Object.assign(fixture.reply, {
    resumingGrid: true,
    supported: true,
    contextToken: 'original',
    formContext: { kind: 'multiple_grid', ready: true }
  });
  const later = fixture.capture();
  releaseAnchor();
  assert.equal((await claim).success, true);
  assert.equal((await later).queued, true);
  const [first, second] = fixture.worker.storageData.get(MULTIPLE_KEY);
  assert.equal(first.id, confirmed.captureId);
  assert.ok(first.dose_reservations.length);
  assert.equal(second.dose_reservations, undefined);
  assert.equal((await fixture.offer()).captureId, second.id);
});

test('only a live scan held before its chart message can be offered after focus returns', async () => {
  for (const dispatch of ['before', 'after']) {
    let focused = true;
    let messages = 0;
    const fixture = resumeFixture('multiple_grid', {
      windows: {
        async getLastFocused() {
          return { focused, tabs: [fixture.sender.tab] };
        }
      },
      delayStorageSet(values) {
        if (
          dispatch === 'before' &&
          values[MULTIPLE_KEY]?.[0]?.grid_pause?.dispatch
        )
          focused = false;
        return false;
      },
      delayTabMessage(_tabId, message) {
        if (message.action === 'vaxlinkGridScanCaptured') {
          messages++;
          focused = false;
        }
        return false;
      }
    });
    Object.assign(fixture.reply, {
      pauseAnchor: crypto.randomUUID(),
      supported: true,
      contextToken: 'original',
      formContext: { kind: 'multiple_grid', ready: true }
    });
    await fixture.offer();
    await fixture.capture();
    assert.equal(messages, dispatch === 'before' ? 0 : 1);
    focused = true;
    assert.equal((await fixture.offer()).count, dispatch === 'before' ? 1 : 0);
    assert.equal(fixture.worker.storageData.get(MULTIPLE_KEY).length, 1);
  }
});

test('three locked grid captures hand off individually, even with identical barcodes and duplicate claims', async () => {
  const { worker, sender, capture, offer, claim } = resumeFixture();
  worker.storageData.set('vaxlink_grid_detail_autofill_v1', false);
  await offer();
  worker.setIdleState('locked');
  await Promise.all([capture(), capture(), capture()]);
  const ids = Array.from(worker.storageData.get(MULTIPLE_KEY), (row) => row.id);
  assert.equal(new Set(ids).size, 3);
  worker.setIdleState('active');
  const first = await offer(2);
  assert.equal(first.count, 2);
  assert.equal(first.captureId, ids[0]);
  assert.equal(
    (await claim(first, { ...sender, documentId: 'replacement' })).success,
    false
  );
  const results = await Promise.all([claim(first), claim(first)]);
  assert.equal(results.filter(({ success }) => success).length, 1);
  const accepted = [results.find(({ success }) => success)];
  accepted.push(await claim(await offer()), await claim(await offer()));
  assert.deepEqual(
    accepted.map((entry) => entry.recordId),
    ids
  );
  const tray = worker.storageData.get(MULTIPLE_KEY);
  for (const [index, record] of tray.entries()) {
    assert.equal(record.dose_reservations[0].token, accepted[index].token);
    assert.equal(record.dose_reservations[0].documentId, sender.documentId);
    assert.equal(record.remaining_doses, 1);
  }
  assert.equal(worker.storageData.has(PENDING_KEY), false);
  assert.equal((await offer()).count, 0);
});

test('ordinary Use and Resume cannot reserve the same locked dose', async () => {
  const { worker, sender, capture, offer, claim } = resumeFixture();
  await offer();
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  const selection = await offer();
  const token = crypto.randomUUID();
  const mutation = {
    action: 'mutateQueue',
    storageKey: MULTIPLE_KEY,
    payload: { id: selection.captureId, token }
  };
  const [use, resumed] = await Promise.all([
    worker.sendMessage({ ...mutation, operation: 'reserve_dose' }, sender),
    claim(selection)
  ]);
  assert.equal(Number(use.success) + Number(resumed.success), 1);
  const stop = await worker.sendMessage(
    {
      ...mutation,
      operation: 'stop_dose',
      payload: {
        ...mutation.payload,
        token: resumed.token || token,
        written: false
      }
    },
    sender
  );
  assert.equal(stop.success, true);
  assert.equal((await offer()).count, 0);
  const [dose] = worker.storageData.get(MULTIPLE_KEY);
  assert.equal(dose.remaining_doses, 1);
  assert.equal(dose.dose_reservations, undefined);
});

test('a Single offer waits for a locked second capture when unlock overtakes its write', async () => {
  let finishSecond;
  let started;
  const secondStarted = new Promise((resolve) => (started = resolve));
  const { worker, capture, offer } = resumeFixture('provider_single', {
    delayStorageSet(values, resume) {
      if (values[MULTIPLE_KEY]?.length !== 2 || finishSecond) return false;
      finishSecond = resume;
      started();
      return true;
    }
  });
  await offer();
  worker.setIdleState('locked');
  await capture();
  const second = capture();
  await secondStarted;
  worker.setIdleState('active');
  const afterUnlock = offer();
  finishSecond();
  await second;
  assert.equal((await afterUnlock).count, 0);
  assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 2);
  assert.equal(worker.storageData.has(PENDING_KEY), false);
});

test('only the original eligible lock session can recheck a delayed window focus', async () => {
  let focused = true;
  const { worker, sender, capture, offer } = resumeFixture('provider_single', {
    windows: {
      async getLastFocused() {
        return { focused, tabs: [sender.tab] };
      }
    }
  });
  await offer();
  worker.setIdleState('locked');
  await capture();
  focused = false;
  worker.setIdleState('active');

  const first = await offer();
  assert.equal(first.count, 0);
  assert.equal(
    first.retrySessionId,
    worker.storageData.get(LOCK_SESSION_KEY).id
  );
  assert.equal(
    (await offer(1, sender, first.retrySessionId)).retrySessionId,
    undefined
  );
  assert.equal(
    (await offer(1, { ...sender, documentId: 'changed-document' }))
      .retrySessionId,
    undefined
  );

  focused = true;
  assert.equal((await offer(1, sender, first.retrySessionId)).count, 1);
  assert.equal(
    worker.storageData.get(MULTIPLE_KEY)[0].dose_reservations,
    undefined
  );
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  assert.equal((await offer(1, sender, first.retrySessionId)).count, 0);
  assert.equal((await offer(1)).count, 1);

  const { rows } = await worker.sendMessage(
    { action: 'exportRecentActivity' },
    popupSender
  );
  const reasons = rows
    .filter(({ event }) => event === 'locked_resume_offer')
    .map(({ result }) => result);
  assert.ok(reasons.includes('inactive_chart'));
  assert.ok(reasons.includes('lock_session_changed'));
});

test('returning to a Single tab after switching away requires review', async () => {
  const { worker, sender, capture, offer } = resumeFixture('provider_single');
  await offer(1);
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  worker.activateTab(sender.tab.id + 1, sender.tab.windowId);
  worker.activateTab(sender.tab.id, sender.tab.windowId);
  const result = await offer(1, sender, undefined, true);
  assert.equal(result.autoSessionId, undefined);
  assert.equal(result.review.length, 1);
});

test('a Single lock claim checks the Single autofill preference again before reserving', async () => {
  const { worker, capture, offer, claim } = resumeFixture('provider_single');
  await offer(1);
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  const selection = await offer(1);
  assert.equal(selection.count, 1);

  worker.storageData.set('vaxlink_single_scan_autofill_v1', false);
  assert.equal((await claim(selection)).success, false);
  assert.equal((await offer(1)).count, 0);
  const [scan] = worker.storageData.get(MULTIPLE_KEY);
  assert.equal(scan.id, selection.captureId);
  assert.equal(scan.dose_reservations, undefined);
});

test('Resume leaves the tray dose available if saving its reservation fails', async () => {
  let failHandoff = true;
  const { worker, sender, capture, offer, claim } = resumeFixture(
    'provider_single',
    {
      failStorageSet: (values) =>
        failHandoff &&
        values[MULTIPLE_KEY]?.some((row) => row.dose_reservations)
    }
  );
  await offer(1);
  worker.setIdleState('locked');
  await capture();
  worker.setIdleState('active');
  const selection = await offer(1);
  assert.equal(selection.count, 1);
  assert.equal((await claim(selection)).success, false);
  assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 1);
  assert.equal(
    worker.storageData.get(MULTIPLE_KEY)[0].dose_reservations,
    undefined
  );
  failHandoff = false;
  const moved = await claim(selection);
  assert.equal(moved.recordId, selection.captureId);
  assert.equal((await claim(selection)).success, false);
  const mutation = {
    action: 'mutateQueue',
    storageKey: MULTIPLE_KEY,
    payload: { id: moved.recordId, token: moved.token }
  };
  assert.equal(
    (
      await worker.sendMessage(
        {
          ...mutation,
          operation: 'stop_dose',
          payload: { ...mutation.payload, written: false }
        },
        sender
      )
    ).success,
    true
  );
  assert.equal((await offer(1)).count, 0);
  const adoption = await worker.sendMessage(
    {
      ...mutation,
      operation: 'reserve_dose',
      payload: { ...mutation.payload, requireReservation: true }
    },
    sender
  );
  assert.equal(adoption.success, false);
  assert.equal(
    worker.storageData.get(MULTIPLE_KEY)[0].dose_reservations,
    undefined
  );
});

test('old Chrome focus loss blocks Single, while the original Multiple grid can revalidate', async () => {
  for (const [kind, elapsed, resumes] of [
    ['provider_single', 10, true],
    ['provider_single', 60000, false],
    ['multiple_grid', 60000, true]
  ]) {
    const sessionStorage = new Map();
    const { sender, offer } = resumeFixture(kind, {
      sessionStorage
    });
    await offer();
    const key = 'vaxlink_scanner_resume_witness_v1';
    sessionStorage.get(key).blurredAt = Date.now() - elapsed;
    let focused = false;
    const locked = resumeFixture(kind, {
      sessionStorage,
      windows: {
        async getLastFocused() {
          return { focused, tabs: [sender.tab] };
        }
      }
    });
    const recent = elapsed === 10;
    locked.reply.focused = !recent;
    locked.worker.setIdleState('locked');
    await locked.capture();
    focused = true;
    locked.reply.focused = true;
    locked.worker.setIdleState('active');
    assert.equal((await locked.offer()).count, resumes ? 1 : 0);
    if (!resumes) {
      // The offer above confirmed focus again and replaced the old witness.
      focused = false;
      locked.worker.setIdleState('locked');
      await locked.capture();
      focused = true;
      locked.worker.setIdleState('active');
      assert.equal((await locked.offer()).count, 1);
    }
  }
});

test('Single lock checks Chrome and the original chart for foreground evidence', async () => {
  for (const [scenario, expectedWitness, expectedFocus] of [
    ['focus loss first', 'matched', 'recent_blur'],
    ['lock first', 'matched', 'late_blur'],
    ['chart still focused', 'matched', 'chart_focused'],
    ['chart blur first', 'matched', 'chart_blur'],
    ['chart blur after lock', 'matched', 'chart_blur'],
    ['earlier app switch', 'focus_lost', 'blur_outside_grace'],
    ['old chart blur and new Chrome blur', 'focus_lost', 'blur_outside_grace'],
    ['tab switch', 'foreground_changed', undefined],
    ['window switch', 'foreground_changed', undefined],
    ['unlock while waiting', 'foreground_changed', undefined],
    ['missing focus loss', 'focus_lost', 'blur_missing']
  ]) {
    let focused = true;
    let reportFocus;
    const firstLockAnchor = Promise.withResolvers();
    const unfocusedWindowRead = Promise.withResolvers();
    const { worker, sender, capture, offer, reply } = resumeFixture(
      'provider_single',
      {
        windows: {
          async getLastFocused() {
            if (!focused) unfocusedWindowRead.resolve();
            return { focused, tabs: [sender.tab] };
          },
          onFocusChanged: {
            addListener(listener) {
              reportFocus = listener;
            }
          }
        },
        delayTabMessage(_tabId, message) {
          if (!focused && message.action === 'getLockedScanAnchor')
            firstLockAnchor.resolve();
          return false;
        }
      }
    );
    await offer();
    focused = false;
    if (scenario === 'chart still focused') reply.focused = true;
    if (scenario === 'chart blur first') reply.blurredAt = Date.now() - 1000;
    if (
      ['earlier app switch', 'old chart blur and new Chrome blur'].includes(
        scenario
      )
    )
      reply.blurredAt = Date.now() - 5000;
    if (
      ['focus loss first', 'old chart blur and new Chrome blur'].includes(
        scenario
      )
    )
      reportFocus(-1);
    const lockedAt = Date.now();
    worker.setIdleState('locked');
    const scan = capture();
    await unfocusedWindowRead.promise;
    if (scenario === 'tab switch') {
      worker.activateTab(sender.tab.id + 1);
      worker.activateTab(sender.tab.id);
    }
    if (scenario === 'window switch') reportFocus(sender.tab.windowId + 1);
    if (scenario === 'unlock while waiting') worker.setIdleState('active');
    if (scenario === 'lock first') reportFocus(-1);
    if (scenario === 'chart blur after lock') {
      await firstLockAnchor.promise;
      await new Promise(setImmediate);
      reply.blurredAt = lockedAt + 1;
    }
    assert.equal((await scan).locked, true, scenario);
    assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 1, scenario);
    focused = true;
    worker.setIdleState('active');
    assert.equal(
      (await offer()).count,
      expectedWitness === 'matched' ? 1 : 0,
      scenario
    );

    await new Promise(setImmediate);
    const { rows } = await worker.sendMessage(
      { action: 'exportRecentActivity' },
      { id: 'vaxlink-test', url: 'chrome-extension://vaxlink-test/popup.html' }
    );
    const lock = rows.find(({ event }) => event === 'lock_observed');
    assert.equal(lock?.witness, expectedWitness, scenario);
    assert.equal(lock?.focus, expectedFocus, scenario);
    assert.ok(
      worker.tabMessages
        .filter(({ message }) => message.action === 'getLockedScanAnchor')
        .every(({ options }) => options.documentId === sender.documentId),
      scenario
    );
  }
});

test('switching away revokes a lock witness before the worker saves the session', async () => {
  let focused = true;
  let reportFocus;
  let locking = false;
  let readHeld = false;
  const lockRead = Promise.withResolvers();
  const anchorRead = Promise.withResolvers();
  const { worker, sender, capture, offer } = resumeFixture('multiple_grid', {
    windows: {
      async getLastFocused() {
        return { focused, tabs: [sender.tab] };
      },
      onFocusChanged: {
        addListener(listener) {
          reportFocus = listener;
        }
      }
    },
    delayStorageGet(keys, release) {
      if (!locking || readHeld || keys[0] !== LOCK_SESSION_KEY) return false;
      readHeld = true;
      lockRead.resolve(release);
      return true;
    },
    delayTabMessage(_tabId, message) {
      if (locking && message.action === 'getLockedScanAnchor')
        anchorRead.resolve();
      return false;
    }
  });
  await offer();
  focused = false;
  locking = true;
  worker.setIdleState('locked');
  reportFocus(-1);
  const [finishRead] = await Promise.all([
    lockRead.promise,
    anchorRead.promise
  ]);
  // Let the anchor reply settle before leaving and returning to this tab.
  await new Promise(setImmediate);
  worker.activateTab(sender.tab.id + 1);
  worker.activateTab(sender.tab.id);
  const captured = capture();
  finishRead();
  assert.equal((await captured).locked, true);
  assert.equal(
    worker.storageData.get(LOCK_SESSION_KEY).resumeTarget,
    undefined
  );
  focused = true;
  worker.setIdleState('active');
  assert.equal((await offer()).count, 0);
  assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 1);
});

test('a grid keeps its lock target through app blur and retires it when Chrome selects another destination', async () => {
  for (const destination of [
    'original',
    'fast same window',
    'no blur timestamp',
    'changed form',
    'tab',
    'window'
  ]) {
    let focused = true;
    let reportFocus;
    const { worker, sender, capture, offer, reply, claim } = resumeFixture(
      'multiple_grid',
      {
        windows: {
          async getLastFocused() {
            return { focused, tabs: [sender.tab] };
          },
          onFocusChanged: {
            addListener(listener) {
              reportFocus = listener;
            }
          }
        }
      }
    );
    await offer();
    focused = false;
    if (destination !== 'no blur timestamp')
      reply.blurredAt = Date.now() - 5000;
    worker.setIdleState('locked');
    if (destination === 'fast same window') reportFocus(sender.tab.windowId);
    await capture();
    assert.equal(
      worker.storageData.get(LOCK_SESSION_KEY).resumeTarget.tabId,
      sender.tab.id
    );
    if (destination === 'tab') {
      worker.activateTab(sender.tab.id + 1, sender.tab.windowId);
      worker.activateTab(sender.tab.id, sender.tab.windowId);
    }
    if (destination === 'window') reportFocus(sender.tab.windowId + 1);
    if (destination === 'changed form') reply.anchor = 'replacement';
    worker.setIdleState('active');
    assert.equal((await offer()).count, 0, 'still unfocused');
    focused = true;
    reportFocus(sender.tab.windowId);
    const resumed = await offer();
    const sameGrid = [
      'original',
      'fast same window',
      'no blur timestamp'
    ].includes(destination);
    assert.equal(resumed.count, sameGrid ? 1 : 0);
    if (sameGrid) {
      assert.equal((await claim(resumed)).success, true);
      const { rows } = await worker.sendMessage(
        { action: 'exportRecentActivity' },
        popupSender
      );
      assert.ok(
        rows.some(
          ({ event, witness, focus }) =>
            event === 'lock_observed' &&
            witness === 'matched' &&
            focus === 'same_selected_grid'
        )
      );
    } else {
      const { rows } = await worker.sendMessage(
        { action: 'exportRecentActivity' },
        popupSender
      );
      assert.ok(
        rows.some(
          ({ event, result }) =>
            event === 'locked_resume_offer' &&
            result ===
              (destination === 'changed form'
                ? 'anchor_changed'
                : 'destination_changed')
        )
      );
      assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 1);
    }
  }
});

test('a failed grid target update cannot restore the old target after worker restart', async () => {
  const sessionStorage = new Map();
  let failedUpdates = 0;
  const { worker, sender, capture, offer } = resumeFixture('multiple_grid', {
    sessionStorage,
    failStorageSet(values) {
      if (values[LOCK_SESSION_KEY]?.resumeDestinationChanged !== true)
        return false;
      failedUpdates += 1;
      return true;
    }
  });
  await offer();
  worker.setIdleState('locked');
  await capture();
  assert.equal(
    worker.storageData.get(LOCK_SESSION_KEY).resumeTarget.tabId,
    sender.tab.id
  );
  worker.activateTab(sender.tab.id + 1, sender.tab.windowId);
  worker.activateTab(sender.tab.id, sender.tab.windowId);
  worker.setIdleState('active');
  assert.equal((await offer()).count, 0);
  assert.equal(failedUpdates, 1);
  assert.equal(worker.storageData.has(LOCK_SESSION_KEY), false);

  const restarted = resumeFixture('multiple_grid', {
    idleState: 'active',
    storage: Object.fromEntries(worker.storageData),
    sessionStorage
  });
  assert.equal((await restarted.offer()).count, 0);
  const tray = restarted.worker.storageData.get(MULTIPLE_KEY);
  assert.equal(tray.length, 1);
  assert.equal(tray[0].remaining_doses, 1);
  assert.equal(tray[0].dose_reservations, undefined);
});

test('a captured barcode without a lot remains available for review', async () => {
  const { worker, capture, offer } = resumeFixture('provider_single');
  await offer();
  worker.setIdleState('locked');
  await capture({ rawText: '0100123456789012' });
  worker.setIdleState('active');
  assert.equal((await offer()).count, 0);
  assert.equal(
    worker.storageData.get(PENDING_KEY)[0].reviewState,
    'missing_lot'
  );
  assert.equal(worker.storageData.has(MULTIPLE_KEY), false);
});

test('Debug explains the latest lock and deduplicates repeated offer and claim probes', async () => {
  const popup = {
    id: 'vaxlink-test',
    url: 'chrome-extension://vaxlink-test/popup.html'
  };
  for (const witness of ['missing', 'matched']) {
    const { worker, capture, offer, claim } = resumeFixture();
    if (witness === 'matched') await offer();
    worker.setIdleState('locked');
    await capture();
    await capture({ rawText: '0100123456789012' });
    worker.setIdleState('active');
    const result = await offer();
    await offer();
    const matched = witness === 'matched';
    assert.equal(result.count, matched ? 1 : 0);
    if (matched) {
      assert.equal((await claim(result)).success, true);
      assert.equal((await claim(result)).success, false);
      await offer();
      await offer();
    }
    await new Promise(setImmediate);
    const { rows } = await worker.sendMessage(
      { action: 'exportRecentActivity' },
      popup
    );
    assert.equal(
      rows.find(({ event }) => event === 'lock_observed').witness,
      witness
    );
    assert.equal(
      rows.filter(({ event }) => event === 'lock_released').length,
      1
    );
    assert.deepEqual(
      Array.from(
        rows.filter(({ event }) => event === 'locked_resume_offer'),
        ({ result, eligible, count }) => [result, eligible, count]
      ),
      matched
        ? [
            ['available', 1, 1],
            ['no_eligible_scans', 0, 0]
          ]
        : [['no_lock_witness', 0, 0]]
    );
    assert.deepEqual(
      Array.from(
        rows.filter(({ event }) => event === 'locked_resume_claim'),
        ({ result }) => result
      ),
      matched ? ['reserved', 'scan_unavailable'] : []
    );
    assert.doesNotMatch(JSON.stringify(rows), /captureId|sessionId|documentId/);
    assert.doesNotMatch(
      JSON.stringify(rows.filter(({ event }) => event.startsWith('lock'))),
      /LOCKLOT1/
    );
  }
});

test('no Resume is offered without pre-lock evidence, after a form change, or after interruption', async () => {
  for (const scenario of [
    'no_witness',
    'changed_form',
    'interrupted',
    'long_range',
    'capture_failure'
  ]) {
    const { worker, reply, capture, offer } = resumeFixture('provider_single', {
      storage: { [STATUS_KEY]: { state: 'connected' } },
      failStorageSet: (values) =>
        scenario === 'capture_failure' && values[MULTIPLE_KEY]?.length === 2
    });
    if (scenario !== 'no_witness') await offer();
    worker.setIdleState('locked');
    await capture(
      scenario === 'long_range'
        ? { device: { profileId: LONG_RANGE_PROFILE_ID } }
        : {}
    );
    if (scenario === 'changed_form')
      reply.anchor = '91591bb4-6fd7-4edb-9b83-e70b0e107345';
    if (scenario === 'capture_failure')
      assert.equal((await capture()).success, false);
    if (scenario === 'interrupted') {
      await worker.sendMessage({
        target: 'scannerDaemonBackground',
        action: 'scannerDaemon.statusUpdate',
        status: { state: 'recovering' }
      });
    }
    worker.setIdleState('active');
    assert.equal((await offer()).count, 0, scenario);
    assert.equal(worker.storageData.get(MULTIPLE_KEY).length, 1, scenario);
    assert.equal(worker.storageData.has(PENDING_KEY), false, scenario);
  }
});
