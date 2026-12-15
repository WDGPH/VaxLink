import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createContentHarness } from './helpers/clinic-sim.js';

function element() {
  const listeners = new Map();
  const attributes = new Map();
  const buttons = new Map();
  const closeButton = {
    click() {
      this.onclick?.();
    }
  };
  return {
    children: [],
    innerHTML: '',
    classList: { add() {}, toggle() {} },
    style: { removeProperty() {} },
    get firstElementChild() {
      return this.children[0];
    },
    appendChild(child) {
      this.children.push(child);
      child.parent = this;
      return child;
    },
    replaceChildren(...children) {
      this.children.forEach((child) => (child.parent = null));
      this.children = [];
      this.innerHTML = '';
      children.forEach((child) => this.appendChild(child));
    },
    remove() {
      if (this.parent) {
        this.parent.children.splice(this.parent.children.indexOf(this), 1);
        this.parent = null;
      }
    },
    contains(child) {
      return this.children.includes(child);
    },
    setAttribute(name, value) {
      attributes.set(name, value);
    },
    getAttribute: (name) => attributes.get(name),
    querySelector(selector) {
      if (
        selector === '[data-vl-toast-close]' &&
        this.innerHTML.includes('data-vl-toast-close')
      )
        return closeButton;
      const attribute = /^\[(data-(?:resume-grid|review-grid-tray))\]$/.exec(
        selector
      )?.[1];
      if (!attribute || !this.innerHTML.includes(attribute)) return null;
      if (!buttons.has(attribute))
        buttons.set(attribute, {
          click(isTrusted) {
            this.onclick?.({ isTrusted });
          }
        });
      return buttons.get(attribute);
    },
    getBoundingClientRect: () => ({ width: 100, height: 20 }),
    addEventListener(type, listener) {
      listeners.set(type, listener);
    },
    click(isTrusted) {
      listeners.get('click')?.({ isTrusted });
    }
  };
}

