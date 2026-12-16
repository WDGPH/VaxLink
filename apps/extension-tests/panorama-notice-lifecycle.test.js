import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createContentHarness } from './helpers/clinic-sim.js';

test('retired notice durations fall back to the default for each level', () => {
  const { context } = createContentHarness();
  const { NOTICE_LEVELS, noticeDuration } = context.VaxLinkWorkflow;
  for (const [level, { key, seconds }] of Object.entries(NOTICE_LEVELS)) {
    for (const saved of [30, 60, 120, 300]) {
      assert.equal(noticeDuration(level, { [key]: saved }), seconds);
    }
  }
});

test('charts use saved durations and pick up changes for the next scan', () => {
  const { context, storageReads, storageListeners } = createContentHarness({
    document: { createElement: () => ({ setAttribute() {} }) },
    setTimeout() {},
    clearTimeout() {}
  });
  const { routine, review, critical } = context.VaxLinkWorkflow.NOTICE_LEVELS;
  storageReads
    .find(({ keys }) => keys.includes(routine.key))
    .callback({
      [routine.key]: 5,
      [review.key]: 0,
      [critical.key]: 45
    });
  context.ensureToastHost = () => {};
  context.escapeToastHtml = (text) => text;
  context.playAudioCue = () => {};
  const slot = () => ({
    firstElementChild: {
      isConnected: true,
      prepend(label) {
        this.label = label;
      }
    },
    replaceChildren() {
      this.innerHTML = '';
    }
  });
  context.slots = [slot(), slot(), slot()];
  vm.runInContext(
    '[toastRoutineSlot, toastReviewSlot, toastWarningSlot] = slots',
    context
  );
  context.showVaxlinkToast({ _gridAdded: true });
  context.showVaxlinkToast({ _barcodeFeedback: 'parse_error' });
  context.showVaxlinkToast({ expiry_flag: 'expired' });
  const [receipt, warning, alert] = context.slots;
  assert.equal(receipt.firstElementChild.label.textContent, 'Closes in 5s');
  assert.match(warning.innerHTML, /barcode_feedback/);
  assert.equal(warning.firstElementChild.label, undefined);
  assert.equal(alert.firstElementChild.label.textContent, 'Closes in 45s');

  for (const listener of storageListeners)
    listener(
      {
        [routine.key]: { newValue: 'off' },
        [review.key]: { newValue: 'off' },
        [critical.key]: { newValue: 'off' }
      },
      'local'
    );
  context.showVaxlinkToast({ _gridAdded: true });
  context.showVaxlinkToast({ _barcodeFeedback: 'parse_error' });
  context.showVaxlinkToast({ expiry_flag: 'expired' });
  assert.equal(receipt.innerHTML, '');
  assert.equal(warning.innerHTML, '');
  assert.match(alert.innerHTML, /Expired vaccine/);
  assert.equal(
    context.VaxLinkWorkflow.noticeDuration('critical', {
      [critical.key]: 'off'
    }),
    0
  );
});

test('dismissal counts only visible, focused time, including partial seconds', () => {
  let now = 0;
  let focused = false;
  let tick;
  let delay;
  let dismissals = 0;
  const { context, windowListeners, documentListeners } = createContentHarness({
    performance: { now: () => now },
    document: {
      hasFocus: () => focused,
      createElement: () => ({ setAttribute() {} })
    },
    setTimeout(callback, ms) {
      tick = callback;
      delay = ms;
    },
    clearTimeout() {
      tick = undefined;
    }
  });
  const labelHost = {
    isConnected: true,
    prepend(node) {
      this.label = node;
    }
  };
  context.bindScanNotice(
    { firstElementChild: labelHost },
    5,
    () => dismissals++
  );
  assert.equal(tick, undefined);
  assert.equal(labelHost.label.textContent, 'Paused · 5s');
  now = 10000;
  focused = true;
  const refresh = (listeners, type) =>
    listeners.get(type).find((fn) => fn === context.refreshNoticeCountdowns)();
  refresh(windowListeners, 'focus');
  assert.equal(labelHost.label.textContent, 'Closes in 5s');
  now += 1400;
  focused = false;
  refresh(windowListeners, 'blur');
  assert.equal(labelHost.label.textContent, 'Paused · 4s');
  assert.equal(tick, undefined);
  now += 30000;
  focused = true;
  context.document.visibilityState = 'hidden';
  refresh(windowListeners, 'focus');
  assert.equal(tick, undefined);
  context.document.visibilityState = 'visible';
  refresh(documentListeners, 'visibilitychange');
  assert.equal(delay, 600);
  now += delay;
  tick();
  assert.equal(labelHost.label.textContent, 'Closes in 3s');
  assert.equal(dismissals, 0);
  now += 3000;
  tick();
  assert.equal(dismissals, 1);
  assert.equal(tick, undefined);
});

