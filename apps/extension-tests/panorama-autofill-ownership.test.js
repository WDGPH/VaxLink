import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  createContentHarness,
  deliverScannerScanToChart
} from './helpers/clinic-sim.js';

function fixture() {
  const form = {
    isConnected: true,
    contains(node) {
      return node?.form === this;
    },
    querySelectorAll: () => []
  };
  const state = {
    form,
    step: 'one',
    fills: 0,
    timers: [],
    now: 1000,
    resolved: false
  };
  const globals = {
    state,
    Date: class extends Date {
      static now() {
        return state.now;
      }
    },
    document: { getElementById: () => null },
    location: new URL(
      'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form'
    ),
    getFields: () => [{ closest: () => state.form }],
    getPanoramaAgentSelectors: () => [],
    getPanoramaMultiStepIndicatorKey: () => state.step,
    getPanoramaFormContext: () => ({ kind: 'provider_single', ready: true }),
    Event: class {
      constructor(type) {
        this.type = type;
      }
    },
    KeyboardEvent: class {
      constructor(type) {
        this.type = type;
      }
    },
    isHandsFreeSupportedPage: () => true,
    handleVaxlinkCommand: () => false,
    lookupVaccineInfoByLot: () => state.lookup,
    getExpiryStatus: () => ({ flag: 'valid' }),
    logAnalyticsEvent: () => {},
    playAudioCue: () => {},
    autoFillPanorama: () => {
      state.fills++;
      return { status: 'filled' };
    },
    isAutofillSuccess: () => true,
    isAutofillPending: () => false,
    getPanoramaAgentCandidates: () => [],
    hasPanoramaDeferredDetailData: () => true,
    hasPanoramaDeferredDetailFieldsFilled: () => state.resolved,
    fillPanoramaDeferredDetailFields: () => {
      state.fills++;
    },
    isPrimeFacesAjaxBusy: () => false,
    performance: { now: () => state.now },
    setTimeout: (callback, delay) => {
      callback.delay = delay;
      callback.at = state.now + delay;
      state.timers.push(callback);
      return callback;
    },
    clearTimeout: (callback) => {
      state.timers = state.timers.filter((timer) => timer !== callback);
    },
    console
  };
  const {
    context,
    documentListeners,
    windowListeners,
    storageListeners,
    messageListeners,
    storageReads
  } = createContentHarness(globals);
  // Replace only the page/catalogue dependencies for each case. Ownership and
  // its initial state come from the complete production script above.
  const { document, ...dependencies } = globals;
  Object.assign(context, dependencies);
  Object.assign(context.document, document);
  storageReads
    .find(({ keys }) => keys.includes('vaxlink_workflow_mode_v1'))
    .callback({});
  vm.runInContext(
    'adminDateAutofillEnabled = false; adminTimeAutofillEnabled = false;',
    context
  );
  return {
    ...context,
    context,
    state,
    form,
    documentListeners,
    windowListeners,
    storageListeners,
    messageListeners,
    runTimer(callback = state.timers[0]) {
      assert.ok(callback, 'expected a pending check');
      state.timers = state.timers.filter((timer) => timer !== callback);
      state.now = callback.at;
      return callback();
    },
    setMode: context.updatePanoramaWorkflowMode
  };
}

function interaction(
  f,
  {
    inside = true,
    trusted = true,
    type = 'pointerdown',
    overlay = null,
    control = { form: inside ? f.state.form : {} },
    key,
    ctrlKey = false
  } = {}
) {
  const target = {
    closest: (selector) => (selector.startsWith('input,') ? control : overlay)
  };
  for (const listener of f.documentListeners.get(type))
    listener({
      isTrusted: trusted,
      type,
      target,
      key,
      ctrlKey
    });
}

test('a manual edit during Holding Point readback retains the next missing-lot check', () => {
  const f = fixture();
  const point = {
    id: 'factory_holdingPointLocation:selectOneMenu_input',
    tagName: 'SELECT',
    form: f.form,
    value: 'first'
  };
  f.form.querySelectorAll = (selector) =>
    selector === 'select' ? [point] : [];
  f.context.document.getElementById = (id) => (id === point.id ? point : null);
  const data = f.beginPanoramaAutofill({ lot: 'SAMPLE-1' });
  const owner = data._vaxlinkOwner;
  Object.assign(owner, { lotRecoveryData: data, detailOutcome: 'verified' });
  f.context.currentDoseRecoveryOwner = () => owner;
  f.context.getPanoramaCurrentAgentSelectionText = () => 'Sample Agent';
  f.context.getPanoramaFundedRadioValue = () => 'SHOW_ALL';
  const outcomes = [];
  f.context.reportHoldingPointLotOutcome = (_, result) => outcomes.push(result);
  const option = { value: 'sample', text: 'SAMPLE-1 - Exp. 2099 Dec 31' };
  const blank = { value: '', text: 'Select' };
  const makeWidget = (options, selected) => ({
    id: 'lot',
    select: {
      options,
      value: options[selected].value,
      selectedIndex: selected
    },
    label: { textContent: options[selected].text }
  });
  let widget = makeWidget([blank, option], 1);
  f.context.getPanoramaLotWidget = () => widget;
  let writes = 0;
  f.context.fillPanoramaLotFromSelect = (current, _lot, canSelect) => {
    if (!canSelect(current, option)) return false;
    writes++;
    current.select.selectedIndex = 1;
    current.select.value = option.value;
    current.label.textContent = option.text;
    return true;
  };

  interaction(f, { control: point });
  point.value = 'second';
  widget = makeWidget([blank, option], 0);
  while (!writes) f.runTimer();
  assert.ok(owner.holdingPointRefresh);
  assert.deepEqual(outcomes, []);

  interaction(f);
  assert.ok(owner.cancelled);
  interaction(f, { control: point });
  point.value = 'third';
  widget = makeWidget([blank], 0);
  while (f.state.timers.length) f.runTimer();

  assert.deepEqual(outcomes, ['reselected', 'missing']);
  assert.equal(widget.select.value, '');
  assert.equal(writes, 1);
});

test('a Lot selected while scan-order carry waits stops the fill', async () => {
  const f = fixture();
  const feedback = [];
  const data = f.beginPanoramaAutofill({ lot: 'SAMPLE-1' });
  data._vaxlinkOwner.gridDetail = { scanOrder: true };
  f.context.showCarryProblem = (message) => feedback.push(message);
  f.schedulePanoramaLotSelection(data);
  f.context.readMultipleLot = () => ({ nativeOptions: [], displayed: 'OTHER' });

  await f.runTimer();

  assert.equal(f.state.fills, 0);
  assert.equal(f.state.timers.length, 0);
  assert.match(feedback[0], /Panorama selected a different lot/);
});