function clinic(
  kind = 'multiple_grid',
  hudHidden = false,
  { detailsEnabled = true, manual = false, rowCount = 3 } = {}
) {
  const body = element();
  const notice = (type) =>
    body.children
      .find(({ id }) => id === 'vaxlink-toast-host')
      ?.shadow.children.find(({ className }) => className === 'vl-toast-stack')
      ?.children.find((slot) =>
        slot.innerHTML.includes(`data-vl-notice="${type}"`)
      );
  const requests = [];
  const route = {
    epoch: 'sample-epoch',
    generation: 1,
    startBy: Date.now() + 10000
  };
  const fills = [];
  const resumeResults = [];
  let singleOwner;
  const newRow = (index) => ({
    ...element(),
    isConnected: true,
    contains: () => true,
    getAttribute: () => String(index),
    querySelectorAll: () => []
  });
  const rows = Array.from({ length: rowCount }, (_, index) => newRow(index));
  const newForm = () => ({
    isConnected: true,
    contains: () => true,
    querySelectorAll: () => []
  });
  let form = newForm();
  let control = { isConnected: true };
  let dateField = { isConnected: true };
  let formReady = true;
  const remaining =
    kind === 'multiple_grid' ? ['first', 'second', 'third'] : ['first'];
  let manualReady = false;
  let knownPauseAnchor;
  let pendingOffer;
  let reviewCallbacks;
  let freeRows = rows.length;
  let receiveGrant;
  let routeReady = true;
  const rechecks = [];
  let focused = true;
  let pendingFill;
  let pollDate;
  const tokens = new Map();
  const grant = () => {
    const arrived = Promise.withResolvers();
    const response = Promise.withResolvers();
    receiveGrant = (request) => {
      tokens.set(request.captureId, request.token);
      arrived.resolve(request);
      return response.promise;
    };
    return {
      request: arrived.promise,
      approve(recordId, scannerRoute = route) {
        response.resolve({
          success: true,
          recordId,
          token: tokens.get(recordId),
          scannerRoute
        });
      },
      deny() {
        response.resolve({ success: false });
      }
    };
  };
  const {
    context,
    documentListeners,
    messageListeners,
    storageListeners,
    storageReads,
    windowListeners
  } = createContentHarness({
    setTimeout(callback, delay) {
      if (delay === 150 && pollDate) pollDate(callback);
      else rechecks.push(callback);
    },
    clearTimeout() {},
    MutationObserver: class {
      observe() {}
      disconnect() {}
      takeRecords() {
        return [];
      }
    },
    document: {
      body,
      hasFocus: () => focused,
      createElement() {
        return Object.assign(element(), {
          attachShadow() {
            this.shadow = element();
            return this.shadow;
          }
        });
      }
    }
  });
  Object.assign(context, {
    showLockedTrayReview(_scans, _capacity, callbacks) {
      reviewCallbacks = callbacks;
    },
    observeResumeResult(_trace, event, fields) {
      if (event === 'locked_resume') resumeResults.push(fields.result);
    },
    getPanoramaAutofillForm: () => form,
    getPanoramaFormContext: () => ({ kind, ready: formReady }),
    getPanoramaMultiStepIndicatorKey: () => '',
    getPanoramaMultipleGridRows: () => rows,
    getPanoramaMultipleGridAgentField: () => control,
    getPanoramaMultipleGridDate1Field: () => dateField,
    getPanoramaDetailAgentFields: () => [control],
    getPanoramaAdministeredDateTimeFields: () => ({ dateField }),
    getPanoramaMultipleGridRowState: (index) => ({
      agentField: control,
      dateField,
      agentText: Number(index) < rows.length - freeRows ? 'Assigned agent' : ''
    }),
    async fillReservedTrayRecord(
      recordId,
      data,
      source,
      requiredKind,
      reservation
    ) {
      assert.equal(data._vaxlinkOwner.form, form);
      assert.equal(data._vaxlinkOwner.automatic, true);
      assert.equal(data._vaxlinkOwner.scannerRoute, route);
      assert.equal(source, 'locked-resume');
      assert.equal(requiredKind, kind);
      assert.equal(reservation.recordId, recordId);
      assert.equal(reservation.token, tokens.get(recordId));
      assert.equal(reservation.reserved, true);
      if (pendingFill) {
        pendingFill.arrived.resolve();
        await pendingFill.proceed.promise;
      }
      if (!context.isPanoramaAutofillCurrent(data)) return { status: 'failed' };
      fills.push(recordId);
      if (kind !== 'multiple_grid') singleOwner = data._vaxlinkOwner;
      assert.equal(recordId, remaining.shift());
      freeRows--;
      return kind === 'multiple_grid'
        ? { status: 'grid_added', carryToDetails: detailsEnabled }
        : { status: 'pending' };
    }
  });
  vm.runInContext('chartActivity.record = observeResumeResult', context);
  context.chrome.runtime.sendMessage = async (request, callback) => {
    if (request.action === 'getLockedScanResume') {
      requests.push(request);
      if (manual) {
        knownPauseAnchor ??= request.pauseAnchor;
        if (manualReady && request.pauseAnchor === knownPauseAnchor) {
          const count = Math.min(remaining.length, request.capacity);
          const offer = {
            success: true,
            sessionId: 'ordinary-session',
            manual: true,
            ids: remaining.slice(0, count),
            total: remaining.length,
            count
          };
          if (pendingOffer) {
            const { arrived, proceed } = pendingOffer;
            pendingOffer = null;
            arrived.resolve();
            await proceed.promise;
          }
          return offer;
        }
        return { success: true, count: 0 };
      }
      if (!routeReady)
        return { success: true, count: 0, retrySessionId: 'lock-session' };
      return {
        success: true,
        review: remaining.map((id) => ({ id, label: id, lot: id }))
      };
    }
    if (request.action === 'resumeLockedScan') {
      requests.push(request);
      return receiveGrant(request);
    }
    if (request.action === 'mutateQueue') {
      requests.push(request);
      callback({ success: true });
    }
    return { success: true };
  };
  storageReads[0].callback({
    vaxlink_grid_detail_autofill_v1: detailsEnabled
  });
  context.initHud();
  for (const { callback } of storageReads.slice(1))
    callback({ vaxlink_hud_hidden_v1: hudHidden });

  return {
    fills,
    grant,
    resumeResults,
    confirmReview(ids = remaining.slice(0, freeRows)) {
      if (reviewCallbacks?.open()) reviewCallbacks.confirm(ids);
    },
    finishSingle(success) {
      context.recordDeferredAutofillResult(
        { _vaxlinkOwner: singleOwner },
        success
      );
    },
    interruption: () => notice('locked_resume_interrupted'),
    waiting: () => notice('grid_resume_waiting'),
    queueWhileAway() {
      manualReady = true;
    },
    addWaitingCapture(id) {
      remaining.push(id);
    },
    pauseOffer() {
      const arrived = Promise.withResolvers();
      const proceed = Promise.withResolvers();
      pendingOffer = { arrived, proceed };
      return { arrived: arrived.promise, continue: () => proceed.resolve() };
    },
    pauseLiveGridUse() {
      const arrived = Promise.withResolvers();
      const response = Promise.withResolvers();
      context.checkPanoramaScannerRoute = () => {
        arrived.resolve();
        return response.promise;
      };
      const token = context.getScannerDeliveryContext('multiple_grid');
      const done = context.useTrayVaccine('incoming', token, route);
      return {
        arrived: arrived.promise,
        continue: () => response.resolve(true),
        done
      };
    },
    leavePage() {
      for (const listener of windowListeners.get('pagehide')) listener({});
    },
    called: (action) => requests.filter((request) => request.action === action),
    active(token) {
      let reply;
      messageListeners[0](
        { action: 'isDoseReservationActive', token },
        { id: context.chrome.runtime.id },
        (result) => (reply = result)
      );
      return reply.active;
    },
    anchor() {
      return this.anchorState().anchor;
    },
    anchorState() {
      let reply;
      messageListeners[0](
        { action: 'getLockedScanAnchor' },
        { id: context.chrome.runtime.id },
        (result) => {
          reply = result;
        }
      );
      return reply;
    },
    blur({ isTrusted = true, stillFocused = false } = {}) {
      focused = stillFocused;
      for (const listener of windowListeners.get('blur'))
        listener({ isTrusted, timeStamp: performance.now() });
    },
    focus() {
      focused = true;
      for (const listener of windowListeners.get('focus'))
        listener({ isTrusted: true });
    },
    replaceForm() {
      form = newForm();
    },
    replaceControl() {
      control = { isConnected: true };
    },
    replaceDate() {
      dateField = { isConnected: true };
    },
    setFormReady(ready) {
      formReady = ready;
    },
    disableAutofill(key) {
      for (const listener of storageListeners)
        listener({ [key]: { newValue: false } }, 'local');
    },
    replaceRow() {
      rows[0] = newRow(0);
    },
    edit() {
      const target = {
        closest: (selector) => (selector.startsWith('input') ? target : null)
      };
      for (const listener of documentListeners.get('input'))
        listener({ type: 'input', isTrusted: true, target });
    },
    manualUse() {
      context.beginPanoramaAutofill({}, true);
    },
    setRouteReady(ready) {
      routeReady = ready;
    },
    recheckOffer() {
      const recheck = rechecks.shift();
      assert.equal(typeof recheck, 'function');
      recheck();
    },
    scannerState(state) {
      for (const listener of storageListeners)
        listener(
          {
            vaxlink_scanner_lock_session_v1: { newValue: { state } }
          },
          'local'
        );
    },
    pauseFill() {
      const arrived = Promise.withResolvers();
      const proceed = Promise.withResolvers();
      pendingFill = { arrived, proceed };
      return { arrived: arrived.promise, continue: () => proceed.resolve() };
    },
    assignGridRowDuring(replacement) {
      const writes = [];
      const reads = [];
      let busy = false;
      pollDate =
        replacement === 'slow date control' || replacement === 'refresh'
          ? (callback) => reads.push(callback)
          : queueMicrotask;
      const newDate = () => ({
        isConnected: true,
        get value() {
          return writes.at(-1) || '';
        },
        set value(value) {
          writes.push(value);
        },
        focus() {
          if (replacement === 'date focus') dateField = newDate();
        },
        blur() {},
        dispatchEvent() {}
      });
      dateField = newDate();
      Object.assign(context, {
        Event,
        KeyboardEvent: Event,
        canFillPanoramaControl: () => true,
        getPanoramaAgentCandidates: () => ['MMR'],
        getPanoramaMultipleGridAgentFocusField: () => null,
        getPanoramaMultipleGridDate1Field: () => dateField,
        getPanoramaAdministeredDateTimeValues: () => ({ date: '2026/06/12' }),
        isPrimeFacesAjaxBusy: () => busy,
        getPanoramaMultipleGridRowState: () => ({
          agentField: control,
          agentText: control.value,
          dateField,
          dateText: dateField?.value
        }),
        fillField(field, value) {
          field.value = value;
          if (replacement === 'row') rows[0] = newRow(0);
          if (replacement === 'date control') dateField = newDate();
          if (['missing date', 'date off'].includes(replacement))
            dateField = undefined;
          if (replacement === 'partial date') dateField.value = '2026/06/__';
          if (['slow date control', 'refresh'].includes(replacement))
            busy = true;
          return true;
        }
      });
      const data = context.beginPanoramaAutofill({}, true, { automatic: true });
      data._vaxlinkOwner.lockedResumeGridTarget =
        context.getLockedResumeGridTarget();
      const assign = async () => {
        const assignment = context.runPanoramaAutofill(data, () =>
          context.assignTrayVaccineToGrid(data)
        );
        if (!assignment) return null;
        const status = await context.verifyTrayGridAssignment(assignment, data);
        return { assignment, status };
      };
      return {
        assign,
        writes,
        finishDateRedraw() {
          busy = false;
          dateField = newDate();
          reads.shift()?.();
        },
        verifyDate() {
          reads.shift()?.();
        }
      };
    },
    occupyRemainingRows() {
      freeRows = 1;
      context.updateLockedScanResume();
    }
  };
}

