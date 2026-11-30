import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/shared/expiry-date.js';
import { useTrayDose } from '../extension/popup/use-dose.js';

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
  globalThis.document = {
    getElementById: (id) => (id === 'output' ? output : null)
  };
  globalThis.chrome = {
    runtime: {
      sendMessage(_message, done) {
        if (activityFails) this.lastError = { message: 'Worker unavailable' };
        done();
        delete this.lastError;
      }
    },
    tabs: {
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
  return { queries, messages, output };
}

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
      /ready for entry/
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
  assert.match(view.output.innerHTML, /Review the chart before saving/);
});