test('route loss warns about an unverified Single Lot without touching either chart', async () => {
  for (const scenario of ['conflicting label', 'loading Lot', 'new chart']) {
    const f = fixture();
    const feedback = [];
    const route = Promise.withResolvers();
    const data = f.beginPanoramaAutofill({ lot: 'RC2256' });
    Object.assign(data._vaxlinkOwner, {
      initialAgent: '',
      filledAgent: 'Men-C-ACYW-135',
      scannerRoute: {},
      trayDose: {}
    });
    f.context.readPanoramaScannerRoute = () => route.promise;
    f.context.showVaxlinkToast = (notice) =>
      feedback.push(notice._entryWarning);
    let reads = 0;
    f.context.getPanoramaLotWidget = () => {
      reads++;
      if (scenario !== 'conflicting label') return null;
      return {
        label: { textContent: 'MA7115' },
        select: {
          tagName: 'SELECT',
          value: 'requested',
          selectedIndex: 0,
          options: [{ value: 'requested', text: 'RC2256' }]
        }
      };
    };
    f.schedulePanoramaLotSelection(data);
    const pending = f.runTimer();
    if (scenario === 'new chart') f.state.form = { ...f.form };
    route.resolve({ success: false, reason: 'route_changed' });
    await pending;
    assert.equal(f.state.fills, 0);
    assert.equal(f.state.timers.length, 0);
    if (scenario === 'new chart') {
      assert.deepEqual(feedback, []);
      assert.equal(reads, 0);
    } else {
      assert.match(feedback[0], /RC2256/);
      assert.match(feedback[0], /clear .* before saving/i);
      assert.equal(
        feedback[0].includes('MA7115'),
        scenario === 'conflicting label'
      );
    }
  }
});

test('manual interaction cancels only the active form or its linked overlay', () => {
  for (const options of [
    { inside: true },
    { inside: false, overlay: { id: 'agent_panel' }, linked: true },
    { inside: false, overlay: { id: 'linked-list' }, aria: true },
    { inside: true, type: 'keydown', key: 'a' }
  ]) {
    const f = fixture();
    const data = f.beginPanoramaAutofill({});
    if (options.linked)
      f.context.document.getElementById = () => ({ form: f.form });
    if (options.aria)
      f.form.querySelectorAll = () => [
        {
          getAttribute: (name) =>
            name === 'aria-controls' ? 'linked-list' : null
        }
      ];
    interaction(f, options);
    assert.equal(f.isPanoramaAutofillCurrent(data), false);
  }
  for (const options of [
    { inside: false },
    { inside: false, overlay: { id: 'other_panel' } },
    { inside: true, trusted: false },
    { inside: true, type: 'keydown', key: 'Tab' },
    { inside: true, type: 'keydown', key: 'a', ctrlKey: true }
  ]) {
    const f = fixture();
    const data = f.beginPanoramaAutofill({});
    interaction(f, options);
    assert.equal(f.isPanoramaAutofillCurrent(data), true);
  }
});

test('page callbacks during a field write stop the next write', () => {
  for (const boundary of ['focus', 'input', 'change']) {
    const f = fixture();
    const data = f.beginPanoramaAutofill({});
    const next = { value: 'untouched' };
    const replace = () => {
      f.state.form = { isConnected: true };
    };
    const field = {
      value: 'original',
      focus() {
        if (boundary === 'focus') replace();
      },
      dispatchEvent(event) {
        if (event.type === boundary) replace();
      },
      blur() {}
    };
    assert.throws(
      () =>
        f.runPanoramaAutofill(data, () => {
          f.fillPanoramaMaskedTextInput(field, 'new');
          next.value = 'overwritten';
        }),
      /Autofill stopped/
    );
    assert.equal(next.value, 'untouched');
    if (boundary === 'focus') assert.equal(field.value, 'original');
    if (boundary === 'input') assert.equal(field.value, '');
  }
});

test('a funding click cannot fall through to a stale radio write', () => {
  const f = fixture();
  const data = f.beginPanoramaAutofill({});
  const box = {
    click() {
      f.state.form = { isConnected: true };
    }
  };
  const radio = {
    value: 'PUBLICLY_FUNDED',
    checked: false,
    closest: () => ({ querySelector: () => box })
  };
  f.form.querySelectorAll = () => [radio];
  assert.throws(
    () =>
      f.runPanoramaAutofill(data, () =>
        f.setPanoramaFundedRadioValue(radio.value)
      ),
    /Autofill stopped/
  );
  assert.equal(radio.checked, false);
});

test('a delayed retry cannot write after a newer fill takes ownership', () => {
  for (const invalidate of [false, true]) {
    const f = fixture();
    f.context.hasPanoramaLotSelection = () => true;
    const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
    f.schedulePanoramaLotSelection(data);
    const retry = f.state.timers[0];
    if (invalidate) f.beginPanoramaAutofill({});
    f.runTimer(retry);
    assert.equal(f.state.fills, invalidate ? 0 : 1);
  }
});

test('late corrective passes do not write after manual takeover', () => {
  for (const cancel of [false, true]) {
    const f = fixture();
    f.context.showVaxlinkToast = () => {};
    f.state.resolved = true;
    f.context.hasPanoramaLotSelection = () => true;
    const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
    f.schedulePanoramaLotSelection(data);
    f.runTimer();
    f.runTimer();
    f.runTimer();
    const late = f.state.timers.filter((timer) =>
      [1500, 3500].includes(timer.delay)
    );
    assert.equal(late.length, 2);
    if (cancel) interaction(f);
    for (const callback of late) callback();
    assert.equal(f.state.fills, cancel ? 0 : 2);
  }
});