const settle = () => new Promise(setImmediate);

for (const detailsEnabled of [true, false]) {
  test(`a staff-confirmed Multiple review assigns three locked scans with Details autofill ${detailsEnabled ? 'on' : 'off'}`, async () => {
    const chart = clinic('multiple_grid', false, { detailsEnabled });
    const anchor = chart.anchor();
    let grant = chart.grant();
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);
    chart.confirmReview();
    for (const [index, captureId] of ['first', 'second', 'third'].entries()) {
      await settle();
      chart.focus();
      chart.focus();
      assert.equal(
        chart.called('resumeLockedScan').length,
        index + 1,
        captureId
      );
      const request = await grant.request;
      assert.equal(request.anchor, anchor);
      assert.equal(request.kind, 'multiple_grid');
      assert.equal(request.sessionId, 'recent-tray');
      assert.equal(request.captureId, captureId);
      assert.equal(chart.active(request.token), true);
      const next = chart.grant();
      grant.approve(captureId);
      grant = next;
    }

    await settle();
    assert.deepEqual(chart.fills, ['first', 'second', 'third']);
    assert.equal(chart.called('resumeLockedScan').length, 3);
    assert.deepEqual(
      chart.called('getLockedScanResume').map(({ capacity }) => capacity),
      [3, 0]
    );
  });
}