test('a listed Multiple Details Lot still shows original-chart review when review notices are off', () => {
  const { context, storageReads } = createContentHarness();
  context.escapeToastHtml = (text) => text;
  const { review } = context.VaxLinkWorkflow.NOTICE_LEVELS;
  storageReads
    .find(({ keys }) => keys.includes(review.key))
    .callback({ [review.key]: 'off' });
  const slot = () => ({
    innerHTML: '',
    replaceChildren() {
      this.innerHTML = '';
    }
  });
  const warning = slot();
  const reviewNotice = slot();
  context.slots = [warning, reviewNotice];
  vm.runInContext('[toastWarningSlot, toastReviewSlot] = slots', context);
  const feedback = {
    _vaxlinkOwner: { kind: 'multiple_detail' },
    _fillFeedback: 'lot_listed'
  };
  context.showAutofillReviewToast(feedback);
  assert.equal(warning.innerHTML, '');
  assert.equal(reviewNotice.innerHTML, '');

  context.showAutofillReviewToast({ ...feedback, _doseNeedsReview: true });
  assert.match(warning.innerHTML, /Lot is listed/);
  assert.doesNotMatch(warning.innerHTML, /Review dose/);
  assert.equal(reviewNotice.innerHTML, '');

  context.showAutofillReviewToast({
    ...feedback,
    _fillFeedback: 'different_lot_selected'
  });
  assert.match(warning.innerHTML, /Panorama changed the lot entry/);
  assert.doesNotMatch(warning.innerHTML, /Review dose|data-delete-detail/);
});

