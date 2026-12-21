import assert from 'node:assert/strict';
import vm from 'node:vm';
import { createBackgroundHarness, makeTestNvcBundle } from './clinic-sim.js';
import { fixture, shown } from './panorama-lot-fixture.js';

export const storageKey = 'multiple_inject_queue_v1';
export const date = '2026/11/24';

export function connectMultipleTray(
  context,
  records,
  intercept = (message, send) => send(message)
) {
  const url = context.location.href;
  const tab = { id: 42, url, active: true };
  const sender = {
    id: context.chrome.runtime.id,
    frameId: 0,
    documentId: 'grid-chart',
    url,
    tab
  };
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    tabs: [tab],
    storage: { [storageKey]: records }
  });
  const send = (message) => worker.sendMessage(message, sender);
  const readStorage = context.chrome.storage.local.get;
  context.chrome.storage.local.get = (keys, reply) => {
    if (keys?.length === 1 && keys[0] === storageKey)
      return reply({ [storageKey]: worker.storageData.get(storageKey) });
    return readStorage(keys, reply);
  };
  context.chrome.runtime.sendMessage = (message, reply) => {
    const result = intercept(message, send);
    if (reply) void result.then(reply);
    return result;
  };
  return { worker, send };
}

export async function multipleChart({
  agents = ['MMR', 'HPV', 'HB'],
  singleUse = [],
  debug = false,
  watchHistory = false,
  manualLast = false,
  orderedScans = false
} = {}) {
  const navigationListeners = new Map();
  const chart = fixture(
    watchHistory && {
      navigation: {
        addEventListener(type, listener) {
          if (!navigationListeners.has(type)) navigationListeners.set(type, []);
          navigationListeners.get(type).push(listener);
        }
      }
    }
  );
  const { context, state, documentListeners, storageListeners } = chart;
  const url = context.location.href;
  const form = context.getPanoramaAutofillForm();
  const records = agents.map((agent, index) => ({
    id: String(index),
    lot: 'SAMPLE-' + index,
    generic_name: agent,
    ...(singleUse.includes(index)
      ? { dose_tracking: 'single_use' }
      : { remaining_doses: 2 })
  }));
  const saved = () => worker.storageData.get(storageKey);
  const newReservations = [];
  const holds = {
    route: null,
    release: null,
    confirmRelease: true,
    blockedRoutes: 0
  };
  const { worker, send } = connectMultipleTray(
    context,
    records,
    (message, send) => {
      if (
        watchHistory &&
        message.operation === 'reserve_dose' &&
        !message.payload.requireReservation
      )
        newReservations.push(message.payload.id);
      if (
        holds.route &&
        message.action === 'checkScannerChart' &&
        message.scannerRoute
      ) {
        holds.blockedRoutes++;
        return holds.route.promise.then(() => send(message));
      }
      return holds.release && message.operation === 'stop_dose'
        ? holds.release.promise.then(() =>
            holds.confirmRelease
              ? send(message)
              : { success: true, rows: saved() }
          )
        : send(message);
    }
  );

  const gridAgents = agents.map(() => '');
  const gridRows = records.map(({ id }) => ({
    form,
    isConnected: true,
    getAttribute: (key) => ({ 'data-ri': id, 'data-rk': 'row-' + id })[key],
    getBoundingClientRect: shown
  }));
  let visibleRows = gridRows;
  const detail = {
    agent: agents[0],
    date,
    offeredLot: 'SAMPLE-2',
    selectedLot: '',
    ready: true
  };
  let kind = 'multiple_grid';
  let retry;
  let navigationTimeout;
  let observeForm;
  const fills = [];
  const scanOrderNotices = [];
  const skippedNotices = [];
  const realFill = context.autoFillPanorama;
  const realLotWidget = context.getPanoramaLotWidget;
  const replaceDetailSelect = () => {
    if (detail.select) {
      detail.select.isConnected = false;
      detail.select.form = null;
    }
    detail.select = {
      form,
      tagName: 'SELECT',
      isConnected: true,
      get value() {
        return detail.selectedLot ? 'chosen' : '';
      },
      get selectedIndex() {
        return detail.selectedLot ? 2 : -1;
      },
      get options() {
        const { offeredLot, selectedLot } = detail;
        return [
          { text: offeredLot, value: 'pf' },
          { text: 'N-' + offeredLot, value: 'npf' },
          ...(selectedLot ? [{ text: selectedLot, value: 'chosen' }] : [])
        ];
      }
    };
  };
  replaceDetailSelect();
  Object.assign(context, {
    getPanoramaFormContext: () => ({ kind, ready: detail.ready }),
    getPanoramaMultipleGridRows: () => visibleRows,
    getPanoramaMultipleGridRowState: (index) => ({
      agentText: gridAgents[index],
      dateText: date
    }),
    fillPanoramaMultipleGridAgent(index, data) {
      context.assertPanoramaAutofillWrite();
      gridAgents[index] = data.generic_name;
      return true;
    },
    getPanoramaCurrentAgentSelectionText: () => detail.agent,
    getPanoramaAdministeredDateTimeFields: () => ({
      dateField: { value: detail.date }
    }),
    getPanoramaLotWidget: () => ({
      label: { textContent: detail.selectedLot },
      select: detail.select
    }),
    autoFillPanorama(data) {
      fills.push(data);
      return { status: 'pending' };
    },
    showVaxlinkToast(data) {
      if (data._carryScanOrder) scanOrderNotices.push(state.step);
    },
    handleUnusedSkippedDose(record, canRemove, token) {
      skippedNotices.push({ ...record, canRemove, token });
    },
    setTimeout(callback, delay) {
      if (delay === 500) retry = callback;
      if (delay === 10000) navigationTimeout = callback;
      return 1;
    },
    clearTimeout() {},
    MutationObserver: class {
      constructor(callback) {
        observeForm = callback;
      }
      observe() {}
      disconnect() {}
    }
  });

  if (debug || watchHistory) {
    const changes = { vaxlink_recent_activity_enabled: { newValue: true } };
    for (const listener of storageListeners) listener(changes, 'local');
    await new Promise(setImmediate);
  }
  const gridToken = orderedScans && context.getScannerDeliveryContext(kind);
  const route =
    orderedScans && (await send({ action: 'checkScannerChart' })).scannerRoute;
  for (const { id } of records) {
    if (manualLast && id === records.at(-1).id) {
      gridAgents[id] = agents[id];
      continue;
    }
    const result = await context.useTrayVaccine(
      id,
      gridToken || context.getScannerDeliveryContext(kind, true),
      route ? { ...route, startBy: Date.now() + 10000 } : null
    );
    assert.equal(result.status, 'grid_added');
  }

  const clickAction = (textContent, id) => {
    const target = { closest: () => ({ textContent, id, form }) };
    let prevented = false;
    for (const type of ['pointerdown', 'click']) {
      for (const listener of documentListeners.get(type))
        listener({
          type,
          isTrusted: true,
          target,
          preventDefault: () => (prevented = true),
          stopImmediatePropagation() {}
        });
    }
    return !prevented;
  };

  async function enterDetails({
    visible,
    count = agents.length,
    agent = agents[0],
    offeredLot = 'SAMPLE-2',
    administrationDate = date
  } = {}) {
    assert.equal(clickAction('Enter Details'), true);
    if (visible) {
      visibleRows = visible.map((index) => gridRows[index]);
      await context.observeMultipleSession();
    }
    kind = 'multiple_detail';
    state.step = '1-of-' + count;
    Object.assign(detail, { agent, offeredLot, date: administrationDate });
  }

  async function fillFirstDetail() {
    await enterDetails();
    await context.observeMultipleSession();
    assert.deepEqual(
      fills.map(({ lot }) => lot),
      ['SAMPLE-0']
    );
    await context.finalizeDeferredPanoramaAutofill(fills[0]);
  }

  async function exportDebug() {
    vm.runInContext('chartActivity.flush()', context);
    const { rows } = await worker.sendMessage(
      { action: 'exportRecentActivity' },
      { id: 'vaxlink-test', url: 'chrome-extension://vaxlink-test/popup.html' }
    );
    // Runtime messaging delivers serialized rows into the caller's realm.
    return structuredClone(rows);
  }

  return {
    ...chart,
    worker,
    form,
    detail,
    agents,
    records,
    url,
    saved,
    fills,
    holds,
    clickAction,
    enterDetails,
    fillFirstDetail,
    exportDebug,
    realFill,
    realLotWidget,
    replaceDetailSelect,
    scanOrderNotices,
    skippedNotices,
    newReservations,
    navigationListeners,
    retry: () => retry(),
    navigationTimeout: () => navigationTimeout(),
    observeForm: () => observeForm(),
    orderedRoute: route && { ...route, startBy: Date.now() + 10000 },
    orderedToken: gridToken
  };
}