for (const failure of [
  'grant denied',
  'form replaced',
  'row replaced',
  'staff edited the chart',
  'staff started using the tray',
  'grid autofill disabled',
  'scanner relocked',
  'rows filled'
]) {
  test(`a confirmed review makes no second grant request when ${failure}`, async () => {
    const chart = clinic();
    const grant = chart.grant();
    await settle();
    chart.confirmReview();
    const { token } = await grant.request;
    if (failure === 'form replaced') chart.replaceForm();
    if (failure === 'row replaced') chart.replaceRow();
    if (failure === 'staff edited the chart') chart.edit();
    if (failure === 'staff started using the tray') chart.manualUse();
    if (failure === 'grid autofill disabled')
      chart.disableAutofill('vaxlink_grid_scan_autofill_v1');
    if (failure === 'scanner relocked') chart.scannerState('locked');
    if (failure === 'rows filled') chart.occupyRemainingRows();
    if (failure === 'grant denied') grant.deny();
    else grant.approve('first');
    await settle();
    chart.focus();
    await settle();

    assert.deepEqual(chart.fills, []);
    assert.equal(chart.called('resumeLockedScan').length, 1);
    assert.deepEqual(
      chart
        .called('mutateQueue')
        .map(({ operation, payload }) => [
          operation,
          payload.id,
          payload.token,
          payload.written
        ]),
      failure === 'grant denied' ? [] : [['stop_dose', 'first', token, false]]
    );
    if (['grant denied', 'row replaced', 'rows filled'].includes(failure)) {
      assert.match(chart.interruption()?.innerHTML, /Immunization tray/);
    } else {
      assert.equal(chart.interruption(), undefined);
    }
  });
}