test('the duplicate Lot warning persists through completion and clears with its chart record', () => {
  const { context, documentListeners, storageReads } = createContentHarness();
  const { review, routine } = context.VaxLinkWorkflow.NOTICE_LEVELS;
  storageReads
    .find(({ keys }) => keys.includes(review.key))
    .callback({ [review.key]: 'off', [routine.key]: 0 });
  const reset = new Map();
  const form = {
    isConnected: true,
    addEventListener: (type, listener) => reset.set(type, listener),
    removeEventListener: (type) => reset.delete(type)
  };
  let currentForm = form;
  let selectionConfirmed = true;
  let widgetAvailable = true;
  let observe;
  let observerStarts = 0;
  const close = {};
  const warning = {
    innerHTML: '',
    querySelector: (selector) =>
      selector === '[data-vl-toast-close]' ? close : null,
    replaceChildren() {
      this.innerHTML = '';
    }
  };
  const receipt = {};
  const select = {};
  const option = {
    classList: { contains: () => false },
    getAttribute: () => null
  };
  const panel = {
    contains: (node) => node === option,
    getBoundingClientRect: () => ({ width: 160, height: 60 })
  };
  context.document.body = {};
  context.document.removeEventListener = (type, listener) => {
    const listeners = documentListeners.get(type);
    const index = listeners.indexOf(listener);
    if (index !== -1) listeners.splice(index, 1);
  };
  Object.assign(context, {
    warning,
    receipt,
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    getPanoramaAutofillForm: () => currentForm,
    getPanoramaLotWidget: () => (widgetAvailable ? { select, panel } : null),
    getPanoramaFundingRadios: () => [],
    readAgreedNativeLot: (widget) => (widget ? '94-SAMPLE' : ''),
    isConfirmedDuplicateLotSelection: () => selectionConfirmed,
    getPanoramaMultiStepIndicatorKey: () => '',
    MutationObserver: class {
      constructor(callback) {
        observe = callback;
      }
      observe() {
        observerStarts += 1;
      }
      disconnect() {
        observe = undefined;
      }
    }
  });
  vm.runInContext(
    'toastDuplicateLotSlot = warning; toastRoutineSlot = receipt; activeWorkflowMode = "immunization";',
    context
  );
  const newFill = () => {
    context.owner = {
      kind: 'provider_single',
      form,
      url: context.location.href,
      step: '',
      detailOutcome: 'verified',
      duplicateLotSelection: {
        count: 2,
        label: '94-SAMPLE - Exp. 2027 Aug 31',
        funding: 'PUBLICLY_FUNDED'
      }
    };
    vm.runInContext('panoramaAutofillOwner = owner;', context);
    return { _vaxlinkOwner: context.owner, lot: '94-SAMPLE' };
  };

  const first = newFill();
  context.showDuplicateLotSelectionWarning(first);
  assert.match(
    warning.innerHTML,
    /role="alert" data-vl-notice="duplicate_lot"/
  );
  assert.match(warning.innerHTML, /selected the first matching entry/);
  assert.match(warning.innerHTML, /94-SAMPLE - Exp\. 2027-08-31/);
  assert.doesNotMatch(warning.innerHTML, /before saving/);
  assert.equal(
    first._vaxlinkOwner.duplicateLotSelection.label,
    '94-SAMPLE - Exp. 2027 Aug 31'
  );
  assert.equal(
    context.displayPanoramaLotLabel('N-ABC - Exp. 2027/02/03 (NPF)'),
    'N-ABC - Exp. 2027-02-03 (NPF)'
  );
  assert.equal(
    context.displayPanoramaLotLabel('ABC - Exp. 2027 Feb 29'),
    'ABC - Exp. 2027 Feb 29'
  );
  assert.equal(context.VaxLinkRecentActivity.noticeType('duplicate_lot'), true);
  const original = warning.innerHTML;
  context.showDuplicateLotSelectionWarning(first);
  context.showVaxlinkToast(first);
  assert.match(receipt.innerHTML, /Autofill complete/);
  assert.equal(warning.innerHTML, original);
  assert.equal(observerStarts, 1);

  close.onclick();
  assert.equal(warning.innerHTML, '');
  assert.equal(observe, undefined);
  assert.equal(reset.has('reset'), false);
  context.showDuplicateLotSelectionWarning(first);
  assert.equal(warning.innerHTML, '');

  const existing = newFill();
  existing._vaxlinkOwner.duplicateLotSelection.alreadySelected = true;
  context.showDuplicateLotSelectionWarning(existing);
  assert.match(
    warning.innerHTML,
    /Panorama already had a matching entry selected/
  );
  assert.doesNotMatch(warning.innerHTML, /VaxLink selected the first/);
  context.clearDuplicateLotOnManualChoice({
    isTrusted: false,
    type: 'change',
    target: select
  });
  assert.match(warning.innerHTML, /duplicate_lot/);
  context.clearDuplicateLotOnManualChoice({
    isTrusted: true,
    type: 'click',
    target: { closest: () => option }
  });
  assert.equal(warning.innerHTML, '');
  assert.equal(
    documentListeners
      .get('click')
      .includes(context.clearDuplicateLotOnManualChoice),
    false
  );

  context.showDuplicateLotSelectionWarning(newFill());
  reset.get('reset')();
  assert.equal(warning.innerHTML, '');
  context.showDuplicateLotSelectionWarning(newFill());
  widgetAvailable = false;
  selectionConfirmed = false;
  observe();
  assert.match(warning.innerHTML, /duplicate_lot/);
  widgetAvailable = true;
  observe();
  assert.equal(warning.innerHTML, '');
  selectionConfirmed = true;
  context.showDuplicateLotSelectionWarning(newFill());
  currentForm = { isConnected: true };
  observe();
  assert.equal(warning.innerHTML, '');
  assert.equal(reset.has('reset'), false);
});