test('Site selection during a carried fill permits only readback of matching details', async () => {
  for (const scenario of [
    'same values',
    'changed consent',
    'route lost',
    'not yet matched'
  ]) {
    const f = fixture();
    const operations = [];
    const notices = [];
    let busy = false;
    let routeActive = true;
    const record = { id: 'record', tradename: 'Vaccine label', lot: 'TRAIN' };
    const siteControl = { form: f.form };
    const site = {
      id: 'form:createImms_siteSelOne:iTermSelectOneMenu',
      form: f.form,
      contains: (control) => control === siteControl
    };
    f.form.querySelectorAll = (selector) =>
      selector.includes('createImms_siteSelOne') ? [site] : [];
    f.context.document.getElementById = (id) => (id === site.id ? site : null);
    Object.assign(f.context, {
      getPanoramaFormContext: () => ({ kind: 'multiple_detail', ready: true }),
      getPanoramaSelectedAgentTexts: () => ['Agent'],
      hasPanoramaLotSelection: () => true,
      isPrimeFacesAjaxBusy: () => busy,
      checkPanoramaScannerRoute: async () => routeActive,
      readPanoramaScannerRoute: async () => ({ success: routeActive }),
      showVaxlinkToast: (notice) => notices.push(notice),
      async mutateQueueViaBackground(_storageKey, operation, payload) {
        operations.push([operation, payload.written]);
        return operation === 'consume' ? { consumed: record, rows: [] } : {};
      }
    });
    const data = f.beginPanoramaAutofill({ lot: record.lot });
    const dose = { reserved: true, token: 'dose', recordId: record.id, record };
    Object.assign(data._vaxlinkOwner, {
      gridDetail: {},
      scannerRoute: {},
      trayDose: dose,
      writeAttempted: true
    });
    data._vaxlinkQueueContext = {
      storageKey: 'tray',
      recordId: record.id,
      dose
    };
    vm.runInContext("activeTrayReservations.add('dose')", f.context);
    f.state.resolved = scenario !== 'not yet matched';
    f.schedulePanoramaLotSelection(data);
    await f.runTimer();
    busy = true;
    await f.runTimer();
    const fillsBeforeSite = f.state.fills;
    interaction(f, { control: siteControl });
    if (scenario !== 'not yet matched') {
      assert.equal(f.isPanoramaAutofillCurrent(data), true);
      interaction(f, { inside: false, overlay: { id: `${site.id}_panel` } });
      assert.equal(f.isPanoramaAutofillCurrent(data), true);
    }
    if (scenario === 'changed consent') f.state.resolved = false;
    if (scenario === 'route lost') routeActive = false;
    busy = false;
    while (f.state.timers.length) await f.runTimer();
    await new Promise(setImmediate);

    assert.equal(f.state.fills, fillsBeforeSite, scenario);
    assert.deepEqual(
      operations,
      scenario === 'same values'
        ? [['consume', undefined]]
        : [['stop_dose', true]],
      scenario
    );
    if (scenario !== 'same values')
      assert.match(
        notices.at(-1)._entryWarning,
        /could not verify Vaccine label \u00b7 Lot TRAIN\..*Check the saved immunization/
      );
  }
});

// The form can change before an automatic observer has started its next fill.
test('a scanner receipt claims one outcome and late repair checks its foreground route', async () => {
  const f = fixture();
  const messages = [];
  const outcomes = [];
  let acknowledge;
  let started;
  const receiptStarted = new Promise((resolve) => {
    started = resolve;
  });
  let routeActive = true;
  f.context.showVaxlinkToast = () => {};
  f.context.logAnalyticsEvent = (event, values) => {
    if (event === 'autofill_result') outcomes.push(values.success);
  };
  f.context.chrome.runtime.sendMessage = async (message) => {
    messages.push(message);
    if (message.action === 'verifyScannerChartFields') {
      started();
      return new Promise((resolve) => {
        acknowledge = resolve;
      });
    }
    return { success: routeActive };
  };
  f.context.hasPanoramaLotSelection = () => true;
  const fill = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  fill._vaxlinkOwner.scannerDelivery = {
    captureId: 'scanner-capture',
    contextToken: 'owned-form',
    scannerRoute: { epoch: 'epoch', generation: 1, startBy: 5000 }
  };
  f.state.resolved = true;
  f.schedulePanoramaLotSelection(fill);
  await f.runTimer();
  await f.runTimer();
  await f.runTimer();
  await receiptStarted;
  await f.context.finalizeDeferredPanoramaAutofill({ ...fill });
  assert.equal(
    messages.filter(({ action }) => action === 'verifyScannerChartFields')
      .length,
    1
  );
  acknowledge({ success: true });
  await new Promise(setImmediate);
  assert.deepEqual(outcomes, [true]);

  await f.runTimer();
  assert.equal(f.state.fills, 1);
  const late = messages.at(-1);
  assert.equal(late.action, 'checkScannerChart');
  assert.equal(late.captureId, undefined);
  routeActive = false;
  await f.runTimer();
  assert.equal(f.state.fills, 1);
  assert.deepEqual(outcomes, [true]);
});

test('manual takeover applies to a replacement form and before the first fill', () => {
  for (const oldOwner of [false, true]) {
    const f = fixture();
    if (oldOwner) f.beginPanoramaAutofill({});
    f.state.form = { ...f.form };
    interaction(f);
    assert.equal(
      f.isPanoramaAutofillCurrent(f.beginPanoramaAutofill({}, false)),
      false
    );
    assert.equal(
      f.isPanoramaAutofillCurrent(f.beginPanoramaAutofill({})),
      true
    );
  }
});

test('mode transitions cannot revive an old fill and allow new-mode work', () => {
  const f = fixture();
  const old = f.beginPanoramaAutofill({});
  f.setMode('multiple');
  assert.equal(
    f.isPanoramaAutofillCurrent(f.beginPanoramaAutofill({}, false)),
    true
  );
  f.setMode('single');
  assert.equal(f.isPanoramaAutofillCurrent(old), false);
  assert.equal(
    f.isPanoramaAutofillCurrent(f.beginPanoramaAutofill({}, false)),
    true
  );
});

test('popup focus preserves the deliberate chart context and retires the automatic route', () => {
  const f = fixture();
  f.beginPanoramaAutofill({}, true, { automatic: true });
  const kind = 'provider_single';
  const automatic = f.getScannerDeliveryContext(kind);
  const explicit = f.getScannerDeliveryContext(kind, true);
  f.windowListeners.get('blur').forEach((listener) => listener());
  assert.equal(f.isScannerDeliveryContextCurrent(automatic, kind), false);
  assert.equal(f.isScannerDeliveryContextCurrent(explicit, kind, true), true);
  f.context.document.visibilityState = 'hidden';
  f.documentListeners.get('visibilitychange').forEach((listener) => listener());
  f.context.document.visibilityState = 'visible';
  assert.equal(f.isScannerDeliveryContextCurrent(explicit, kind, true), false);
  const changed = f.getScannerDeliveryContext(kind, true);
  interaction(f);
  assert.equal(f.isScannerDeliveryContextCurrent(changed, kind, true), false);
});

test('a changed chart or fill owner permanently revokes its scan token and writer', () => {
  for (const [label, change] of [
    ['workflow changed', (f) => f.setMode('multiple')],
    ['manual edit', (f) => interaction(f)],
    ['new form', (f) => (f.state.form = { isConnected: true })],
    ['detached form', (f) => (f.form.isConnected = false)],
    ['new chart URL', (f) => (f.context.location.href += '?new-chart')],
    ['new detail step', (f) => (f.state.step = 'two')],
    ['new fill', (f) => f.beginPanoramaAutofill({})],
    ['page hidden', (f) => f.windowListeners.get('pagehide')[0]()]
  ]) {
    const f = fixture();
    const data = f.beginPanoramaAutofill({});
    const token = f.getScannerDeliveryContext();
    assert.equal(f.getScannerDeliveryContext(), token);
    assert.equal(f.isScannerDeliveryContextCurrent(token), true);
    assert.equal(f.isPanoramaAutofillCurrent(data), true);
    change(f);
    assert.equal(f.isScannerDeliveryContextCurrent(token), false, label);
    assert.equal(f.isPanoramaAutofillCurrent(data), false, label);
    f.form.isConnected = true;
    const replacement = f.getScannerDeliveryContext();
    assert.notEqual(replacement, token);
    assert.equal(f.isScannerDeliveryContextCurrent(replacement), true);
    assert.equal(f.getScannerDeliveryContext(), replacement);
    assert.equal(f.isScannerDeliveryContextCurrent(token), false);
  }
});