test('lock state prevents a pending offer from filling until unlock', async () => {
  const chart = clinic();
  const grant = chart.grant();
  chart.scannerState('locked');
  await settle();
  assert.equal(chart.called('resumeLockedScan').length, 0);

  chart.scannerState('active');
  await settle();
  assert.equal(chart.called('resumeLockedScan').length, 0);
  chart.confirmReview();
  const request = await grant.request;
  assert.equal(request.captureId, 'first');
  grant.deny();
  await settle();
  assert.equal(chart.called('resumeLockedScan').length, 1);
});

test('a changed scanner route releases the next reserved dose without filling it', async () => {
  const chart = clinic();
  const first = chart.grant();
  await settle();
  chart.confirmReview();
  await first.request;
  const second = chart.grant();
  first.approve('first');
  const request = await second.request;
  second.approve('second', { epoch: 'new-route', generation: 2 });
  await settle();

  assert.deepEqual(chart.fills, ['first']);
  assert.equal(chart.called('resumeLockedScan').length, 2);
  const [release] = chart.called('mutateQueue');
  assert.equal(release.operation, 'stop_dose');
  assert.equal(release.payload.id, 'second');
  assert.equal(release.payload.token, request.token);
});

test('a replaced row cannot receive a fill while the tray pipeline is waiting', async () => {
  const chart = clinic();
  const grant = chart.grant();
  const fill = chart.pauseFill();
  await settle();
  chart.confirmReview();
  await grant.request;
  grant.approve('first');
  await fill.arrived;
  chart.replaceRow();
  fill.continue();
  await settle();
  assert.deepEqual(chart.fills, []);
  assert.equal(chart.called('resumeLockedScan').length, 1);
});

test('the original grid row can verify a redrawn Date without repeating Agent', async () => {
  for (const redraw of ['unchanged', 'date control', 'slow date control']) {
    const { assign, finishDateRedraw, verifyDate, writes } =
      clinic().assignGridRowDuring(redraw);
    const assigned = assign();
    if (redraw === 'slow date control') {
      assert.deepEqual(writes, []);
      finishDateRedraw();
      await settle();
      verifyDate();
    }
    const result = await assigned;
    assert.equal(result.status, 'verified', redraw);
    assert.equal(result.assignment.date, '2026/06/12', redraw);
    assert.deepEqual(writes, ['', '2026/06/12'], redraw);
  }
});