test('a detail Lot notice follows equivalent controls on the same detail', async () => {
  for (const change of [
    'equivalent',
    'changed lot',
    'changed agent',
    'changed during route check',
    'takeover',
    'close'
  ]) {
    const { context } = createContentHarness();
    const form = { isConnected: true };
    let position = '1-of-2';
    let agent = 'MMR';
    let select = { value: 'original' };
    const clicks = [];
    let native = { click: () => clicks.push('original') };
    let refresh;
    let listener;
    let noticeButton;
    let closeButton;
    const slot = {
      get innerHTML() {
        return this.html;
      },
      set innerHTML(html) {
        this.html = html;
        closeButton = html.includes('data-vl-toast-close') ? {} : null;
        noticeButton = {
          addEventListener(_event, callback) {
            listener = callback;
          }
        };
      },
      querySelector(selector) {
        if (selector === '[data-vl-toast-close]') return closeButton;
        if (
          selector === '[data-delete-detail]' &&
          this.html?.includes('data-delete-detail')
        )
          return noticeButton;
        if (
          selector === '[data-vl-lot-miss]' &&
          this.html?.includes('data-vl-lot-miss')
        )
          return {};
        return null;
      },
      contains: (node) => node === noticeButton,
      replaceChildren() {
        this.innerHTML = '';
      }
    };
    const owner = {
      kind: 'multiple_detail',
      form,
      url: context.location.href,
      step: position,
      detailAgent: 'mmr',
      scannerRoute: {},
      cancelled: true
    };
    context.document.body = {};
    Object.assign(context, {
      owner,
      slot,
      ensureToastHost() {},
      escapeToastHtml: (text) => text,
      getPanoramaFormContext: () => ({ kind: 'multiple_detail', ready: true }),
      getPanoramaAutofillForm: () => form,
      getPanoramaMultiStepIndicatorKey: () => position,
      readGridDetailIdentity: () => ({ agent, date: '2026/11/27' }),
      getPanoramaLotWidget: () => ({ select }),
      getPanoramaDisplayedLot: ({ select }) => select.value,
      getNativeDetailDelete: () => native,
      checkPanoramaScannerRoute: async () => true,
      MutationObserver: class {
        constructor(callback) {
          refresh = callback;
        }
        observe() {}
        disconnect() {
          refresh = null;
        }
      }
    });
    vm.runInContext(
      'toastCarrySlot = slot; panoramaAutofillOwner = owner;',
      context
    );
    context.showVaxlinkToast({
      _vaxlinkOwner: owner,
      _fillFeedback: 'lot_not_matched'
    });
    const original = noticeButton;
    const oldListener = listener;
    assert.match(slot.innerHTML, /vl-toast info persistent show/);
    assert.match(slot.innerHTML, /data-delete-detail>Delete</);
    assert.match(slot.innerHTML, /aria-label="Dismiss notification">×</);
    assert.doesNotMatch(slot.innerHTML, />Dismiss<|choose Delete in Panorama/);
    if (change === 'close') {
      closeButton.onclick();
      assert.equal(slot.innerHTML, '');
      assert.equal(refresh, null);
      await oldListener({ currentTarget: original, isTrusted: true });
      assert.deepEqual(clicks, []);
      continue;
    }
    if (change === 'changed during route check') {
      const checking = Promise.withResolvers();
      const route = Promise.withResolvers();
      context.checkPanoramaScannerRoute = () => {
        checking.resolve();
        return route.promise;
      };
      await listener({ currentTarget: original, isTrusted: false });
      assert.deepEqual(clicks, []);
      const pending = listener({ currentTarget: original, isTrusted: true });
      await checking.promise;
      assert.deepEqual(clicks, []);
      select = { value: 'replacement' };
      route.resolve(true);
      await pending;
      assert.deepEqual(clicks, []);
      assert.equal(original.textContent, 'Use Delete in Panorama');
      continue;
    }
    if (change === 'equivalent') {
      native = { click: () => clicks.push('replacement') };
      select = { value: 'original' };
    }
    if (change === 'changed lot') select.value = 'different';
    if (change === 'changed agent') agent = 'HPV';
    if (change === 'takeover')
      vm.runInContext('panoramaContextGeneration += 1', context);
    refresh();
    assert.notEqual(noticeButton, original, change);
    assert.equal(
      !!slot.querySelector('[data-delete-detail]'),
      change === 'equivalent',
      change
    );
    await oldListener({ currentTarget: original, isTrusted: true });
    if (change === 'equivalent')
      await listener({ currentTarget: noticeButton, isTrusted: true });
    else assert.match(slot.innerHTML, /choose Delete in Panorama/);
    assert.deepEqual(
      clicks,
      change === 'equivalent' ? ['replacement'] : [],
      change
    );
    position = '2-of-2';
    refresh();
    assert.equal(slot.innerHTML, '');
    assert.equal(refresh, null);
  }
});