test('a Panorama tab presence check leaves the active fill and delivery tokens current', () => {
  const f = fixture();
  const owner = f.beginPanoramaAutofill({});
  const automatic = f.getScannerDeliveryContext('provider_single');
  const explicit = f.getScannerDeliveryContext('provider_single', true);
  let reply;
  f.messageListeners[0](
    { action: 'getPanoramaIntegration' },
    { id: 'vaxlink-test' },
    (response) => (reply = response)
  );

  assert.equal(reply?.supported, true);
  assert.equal(f.isScannerDeliveryContextCurrent(automatic), true);
  assert.equal(
    f.isScannerDeliveryContextCurrent(explicit, undefined, true),
    true
  );
  assert.equal(f.isPanoramaAutofillCurrent(owner), true);
});

test('manual edit of a newly probed replacement form invalidates its token', () => {
  const f = fixture();
  f.beginPanoramaAutofill({});
  f.state.form = { ...f.form };
  const token = f.getScannerDeliveryContext();
  interaction(f);
  assert.equal(f.isScannerDeliveryContextCurrent(token), false);
});
test('formulation-specific vaccines do not match the broader Agent on a detail step', () => {
  const { context } = createContentHarness();
  assert.equal(context.isAgentTextAccepted('MMR', 'MMRV'), false);
  assert.equal(
    context.isAgentTextAccepted('HB', 'Hepatitis B [HB-pediatric]'),
    false
  );
  assert.equal(
    context.isAgentTextAccepted('HB-pediatric', 'Hepatitis B [HB-pediatric]'),
    true
  );
  for (const [record, intended, different] of [
    [
      { tradename: 'ProQuad', antigen: 'Measles, mumps, rubella, varicella' },
      'MMR-Var',
      'MMR'
    ],
    [
      {
        tradename: 'Engerix-B',
        antigen: 'Hepatitis B',
        generic_name: 'Hepatitis B pediatric strength vaccine'
      },
      'HB-pediatric',
      'HB'
    ],
    [
      {
        tradename: 'Recombivax HB',
        antigen: 'Hepatitis B',
        generic_name: 'Hepatitis B regular strength vaccine'
      },
      'HB',
      'HB-pediatric'
    ]
  ]) {
    assert.equal(
      context.queueRecordMatchesPanoramaAgentText(record, intended),
      true
    );
    assert.equal(
      context.queueRecordMatchesPanoramaAgentText(record, different),
      false
    );
  }
});

test('a pending scanner lookup stays held after losing its chart context or deadline', async () => {
  for (const [label, interrupt] of [
    [
      'focus lost',
      (f) => {
        const token = f.getScannerDeliveryContext();
        f.windowListeners.get('blur').forEach((listener) => listener());
        // The chart reports focus again before the catalogue reply arrives.
        assert.equal(f.isScannerDeliveryContextCurrent(token), false);
      }
    ],
    ['workflow changed', (f) => f.setMode('inventory')],
    ['manual edit', (f) => interaction(f)],
    ['form replaced', (f) => (f.state.form = { ...f.form })],
    ['deadline reached', (f) => (f.state.now = 1100)]
  ]) {
    const f = fixture();
    const lookup = Promise.withResolvers();
    f.state.lookup = lookup.promise;
    const actions = [];
    f.context.chrome.runtime.sendMessage = async ({ action }) => {
      actions.push(action);
      return { success: true };
    };
    const pending = deliverScannerScanToChart(f, '10LOT1', 1100);
    interrupt(f);
    lookup.resolve({});
    const result = await pending;
    assert.equal(result.accepted, false);
    assert.equal(result.status, 'cancelled', label);
    assert.equal(f.state.fills, 0, label);
    assert.deepEqual(actions, []);
  }
});

test('an owned field interaction before the deadline can continue on the same chart', () => {
  const f = fixture();
  const data = f.beginPanoramaAutofill({}, true, {
    automatic: true,
    startBy: 1100
  });
  const field = { value: '', focus() {}, dispatchEvent() {}, blur() {} };
  f.runPanoramaAutofill(data, () =>
    f.fillPanoramaMaskedTextInput(field, '2026/11/24')
  );
  f.state.now = 1100;
  assert.equal(field.value, '2026/11/24');
  assert.equal(f.isPanoramaAutofillCurrent(data), true);
  f.windowListeners.get('blur').forEach((listener) => listener());
  assert.equal(f.isPanoramaAutofillCurrent(data), false);
});

test('one pending watcher restarts stability and reports both late checks', async () => {
  const f = fixture();
  f.state.resolved = true;
  let finalized = 0;
  const observations = [];
  const activity = vm.runInContext('chartActivity', f.context);
  activity.isCurrent = () => true;
  activity.record = (_trace, event, fields) =>
    observations.push({ event, ...fields });
  f.context.hasPanoramaDeferredDetailFieldsFilled = (_data, observed) => {
    if (observed)
      Object.assign(observed, {
        time: f.state.resolved ? 'match' : 'mismatch',
        reason: 'not_requested'
      });
    return f.state.resolved;
  };
  f.context.observePanoramaDetail = () => ({
    time: f.state.resolved ? 'complete' : 'blank'
  });
  f.context.finalizeDeferredPanoramaAutofill = () => finalized++;
  f.context.fillPanoramaDeferredDetailFields = () => {
    f.state.resolved = true;
    f.state.fills++;
    return 1;
  };
  f.context.hasPanoramaLotSelection = () => true;
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  data._vaxlinkOwner.activity = {};
  f.schedulePanoramaLotSelection(data);
  assert.equal(f.state.timers.length, 1);
  f.runTimer();
  f.state.resolved = false;
  f.runTimer();
  assert.equal(f.state.fills, 1);
  assert.equal(finalized, 0);
  assert.equal(f.state.timers.length, 1);
  f.runTimer();
  assert.equal(finalized, 0, 'the repair starts another stability wait');
  f.runTimer();
  assert.equal(finalized, 1);
  assert.deepEqual(
    f.state.timers.map((timer) => timer.delay),
    [1500, 3500]
  );
  f.state.resolved = false;
  await f.runTimer();
  f.context.fillPanoramaDeferredDetailFields = () => 0;
  await f.runTimer();
  const late = observations.filter(({ wake }) => wake === 'late');
  assert.deepEqual(
    observations
      .filter((row) => row.event === 'late_readback')
      .map((row) => [row.delay, row.result]),
    [
      [1500, 'restored'],
      [3500, 'still_populated']
    ]
  );
  assert.equal(late.length, 2);
  assert.equal(late[0].deferredCheck.before.time, 'mismatch');
  assert.equal(late[0].deferredCheck.after.time, 'match');
  assert.equal(finalized, 1);
});