test('a missing Date or replaced row cannot be reported as a completed grid fill', async () => {
  for (const replacement of [
    'row',
    'missing date',
    'partial date',
    'date focus',
    'refresh'
  ]) {
    const chart = clinic();
    const { assign, finishDateRedraw, writes } =
      chart.assignGridRowDuring(replacement);
    const assigned = assign();
    if (replacement === 'refresh') {
      chart.leavePage();
      finishDateRedraw();
    }
    const result = await assigned;
    assert.equal(
      result?.status,
      replacement === 'row'
        ? undefined
        : replacement === 'refresh'
          ? 'row_changed'
          : 'date_missing',
      replacement
    );
    assert.deepEqual(
      writes,
      replacement === 'partial date' ? ['2026/06/__'] : [],
      replacement
    );
  }
});

test('Date autofill off verifies the observed Agent and leaves the empty Date alone', async () => {
  const chart = clinic();
  chart.disableAutofill('vaxlink_administered_date_autofill_v1');
  const { assign, writes } = chart.assignGridRowDuring('date off');
  const result = await assign();
  assert.equal(result.status, 'verified');
  assert.equal(result.assignment.agent, 'mmr');
  assert.equal(result.assignment.date, '');
  assert.deepEqual(writes, []);
});

test('pending Single resume is counted as assigned only after field verification', async () => {
  for (const verified of [true, false, 'relocked']) {
    const chart = clinic('provider_single');
    const grant = chart.grant();
    await settle();
    chart.confirmReview();
    await grant.request;
    grant.approve('first');
    await settle();
    assert.deepEqual(chart.resumeResults, ['started', 'pending']);
    if (verified === 'relocked') chart.scannerState('locked');
    else chart.finishSingle(verified);
    assert.deepEqual(chart.resumeResults, [
      'started',
      'pending',
      verified === true ? 'assigned' : 'fill_stopped'
    ]);
  }
});

for (const kind of ['provider_single', 'non_provider_single']) {
  test(`${kind} reviews the one eligible scan with the HUD hidden`, async () => {
    const chart = clinic(kind, true);
    const grant = chart.grant();
    chart.scannerState('locked');
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);
    chart.scannerState('active');
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);
    chart.confirmReview();

    const request = await grant.request;
    assert.equal(request.kind, kind);
    assert.equal(request.captureId, 'first');
    grant.approve('first');
    await settle();
    chart.focus();
    await settle();
    assert.deepEqual(chart.fills, ['first']);
    assert.equal(chart.called('resumeLockedScan').length, 1);
  });
}

test('Single autofill disabled or an unready form leaves the locked scan in the tray', async () => {
  for (const block of ['setting disabled', 'form not ready']) {
    const chart = clinic('provider_single');
    chart.scannerState('locked');
    if (block === 'setting disabled')
      chart.disableAutofill('vaxlink_single_scan_autofill_v1');
    else chart.setFormReady(false);
    chart.scannerState('active');
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0, block);
    assert.deepEqual(chart.fills, [], block);
  }
});

test('a grid waits for delayed window focus only while its original empty row is current', async () => {
  for (const changedRow of [false, true]) {
    const chart = clinic();
    const grant = chart.grant();
    chart.scannerState('locked');
    await settle();
    chart.setRouteReady(false);
    chart.scannerState('active');
    await settle();
    chart.recheckOffer();
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);
    if (changedRow) chart.replaceRow();
    chart.setRouteReady(true);
    chart.recheckOffer();
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);
    if (changedRow) {
      chart.occupyRemainingRows();
      await settle();
      assert.equal(chart.called('resumeLockedScan').length, 0);
    }
    if (!changedRow) {
      chart.confirmReview();
      assert.equal((await grant.request).sessionId, 'recent-tray');
      grant.deny();
      await settle();
    }
  }
});

