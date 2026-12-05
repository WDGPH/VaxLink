import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createContentHarness } from './helpers/clinic-sim.js';

test('charts use saved durations and pick up changes for the next scan', () => {
  const delays = [];
  const { context, storageReads, storageListeners } = createContentHarness({
    setTimeout: (_, ms) => delays.push(ms),
    clearTimeout() {}
  });
  const { routine, review, critical } = context.VaxLinkWorkflow.NOTICE_LEVELS;
  storageReads
    .find(({ keys }) => keys.includes(routine.key))
    .callback({
      [routine.key]: 120,
      [review.key]: 0,
      [critical.key]: 300
    });
  context.ensureToastHost = () => {};
  context.escapeToastHtml = (text) => text;
  context.playAudioCue = () => {};
  vm.runInContext(
    'toastRoutineSlot = {}; toastReviewSlot = {}; toastWarningSlot = {};',
    context
  );
  context.showVaxlinkToast({ _gridAdded: true });
  context.showVaxlinkToast({ _barcodeFeedback: 'parse_error' });
  context.showVaxlinkToast({ expiry_flag: 'expired' });
  assert.deepEqual(delays, [120000, 300000]);

  for (const listener of storageListeners)
    listener(
      {
        [routine.key]: { newValue: 0 },
        [review.key]: { newValue: -1 },
        [critical.key]: {}
      },
      'local'
    );
  context.showVaxlinkToast({ _gridAdded: true });
  context.showVaxlinkToast({ _barcodeFeedback: 'parse_error' });
  context.showVaxlinkToast({ expiry_flag: 'expired' });
  assert.deepEqual(delays, [120000, 300000, 45000]);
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