test('detail readbacks distinguish the painted reason from the native value across a funding refresh', () => {
  const f = fixture();
  const data = f.beginPanoramaAutofill({});
  const owner = data._vaxlinkOwner;
  owner.activity = {};
  const rows = [];
  const activity = vm.runInContext('chartActivity', f.context);
  activity.isCurrent = (trace) => trace === owner.activity;
  activity.record = (_trace, event, fields) => rows.push({ event, ...fields });
  const field = {
    id: 'reason_input',
    value: '1',
    options: [{ text: 'Routine' }],
    selectedIndex: 0
  };
  let label = { form: f.form, textContent: 'Select One' };
  let timeField = { value: '09:__' };
  let funding = 'SHOW_ALL';
  const list = { control: {}, rows: [] };
  Object.assign(f.context, {
    getFields: (selectors) =>
      selectors[0].includes('reasonForImmunization') ? [field] : [],
    getPanoramaAdministeredDateTimeFields: () => ({ timeField }),
    getPanoramaFundedRadioValue: () => funding,
    readPanoramaLotList: () => ({ ...list, rows: [...list.rows] }),
    isVisible: () => true,
    getComputedStyle: () => ({ visibility: 'visible' })
  });
  f.context.document.getElementById = () => label;
  f.observePanoramaDetail(data);
  funding = 'PUBLICLY_FUNDED';
  label = { ...label, textContent: 'Routine' };
  list.rows.push({ node: {}, text: 'training option' });
  timeField = { value: '09:30' };
  f.observePanoramaDetail(data);
  f.observePanoramaDetail(data);
  assert.equal(rows.length, 2);
  assert.deepEqual(
    [rows[0].native, rows[0].visible, rows[0].time],
    ['requested', 'blank', 'partial']
  );
  assert.deepEqual(
    [rows[1].funding, rows[1].visible, rows[1].time],
    ['PUBLICLY_FUNDED', 'requested', 'complete']
  );
  assert.deepEqual(Array.from(rows[1].changed), ['label', 'time', 'lot']);
  assert.doesNotMatch(JSON.stringify(rows), /09:30|training option|Routine/);
  let onAjax;
  f.context.jsf = {
    ajax: {
      addOnEvent: (fn) => {
        assert.equal(onAjax, undefined);
        onAjax = fn;
      }
    }
  };
  f.observePanoramaAjax();
  f.observePanoramaAjax();
  f.context.getPanoramaAutofillForm = () => f.form;
  for (const source of [
    { form: f.form, id: 'foo:fundedRadio:bar' },
    { form: {}, id: 'outside' }
  ]) {
    onAjax({ status: 'begin', source });
    onAjax({ status: 'success', source });
  }
  assert.deepEqual(rows.slice(2), [
    { event: 'ajax_complete', source: 'funding' }
  ]);
});

test('a chosen funding category waits for its Lot list and a miss can try the other category once', async () => {
  const f = fixture();
  const events = [];
  const cleanupModes = [];
  const handlers = new Map();
  const selected = { funding: 'SHOW_ALL', lot: false };
  const select = { options: [{ text: 'OLD', value: 'other-lot' }] };
  let searches = 0;
  let rescueStartedAt;
  const slot = {
    innerHTML: '',
    querySelector: () => null,
    querySelectorAll() {
      return ['PUBLICLY_FUNDED', 'NON_PUBLICLY_FUNDED']
        .filter((choice) =>
          this.innerHTML.includes(`data-vl-funded-choice="${choice}"`)
        )
        .map((choice) => ({
          getAttribute: () => choice,
          addEventListener: (_event, callback) => handlers.set(choice, callback)
        }));
    }
  };
  Object.assign(f.context, {
    testSlot: slot,
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    isPanoramaImmunizationPage: () => true,
    getPanoramaFundedRadioValue: () => selected.funding,
    setPanoramaFundedRadioValue: (choice) => {
      selected.funding = choice;
      return 'clicked';
    },
    getPanoramaLotWidget: () => ({ select }),
    hasPanoramaLotSelection: () => selected.lot,
    tryFillPanoramaLot(_lot, { panelRescue }) {
      searches++;
      if (panelRescue) rescueStartedAt ??= f.state.now;
      selected.lot = select.options[0].text === 'N-TRAIN';
      return selected.lot;
    },
    clearPanoramaNonMatchingLot(_data, { resetAgent }) {
      cleanupModes.push(resetAgent);
      return 'review';
    },
    logAnalyticsEvent: (event, payload) => events.push({ event, payload }),
    playAudioCue() {},
    isAutofillSuccess: (result) => result?.status === 'success',
    isAutofillPending: (result) => result?.status === 'pending'
  });
  // Use the actual autofill entry point for the initial and alternate choices.
  f.context.autoFillPanorama = (data) =>
    f.context.runPanoramaAutofill(data, () =>
      f.context.fillPanoramaImmunizationFields(data)
    );
  vm.runInContext(
    'toastRoutineSlot = { querySelector: () => null }; toastFundingSlot = testSlot;',
    f.context
  );
  f.context.applyAutofillSettings({ vaxlink_auto_resolve_funding_v1: false });
  f.state.resolved = true;
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  const initial = f.context.autoFillPanorama(data);
  assert.equal(initial.reason, 'funding_choice_required');
  assert.equal(searches, 0);
  const choosePublic = handlers.get('PUBLICLY_FUNDED');
  await choosePublic();
  await choosePublic();
  f.runTimer();
  f.runTimer();
  assert.equal(searches, 0, 'the old list is still on the form');
  select.options[0].text = 'DIFFERENT LOT';
  for (let attempt = 0; attempt < 15 && f.state.timers.length; attempt++)
    f.runTimer();
  assert.match(slot.innerHTML, /Try the other funding category/);
  assert.deepEqual(cleanupModes, [false]);
  assert.match(slot.innerHTML, /Check the Agent and Lot in Vaccine Details/);
  assert.equal(rescueStartedAt, 3000, 'panel rescue starts after two seconds');
  assert.equal(
    f.state.now - rescueStartedAt,
    3000,
    'a usable list must remain unchanged for three seconds'
  );
  assert.doesNotMatch(
    slot.innerHTML,
    /data-vl-funded-choice="PUBLICLY_FUNDED"/
  );
  assert.equal(
    events.filter(({ event }) => event === 'autofill_result').length,
    0
  );
  await handlers.get('NON_PUBLICLY_FUNDED')();
  f.runTimer();
  select.options[0].text = 'N-TRAIN';
  for (let attempt = 0; attempt < 8 && f.state.timers.length; attempt++)
    f.runTimer();
  await Promise.resolve();
  assert.equal(
    events.filter(({ event }) => event === 'funding_prompt_shown').length,
    2
  );
  assert.equal(
    events.filter(({ event }) => event === 'funding_choice_made').length,
    2
  );
  assert.equal(
    events.filter(({ event }) => event === 'funding_comparison').length,
    0
  );
  assert.deepEqual(
    events
      .filter(({ event }) => event === 'autofill_result')
      .map(({ payload }) => payload.success),
    [true]
  );
});