test('Single unlock rechecks an unavailable route once on the original chart', async () => {
  for (const transition of [
    'route ready',
    'route still unavailable',
    'staff edit',
    'blur',
    'blur and refocus',
    'form replaced'
  ]) {
    const chart = clinic('provider_single');
    const grant = chart.grant();
    chart.scannerState('locked');
    await settle();
    chart.setRouteReady(false);
    chart.scannerState('active');
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0);

    if (transition === 'staff edit') chart.edit();
    if (transition.startsWith('blur')) chart.blur();
    if (transition === 'blur and refocus') {
      chart.focus();
      await settle();
    }
    if (transition === 'form replaced') chart.replaceForm();
    if (transition !== 'route still unavailable') chart.setRouteReady(true);
    const offerCount = chart.called('getLockedScanResume').length;
    chart.recheckOffer();
    await settle();

    const retries = chart.called('getLockedScanResume').slice(offerCount);
    assert.deepEqual(
      retries.map(({ retrySessionId }) => retrySessionId),
      transition.startsWith('route') ? ['lock-session'] : [],
      transition
    );
    if (transition === 'route ready') {
      chart.confirmReview();
      const request = await grant.request;
      assert.equal(request.sessionId, 'recent-tray');
      grant.approve('first');
      await settle();
      assert.deepEqual(chart.fills, ['first']);
      assert.equal(chart.called('resumeLockedScan').length, 1);
    } else {
      assert.deepEqual(chart.fills, [], transition);
      assert.equal(chart.called('resumeLockedScan').length, 0, transition);
    }
  }
});

test('a changed Single date control cannot receive a locked scan while the tray pipeline is waiting', async () => {
  const chart = clinic('provider_single');
  const grant = chart.grant();
  const fill = chart.pauseFill();
  await settle();
  chart.confirmReview();
  await grant.request;
  grant.approve('first');
  await fill.arrived;
  chart.replaceDate();
  fill.continue();
  await settle();
  assert.deepEqual(chart.fills, []);
  assert.equal(chart.called('resumeLockedScan').length, 1);
});

test('dismissing a resume interruption leaves the scan for staff to use from the tray', async () => {
  const chart = clinic('provider_single');
  const grant = chart.grant();
  await settle();
  chart.confirmReview();
  await grant.request;
  grant.deny();
  await settle();

  const warning = chart.interruption();
  assert.match(warning.innerHTML, /Immunization tray/);
  warning.querySelector('[data-vl-toast-close]').click();
  assert.equal(chart.interruption(), undefined);
  chart.blur();
  chart.focus();
  await settle();
  assert.equal(chart.called('resumeLockedScan').length, 1);
});

test('trusted chart focus loss belongs to the original controls and clears on refocus', () => {
  const chart = clinic();
  const original = chart.anchor();
  assert.ok(original);
  chart.blur({ stillFocused: true });
  assert.equal(chart.anchorState().focused, true);
  assert.equal(chart.anchorState().blurredAt, undefined);
  chart.blur({ isTrusted: false });
  assert.equal(chart.anchorState().focused, false);
  assert.equal(chart.anchorState().blurredAt, undefined);
  chart.blur();
  const blurred = chart.anchorState();
  assert.equal(blurred.anchor, original);
  assert.ok(Number.isFinite(blurred.blurredAt));
  chart.focus();
  assert.equal(chart.anchorState().focused, true);
  assert.equal(chart.anchorState().blurredAt, undefined);

  chart.blur();
  chart.replaceControl();
  const replacement = chart.anchorState();
  assert.ok(replacement.anchor);
  assert.notEqual(replacement.anchor, original);
  assert.equal(replacement.blurredAt, undefined);

  chart.replaceForm();
  assert.notEqual(chart.anchor(), replacement.anchor);
});

