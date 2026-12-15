import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import '../extension/shared/expiry-date.js';
import { ScanQueueManager } from '../extension/popup-inventory.js';
import {
  bindPopupTrayControls,
  useTrayDose
} from '../extension/popup/use-dose.js';
import { popupSender } from './helpers/clinic-sim.js';
import { multipleChart } from './helpers/panorama-multiple-fixture.js';

const tabId = 17;
const selected = { id: 'chosen-scan', lot: 'TRAINING-LOT' };
const readyChart = {
  supported: true,
  ready: true,
  formContext: { ready: true },
  contextToken: 'ready-form-token'
};
const chartProbe = [
  tabId,
  { action: 'getPanoramaIntegration', forTrayUse: true },
  { frameId: 0 }
];

function popup(
  t,
  { tabs = [{ id: tabId }], reply, activityFails = false } = {}
) {
  const previous = { chrome: globalThis.chrome, document: globalThis.document };
  t.after(() => Object.assign(globalThis, previous));
  const queries = [];
  const messages = [];
  const output = { style: {} };
  let tabActivated;
  let messageReceived;
  globalThis.document = {
    getElementById: (id) => (id === 'output' ? output : null)
  };
  globalThis.chrome = {
    runtime: {
      id: 'vaxlink-test',
      onMessage: {
        addListener: (listener) => {
          messageReceived = listener;
        }
      },
      sendMessage(_message, done) {
        if (activityFails) this.lastError = { message: 'Worker unavailable' };
        done();
        delete this.lastError;
      }
    },
    storage: { onChanged: { addListener() {} } },
    tabs: {
      onActivated: {
        addListener: (listener) => {
          tabActivated = listener;
        }
      },
      async query(options) {
        queries.push(options);
        return tabs;
      },
      async sendMessage(id, message, target) {
        messages.push([id, message, target]);
        return reply?.(message);
      }
    }
  };
  return {
    queries,
    messages,
    output,
    activate: (id) => {
      tabs[0] = { id };
      return tabActivated();
    },
    chartChanged: () =>
      messageReceived(
        { action: 'trayAvailabilityChanged' },
        {
          id: 'vaxlink-test',
          frameId: 0,
          tab: { id: tabs[0].id, active: true }
        }
      )
  };
}

test('popup Use tracks reserved doses and discards stale chart answers', async (t) => {
  const probes = [];
  const view = popup(t, {
    reply(message) {
      assert.deepEqual(message, {
        action: 'getPanoramaIntegration',
        forTrayAvailability: true
      });
      const probe = Promise.withResolvers();
      probes.push(probe);
      return probe.promise;
    }
  });
  const list = { querySelectorAll: () => [] };
  const manager = new ScanQueueManager({
    storageKey: 'multiple_inject_queue_v1',
    summaryEl: {},
    listEl: list,
    onUseRecord() {}
  });
  const useUnavailable = () =>
    !/<button[^>]+data-use-id="chosen-scan"(?![^>]* disabled)/.test(
      list.innerHTML
    );
  bindPopupTrayControls(manager, 'multiple', 'Immunization');
  assert.equal(view.queries.length, 0);
  const row = {
    ...selected,
    dose_tracking: 'manual',
    remaining_doses: 2,
    dose_reservations: [{ token: 'own-dose' }]
  };
  manager.setRows([row]);
  await setImmediate();
  assert.equal(useUnavailable(), false);

  const reserved = { ...row, remaining_doses: 1 };
  manager.setRows([reserved]);
  await setImmediate();
  assert.equal(useUnavailable(), true);
  assert.match(list.innerHTML, /In progress/);
  probes[0].resolve({ trayTakeovers: [row.id] });
  await setImmediate();
  assert.equal(
    useUnavailable(),
    true,
    'the older tray snapshot must be ignored'
  );
  probes[1].resolve({ trayTakeovers: [row.id] });
  await setImmediate();
  assert.equal(
    useUnavailable(),
    false,
    'the original detail may take over its dose'
  );

  view.chartChanged();
  await setImmediate();
  assert.equal(useUnavailable(), true);
  const refresh = view.activate(23);
  await setImmediate();
  probes[3].resolve({ trayTakeovers: [] });
  await refresh;
  probes[2].resolve({ trayTakeovers: [row.id] });
  await setImmediate();
  assert.equal(
    useUnavailable(),
    true,
    'the previous tab can no longer grant Use'
  );
});