test('a delayed funding choice rechecks the scanner route and the same form before filling', async () => {
  for (const outcome of ['same chart', 'changed form', 'rejected route']) {
    const f = fixture();
    const { promise, resolve } = Promise.withResolvers();
    let click;
    let checks = 0;
    let resumed;
    const slot = {
      innerHTML: '',
      querySelector: () => null,
      querySelectorAll: () => [
        {
          getAttribute: () => 'NON_PUBLICLY_FUNDED',
          addEventListener: (_event, handler) => (click = handler)
        }
      ]
    };
    Object.assign(f.context, {
      testSlot: slot,
      ensureToastHost() {},
      escapeToastHtml: (text) => text,
      isAutofillPending: (result) => result?.status === 'pending',
      checkPanoramaScannerRoute: () => {
        checks += 1;
        return promise;
      },
      autoFillPanorama: (data) => {
        resumed = data._fundedRadioChoice;
        return { status: 'pending' };
      }
    });
    vm.runInContext(
      'toastReviewSlot = {}; toastRoutineSlot = { querySelector: () => null }; toastFundingSlot = testSlot;',
      f.context
    );
    const data = f.beginPanoramaAutofill({ lot: 'LOT1' }, true, {
      automatic: true,
      startBy: f.state.now + 10
    });
    data._vaxlinkOwner.scannerDelivery = { captureId: 'scan' };
    f.showVaxlinkToast({ ...data, _fundingChoiceRequired: 'manual' });
    f.showVaxlinkToast({ _barcodeFeedback: 'missing_lot' });
    assert.match(slot.innerHTML, /Choose vaccine funding/);
    f.state.now += 60_000;
    const pending = click();
    await click();
    assert.equal(checks, 1, outcome);
    assert.equal(resumed, undefined);
    if (outcome === 'changed form') f.state.form = { ...f.form };
    resolve(outcome !== 'rejected route');
    await pending;
    assert.equal(
      resumed,
      outcome === 'same chart' ? 'NON_PUBLICLY_FUNDED' : undefined,
      outcome
    );
  }
});

test('closing the funding notice cancels the fill without choosing funding', () => {
  const f = fixture();
  const button = {};
  const slot = {
    innerHTML: '',
    querySelector(selector) {
      return selector === '[data-vl-toast-close]' &&
        this.innerHTML.includes('data-vl-toast-close')
        ? button
        : null;
    },
    querySelectorAll: () => []
  };
  Object.assign(f.context, {
    testSlot: slot,
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    autoFillPanorama: () => assert.fail('Funding was chosen')
  });
  vm.runInContext('toastFundingSlot = testSlot;', f.context);
  const data = f.beginPanoramaAutofill({ lot: 'LOT1' });
  f.showVaxlinkToast({ ...data, _fundingChoiceRequired: 'manual' });
  button.onclick();
  assert.equal(data._vaxlinkOwner.cancelled, true);
  assert.equal(slot.innerHTML, '');
});

test('automatic comparison waits for the Agent refresh before offering both funding choices', () => {
  const f = fixture();
  const select = {
    options: [
      { text: 'TRAIN', value: 'public' },
      { text: 'N-TRAIN', value: 'private' }
    ]
  };
  const reports = [];
  const prompts = [];
  let agentMatches = false;
  Object.assign(f.context, {
    panoramaDetailAgentMatches: () => agentMatches,
    tryFillPanoramaAgent: () => (agentMatches = true),
    getPanoramaLotWidget: () => ({ select }),
    getPanoramaFundedRadioValue: () => 'SHOW_ALL',
    tryFillPanoramaLot: () => assert.fail('both entries need staff choice'),
    showVaxlinkToast: (data) => {
      if (data._fundingChoiceRequired)
        prompts.push(data._fundingChoiceRequired);
    },
    logAnalyticsEvent: (event, payload) =>
      reports.push([event, payload.outcome])
  });
  f.schedulePanoramaLotSelection(
    f.beginPanoramaAutofill({
      lot: 'TRAIN',
      tradename: 'Test vaccine',
      nvc_product_status: 'resolved',
      nvc_product_source: 'gtin',
      nvc_concept_code: 'test-vaccine',
      nvc_lot_status: 'missing',
      nvc_lot_matched: false
    })
  );
  f.runTimer();
  f.runTimer();
  assert.deepEqual(prompts, []);
  select.options[0].text = 'TRAIN - Exp. 2099-01-31';
  f.runTimer();
  assert.deepEqual(prompts, ['both']);
  assert.deepEqual(reports, [['funding_comparison', 'both']]);
  assert.equal(f.state.timers.length, 0);
});

test('turning automatic funding off stops a pending Lot selection', () => {
  const f = fixture();
  f.context.initHandsFreeScanner();
  const onChange = f.storageListeners.at(-1);
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  f.schedulePanoramaLotSelection(data);
  assert.equal(f.state.timers.length, 1);
  onChange(
    { vaxlink_auto_resolve_funding_v1: { oldValue: true, newValue: false } },
    'local'
  );
  assert.equal(f.context.isPanoramaAutofillCurrent(data), false);
  assert.equal(f.state.timers.length, 0);
});

test('an unreadable Lot list does not establish a miss before the ten-second deadline', () => {
  const f = fixture();
  const reports = [];
  const notices = [];
  Object.assign(f.context, {
    getPanoramaLotWidget: () => null,
    hasPanoramaLotSelection: () => false,
    tryFillPanoramaLot: () => false,
    showVaxlinkToast: (data) => {
      if (data._fillFeedback) notices.push(data._fillFeedback);
    },
    logAnalyticsEvent: (event, payload) =>
      reports.push([event, payload.success])
  });
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  const started = f.state.now;
  f.schedulePanoramaLotSelection(data);
  for (let attempt = 0; attempt < 24 && f.state.timers.length; attempt++)
    f.runTimer();
  assert.equal(f.state.now - started, 10000);
  assert.deepEqual(notices, ['deadline']);
  assert.deepEqual(reports, [['autofill_result', false]]);
  assert.equal(f.state.timers.length, 0);
});