test('dismissing a notice cannot clear a newer notice in the same slot', () => {
  const { context } = createContentHarness();
  let finishDismissal;
  const original = {
    classList: { remove() {} },
    remove() {
      toast = null;
    }
  };
  const replacement = {};
  let toast = original;
  context.setTimeout = (callback) => {
    finishDismissal = callback;
  };
  context.dismissToast({ querySelector: () => toast });
  assert.equal(original.inert, true);
  toast = replacement;
  finishDismissal();
  assert.equal(toast, replacement);
});

test('the catalogue close waits for a saved dismissal and can be retried', async () => {
  const { context } = createContentHarness();
  const button = { setAttribute() {} };
  const slot = {
    innerHTML: '',
    querySelector: () => button,
    replaceChildren() {
      this.innerHTML = '';
    }
  };
  Object.assign(context, {
    slot,
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    getPanoramaAgentCandidates: () => []
  });
  vm.runInContext('toastCatalogueSlot = slot;', context);
  let acknowledgement = Promise.withResolvers();
  context.chrome.runtime.sendMessage = (request) => {
    assert.equal(request.action, 'dismissHeldCatalogueNotice');
    assert.equal(request.id, 'held');
    return acknowledgement.promise;
  };
  context.showChartCatalogueNotice(
    { lot: 'TESTLOT', lookup_error_category: 'not_found' },
    'held',
    { held: true }
  );
  const first = button.onclick({ currentTarget: button });
  assert.equal(button.disabled, true);
  assert.match(slot.innerHTML, /data-vl-toast-close/);
  acknowledgement.resolve({ success: false });
  await first;
  assert.equal(button.disabled, false);
  assert.equal(button.title, 'Retry dismissal');
  assert.match(slot.innerHTML, /data-vl-toast-close/);

  acknowledgement = Promise.withResolvers();
  const retry = button.onclick({ currentTarget: button });
  acknowledgement.resolve({ success: true });
  await retry;
  assert.equal(slot.innerHTML, '');
});

test('Inventory mode stays dismissed on the same chart until the chart or mode changes', () => {
  const { context } = createContentHarness();
  const close = {};
  const slot = {
    innerHTML: '',
    querySelector: () => close,
    replaceChildren() {
      this.innerHTML = '';
    }
  };
  context.document.body = {};
  Object.assign(context, { slot, ensureToastHost() {} });
  const setMode = (mode) =>
    vm.runInContext(`activeWorkflowMode = '${mode}';`, context);
  vm.runInContext('toastInventorySlot = slot;', context);
  setMode('inventory');
  context.updateInventoryModeNotice();
  assert.match(slot.innerHTML, /Inventory mode/);
  close.onclick();
  context.updateInventoryModeNotice();
  assert.equal(slot.innerHTML, '');
  context.location.hash = '#topPageAnchor';
  context.updateInventoryModeNotice();
  assert.equal(slot.innerHTML, '');

  context.location.search = '?chart=sample';
  context.updateInventoryModeNotice();
  assert.match(slot.innerHTML, /Inventory mode/);
  close.onclick();
  setMode('immunization');
  context.updateInventoryModeNotice();
  setMode('inventory');
  context.updateInventoryModeNotice();
  assert.match(slot.innerHTML, /Inventory mode/);
});