test('a trusted click confirms only the scans that fit on an unchanged returning grid', async () => {
  const chart = clinic('multiple_grid', true, { manual: true, rowCount: 2 });
  await settle();
  const { pauseAnchor } = chart.anchorState();
  assert.ok(pauseAnchor);
  chart.blur();
  assert.equal(chart.anchorState().pauseAnchor, pauseAnchor);
  assert.equal(chart.waiting(), undefined);
  chart.queueWhileAway();
  chart.focus();
  await settle();

  const notice = chart.waiting();
  assert.match(notice.innerHTML, /3 scans are waiting for this grid/);
  assert.match(notice.innerHTML, /Resume 2 of 3/);
  chart.addWaitingCapture('fourth');
  chart.focus();
  await settle();
  assert.match(chart.waiting().innerHTML, /Resume 2 of 4/);
  const resume = chart.waiting().querySelector('[data-resume-grid]');
  resume.click(false);
  assert.equal(chart.called('resumeLockedScan').length, 0);
  let grant = chart.grant();
  resume.click(true);
  resume.click(true);
  for (const id of ['first', 'second']) {
    const request = await grant.request;
    assert.equal(request.captureId, id);
    assert.equal(request.pauseAnchor, pauseAnchor);
    assert.equal(request.manual, true);
    const next = chart.grant();
    grant.approve(id);
    grant = next;
    await settle();
  }
  assert.deepEqual(chart.fills, ['first', 'second']);
  assert.equal(chart.called('resumeLockedScan').length, 2);
  assert.match(chart.waiting()?.innerHTML, /2 scans are waiting/);
  assert.doesNotMatch(chart.waiting()?.innerHTML, /data-resume-grid/);
});

test('changing the intended row or leaving the document retires a manual Resume offer', async () => {
  for (const change of ['row replaced', 'page left']) {
    const chart = clinic('multiple_grid', false, { manual: true });
    await settle();
    const oldPause = chart.anchorState().pauseAnchor;
    chart.blur();
    chart.queueWhileAway();
    chart.focus();
    await settle();
    const resume = chart.waiting().querySelector('[data-resume-grid]');
    if (change === 'row replaced') chart.replaceRow();
    else chart.leavePage();
    assert.notEqual(chart.anchorState().pauseAnchor, oldPause);
    resume.click(true);
    chart.focus();
    await settle();
    assert.equal(chart.called('resumeLockedScan').length, 0, change);
    assert.equal(chart.waiting(), undefined, change);
  }
});

test('replacing the intended row during lock cannot redirect the unlock batch', async () => {
  const chart = clinic();
  const original = chart.anchorState().pauseAnchor;
  assert.ok(original);
  chart.scannerState('locked');
  chart.blur();
  chart.replaceRow();
  chart.scannerState('active');
  chart.focus();
  await settle();
  assert.notEqual(chart.anchorState().pauseAnchor, original);
  assert.equal(chart.called('resumeLockedScan').length, 0);
  assert.deepEqual(chart.fills, []);
});

test('an ordinary offer arriving after history traversal cannot revive the old grid', async () => {
  const chart = clinic('multiple_grid', false, { manual: true });
  await settle();
  chart.blur();
  chart.queueWhileAway();
  const lateOffer = chart.pauseOffer();
  chart.focus();
  await lateOffer.arrived;
  chart.leavePage();
  chart.focus();
  lateOffer.continue();
  await settle();
  assert.equal(chart.called('resumeLockedScan').length, 0);
  assert.equal(chart.waiting(), undefined);
});

test('a live Grid dispatch waiting on the route cannot interrupt a confirmed Resume', async () => {
  const chart = clinic('multiple_grid', false, { manual: true, rowCount: 1 });
  await settle();
  chart.blur();
  chart.queueWhileAway();
  chart.focus();
  await settle();
  const live = chart.pauseLiveGridUse();
  await live.arrived;
  const grant = chart.grant();
  chart.waiting().querySelector('[data-resume-grid]').click(true);
  assert.equal((await grant.request).captureId, 'first');
  live.continue();
  await assert.rejects(live.done, /vaccine remains in the tray/);
  grant.approve('first');
  await settle();
  assert.deepEqual(chart.fills, ['first']);
});