test('a fully rendered Lot menu can start rescue early and still waits after it', () => {
  for (const mode of [
    'complete',
    'partial',
    'disabled native',
    'late refresh',
    'already open',
    'replaced panel item'
  ]) {
    const f = fixture();
    const option = { text: 'OTHER', value: 'other' };
    const item = (text) => ({
      textContent: text,
      getAttribute: () => null,
      classList: { contains: () => false }
    });
    const select = {
      isConnected: true,
      disabled: mode === 'disabled native',
      value: '',
      options: [{ text: 'Select', value: '' }, option]
    };
    const items = [item('Select')];
    if (mode !== 'partial') items.push(item(option.text));
    const filter = { isConnected: true, value: '', dispatchEvent() {} };
    let visible = mode === 'already open';
    let busy = false;
    const panel = {
      isConnected: true,
      contains: (node) => node === filter,
      getBoundingClientRect: () => ({ width: visible ? 100 : 0, height: 20 }),
      querySelectorAll: () => items
    };
    const widget = {
      id: 'lot',
      root: {
        isConnected: true,
        querySelector: (selector) =>
          selector === '.ui-selectonemenu-trigger'
            ? { click: () => (visible = !visible) }
            : null
      },
      select,
      panel
    };
    const started = f.state.now;
    const rescueTimes = [];
    const notices = [];
    f.context.document.getElementById = (id) =>
      id === 'lot_filter' ? filter : null;
    Object.assign(f.context, {
      getPanoramaFormContext: () => ({ kind: 'multiple_detail', ready: true }),
      getPanoramaCurrentAgentSelectionText: () => 'Training',
      getPanoramaLotWidget: () => widget,
      isPrimeFacesAjaxBusy: () => busy,
      hasPanoramaLotSelection: () => select.value === 'target',
      tryFillPanoramaLot(lot, { panelRescue }) {
        if (select.options.some(({ value }) => value === 'target'))
          select.value = 'target';
        if ((panelRescue || select.disabled) && !filter.value) {
          rescueTimes.push(f.state.now - started);
          if (!visible) data._vaxlinkOwner.openedLotWidget = widget.root;
          data._vaxlinkOwner.lotSearchFilter = { field: filter, value: lot };
          filter.value = lot;
          visible = true;
        }
      },
      clearPanoramaNonMatchingLot: () => 'review',
      showVaxlinkToast: (data) => {
        if (data._fillFeedback) notices.push(f.state.now - started);
      }
    });
    f.state.resolved = true;
    const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
    if (mode === 'late refresh') {
      data._vaxlinkOwner.trayDose = {};
      filter.dispatchEvent = () => {
        if (!filter.value) busy = true;
      };
    }
    f.schedulePanoramaLotSelection(data);

    if (
      ['late refresh', 'already open', 'replaced panel item'].includes(mode)
    ) {
      while (f.state.now - started < 2500) f.runTimer();
      if (mode !== 'replaced panel item') busy = true;
      else items[1] = item(option.text);
      f.runTimer();
      assert.deepEqual(notices, []);
      select.options.push({ text: 'TRAIN', value: 'target' });
      items.push(item('TRAIN'));
      busy = false;
      f.runTimer();
      assert.equal(select.value, 'target');
      assert.deepEqual(rescueTimes, [0]);
      assert.equal(
        visible,
        mode === 'already open',
        'only close a menu VaxLink opened'
      );
      if (mode === 'late refresh') {
        assert.equal(busy, true);
        assert.equal(data._vaxlinkOwner.sawMatchingLot, true);
        busy = false;
      }
      visible = true;
      f.runTimer();
      assert.equal(visible, true, 'leave a reopened menu alone');
      continue;
    }

    while (f.state.timers.length) f.runTimer();
    const rescueAt = mode === 'partial' ? 2000 : 0;
    assert.deepEqual(rescueTimes, [rescueAt], mode);
    assert.deepEqual(notices, [select.disabled ? 5000 : rescueAt + 3000], mode);
  }
});

test('a Lot miss first observed late uses the current list at the deadline', () => {
  for (const replaceAtDeadline of [false, true]) {
    const f = fixture();
    const notices = [];
    const reports = [];
    const select = { options: [] };
    let cleanups = 0;
    Object.assign(f.context, {
      getPanoramaLotWidget: () => ({ select }),
      hasPanoramaLotSelection: () => false,
      tryFillPanoramaLot: () => false,
      clearPanoramaNonMatchingLot: () => {
        cleanups++;
        return 'review';
      },
      showVaxlinkToast: (data) => {
        if (data._fillFeedback)
          notices.push([data._fillFeedback, data._lotNeedsReview]);
      },
      logAnalyticsEvent: (event, payload) => {
        if (event === 'autofill_result') reports.push(payload.success);
      }
    });
    const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
    const started = f.state.now;
    f.schedulePanoramaLotSelection(data);
    while (f.state.now - started < 7500) f.runTimer();
    select.options = [{ text: 'OTHER', value: 'other' }];
    while (f.state.now - started < 9500) f.runTimer();
    assert.deepEqual(notices, []);
    if (replaceAtDeadline) select.options = [];
    f.runTimer();
    assert.equal(f.state.now - started, 10000);
    assert.deepEqual(
      notices,
      replaceAtDeadline
        ? [['deadline', undefined]]
        : [['lot_not_matched', true]]
    );
    assert.equal(cleanups, replaceAtDeadline ? 0 : 1);
    assert.deepEqual(reports, [false]);
    assert.equal(f.state.timers.length, 0);
  }
});

test('a counted detail miss after a possible product selection preserves it for review', async () => {
  const f = fixture();
  const notices = [],
    changes = [];
  const select = {
    isConnected: true,
    options: [{ text: 'OTHER', value: 'other' }]
  };
  Object.assign(f.context, {
    getPanoramaFormContext: () => ({ kind: 'multiple_detail', ready: true }),
    getPanoramaCurrentAgentSelectionText: () => 'Training',
    getPanoramaAdministeredDateTimeFields: () => ({
      dateField: { value: '2026/11/24' }
    }),
    getPanoramaLotWidget: () => ({ select }),
    hasPanoramaLotSelection: () => false,
    tryFillPanoramaLot: () => false,
    cleanUpPanoramaLotMiss: () => 'empty',
    showVaxlinkToast: (data) => notices.push(data),
    mutateQueueViaBackground: async (_key, op, payload) => {
      changes.push([op, payload.written]);
      return { rows: [{ id: 'record' }] };
    }
  });
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  Object.assign(data._vaxlinkOwner, {
    trayDose: { reserved: true, token: 'dose', recordId: 'record' },
    writeAttempted: true,
    sawMatchingLot: true
  });
  vm.runInContext("activeTrayReservations.add('dose')", f.context);
  f.schedulePanoramaLotSelection(data);
  while (f.state.timers.length) await f.runTimer();
  await new Promise(setImmediate);
  assert.deepEqual(changes, [['stop_dose', true]]);
  assert.equal(
    notices.some((notice) => notice._doseKept),
    false
  );
});