test('checking Use availability leaves the detail reservation and click token intact', async () => {
  const { context, enterDetails, messageListeners, records, saved } =
    await multipleChart({
      agents: ['MMR'],
      singleUse: [0]
    });
  await enterDetails();
  context.chrome.runtime.getURL = (name) =>
    'chrome-extension://vaxlink-test/' + name;
  const original = context.getScannerDeliveryContext('multiple_detail', true);
  const reserved = saved()[0].dose_reservations;
  let availability;
  messageListeners[0](
    { action: 'getPanoramaIntegration', forTrayAvailability: true },
    popupSender,
    (reply) => {
      availability = reply;
    }
  );
  assert.deepEqual(Object.keys(availability), ['trayTakeovers']);
  assert.deepEqual(Array.from(availability.trayTakeovers), [records[0].id]);
  assert.equal(
    context.isScannerDeliveryContextCurrent(original, 'multiple_detail', true),
    true
  );
  assert.equal(saved()[0].dose_reservations, reserved);
});

test('tray Use does not contact a chart for Inventory, expired or reference-only rows', async (t) => {
  const view = popup(t);
  await useTrayDose(selected, 'inventory');
  await useTrayDose(
    { ...selected, barcode_expiry: '2000-01-01' },
    'immunization'
  );
  await useTrayDose({ ...selected, reference_only: true }, 'immunization');
  assert.deepEqual(view.queries, []);
  assert.deepEqual(view.messages, []);
});

test('tray Use requires an active, supported chart and a ready form token', async (t) => {
  for (const [name, chart, expected] of [
    ['no active tab', undefined, /Open a Panorama immunization form/],
    ['no chart integration', undefined, /Open a supported Panorama/],
    ['unsupported chart', { supported: false }, /Open a supported Panorama/],
    ['chart not ready', { ...readyChart, ready: false }, /ready for entry/],
    [
      'form not ready',
      { ...readyChart, formContext: { ready: false } },
      /Provider Recorded and Non-Provider Recorded single immunizations.*Multiple Immunizations form.*ready for entry/
    ],
    ['no form token', { ...readyChart, contextToken: null }, /ready for entry/]
  ]) {
    await t.test(name, async (t) => {
      const noTab = name === 'no active tab';
      const view = popup(t, {
        tabs: noTab ? [] : [{ id: tabId }],
        reply() {
          if (!chart) throw new Error('No receiving end');
          return chart;
        }
      });
      await useTrayDose(selected, 'immunization');
      assert.deepEqual(view.messages, noTab ? [] : [chartProbe]);
      assert.match(view.output.innerHTML, expected);
    });
  }
});

test('tray Use sends the chosen scan to the ready top frame once while the fill is pending', async (t) => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  let fills = 0;
  const view = popup(t, {
    activityFails: true,
    reply(message) {
      if (message.action === 'getPanoramaIntegration') return readyChart;
      fills += 1;
      if (fills > 1) return { success: true };
      started.resolve();
      return finish.promise;
    }
  });
  const first = useTrayDose(selected, 'immunization');
  try {
    await started.promise;
    await useTrayDose({ id: 'other-scan' }, 'immunization');
    assert.deepEqual(view.messages, [
      chartProbe,
      [
        tabId,
        {
          action: 'useTrayVaccine',
          recordId: selected.id,
          contextToken: readyChart.contextToken
        },
        { frameId: 0 }
      ]
    ]);
    assert.deepEqual(view.queries, [{ active: true, currentWindow: true }]);
  } finally {
    finish.resolve({ success: true });
    await first;
  }
  assert.match(view.output.innerHTML, /Review the entries in Panorama/);
});