test('an unconfirmed release reports the held dose without offering a decision', async () => {
  const f = fixture();
  const notices = [];
  f.context.showVaxlinkToast = (data) => notices.push(data);
  f.context.mutateQueueViaBackground = async () => ({});
  const owner = {
    writeAttempted: true,
    trayDose: { reserved: true, token: 'dose', recordId: 'record' }
  };
  vm.runInContext("activeTrayReservations.add('dose')", f.context);
  assert.equal(await f.context.stopTrayDose(owner, true), false);
  assert.equal(notices[0]._unconfirmedDose, 'dose');
  assert.match(notices[0]._entryWarning, /could not verify the held dose/);
});

test('a Lot that settles within two seconds skips routine progress', () => {
  const f = fixture();
  const notices = [];
  let verified = 0;
  let lotMatches = false;
  Object.assign(f.context, {
    hasPanoramaLotSelection: () => lotMatches,
    tryFillPanoramaLot: () => false,
    finalizeDeferredPanoramaAutofill() {
      verified++;
    },
    showVaxlinkToast: (data) => notices.push(data._fillProgress)
  });
  f.state.resolved = true;
  const started = f.state.now;
  f.schedulePanoramaLotSelection(f.beginPanoramaAutofill({ lot: 'TRAIN' }));
  f.runTimer();
  lotMatches = true;
  while (f.state.timers[0]?.at < started + 2000) f.runTimer();

  assert.equal(verified, 1);
  assert.deepEqual(notices, []);
});

test('a slow Single finishes only the stability check that started before timeout', () => {
  for (const change of [
    'none',
    'busy',
    'consent',
    'lot',
    'duplicate',
    'form',
    'late'
  ]) {
    const f = fixture();
    const started = f.state.now;
    const verified = [];
    let busy = false;
    let lot = true;
    Object.assign(f.context, {
      hasPanoramaLotSelection: () => lot,
      isPrimeFacesAjaxBusy: () => busy,
      finalizeDeferredPanoramaAutofill: () =>
        verified.push(f.state.now - started),
      showVaxlinkToast() {}
    });
    const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
    f.schedulePanoramaLotSelection(data);
    while (f.state.timers[0]?.at < started + 9500) f.runTimer();
    f.state.resolved = true;
    f.runTimer();
    assert.equal(f.state.now - started, 9500);
    const writes = f.state.fills;
    if (change === 'busy') busy = true;
    if (change === 'duplicate') {
      const text = 'TRAIN - Exp. 2099 Aug 31';
      const options = [
        { text, value: 'first' },
        { text, value: 'second' }
      ];
      const select = { options, selectedIndex: 0, value: 'first' };
      f.context.getPanoramaLotWidget = () => ({ id: 'lot', select });
      f.context.showDuplicateLotSelectionWarning = () => {};
    }
    f.runTimer();
    assert.equal(f.state.now - started, 10000);
    assert.deepEqual(verified, []);
    if (change !== 'busy') {
      assert.equal(f.state.timers[0]?.at - started, 10200);
      if (change === 'consent') f.state.resolved = false;
      if (change === 'lot') lot = false;
      if (change === 'duplicate') {
        assert.equal(data._vaxlinkOwner.duplicateLotSelection.value, 'first');
        const { select } = f.context.getPanoramaLotWidget();
        select.selectedIndex = 1;
        select.value = 'second';
      }
      if (change === 'form') f.state.form = { isConnected: true };
      if (change === 'late') f.state.timers[0].at += 2000;
      f.runTimer();
    }
    assert.deepEqual(verified, change === 'none' ? [10200] : [], change);
    assert.equal(f.state.fills, writes, change);
    assert.equal(f.state.timers.length, 0, change);
  }
});

test('a long Lot wait shows progress and a repeatedly repaired Time reaches review', () => {
  const f = fixture();
  const notices = [];
  let lotMatches = false;
  Object.assign(f.context, {
    hasPanoramaLotSelection: () => lotMatches,
    tryFillPanoramaLot: () => false,
    fillPanoramaDeferredDetailFields() {
      f.state.resolved = true;
      return 1;
    },
    getPanoramaDeferredDetailFieldsNeedingReview: () => ['time'],
    showVaxlinkToast(data) {
      notices.push([
        data._fillProgress || data._fillFeedback,
        data._reviewFields
      ]);
    }
  });
  const data = f.beginPanoramaAutofill({ lot: 'TRAIN' });
  const started = f.state.now;
  f.schedulePanoramaLotSelection(data);
  while (f.state.timers[0].at < started + 2000) f.runTimer();
  assert.deepEqual(notices, []);
  f.runTimer();
  assert.equal(f.state.now - started, 2000);
  assert.deepEqual(notices, [['retrying', undefined]]);

  lotMatches = true;
  while (f.state.timers.length) {
    f.state.resolved = false;
    f.runTimer();
  }
  assert.deepEqual(notices.slice(0, 2), [
    ['retrying', undefined],
    ['checking_details', undefined]
  ]);
  assert.equal(notices.length, 3);
  assert.equal(notices[2][0], 'deadline_details');
  assert.deepEqual(notices[2][1], ['time']);
});

test('a changed Multiple detail Agent permanently cancels deliberate and carried Lot fills', () => {
  for (const automatic of [false, true]) {
    const f = fixture();
    let selected = 'Hepatitis B [HB]';
    const agent = { form: f.form };
    f.context.getPanoramaFormContext = () => ({
      kind: 'multiple_detail',
      ready: true
    });
    f.context.isPanoramaChartActive = () => true;
    f.context.getPanoramaDetailAgentFields = () => [agent];
    f.context.getPanoramaSelectedAgentTexts = () => [selected];
    const fill = f.beginPanoramaAutofill({ lot: 'LOT1' }, true, { automatic });
    assert.equal(f.isPanoramaAutofillCurrent(fill), true);
    selected = '[HB] Hepatitis B';
    assert.equal(f.isPanoramaAutofillCurrent(fill), true);
    selected = 'Hepatitis B Pediatric [HB-pediatric]';
    for (const listener of f.documentListeners.get('change'))
      listener({ isTrusted: false, type: 'change', target: agent });
    selected = 'Hepatitis B [HB]';
    assert.equal(
      f.context.runPanoramaAutofill(fill, () =>
        assert.fail('old Lot fill wrote after the original Agent returned')
      ),
      false
    );
  }
});
