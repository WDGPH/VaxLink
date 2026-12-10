import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const chart = {
  id: 9,
  active: true,
  url: 'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/chart'
};
const outside = { id: 4, active: true, url: 'https://example.test/' };
const receiptKey = 'vaxlink_live_tray_receipt_v1';
const trayKey = 'multiple_inject_queue_v1';
const scan = { rawText: '(10)TESTLOT', source: 'web-serial' };

function setup(options = {}) {
  const session = new Map();
  const h = createBackgroundHarness(makeTestNvcBundle(), {
    sessionStorage: session,
    ...options
  });
  const notifications = [];
  h.context.chrome.notifications = {
    create(id, data, done) {
      notifications.push({ id, data });
      done();
    }
  };
  return { h, session, notifications };
}

test('a scan away from a form gets a private receipt only after the dose is saved', async () => {
  for (const tabs of [
    [],
    [outside, { ...chart, active: false }],
    [{ ...outside, url: chart.url.replace('recordImms/chart', 'search/home') }]
  ]) {
    const { h, session, notifications } = setup({ tabs });
    const result = await h.captureScannerScan(scan);
    const [row] = h.storageData.get(trayKey);
    assert.equal(result.queuedToWorkflow, true);
    assert.equal(session.get(receiptKey).recordId, row.id);
    assert.equal(notifications.length, 1);
    assert.equal(notifications[0].data.silent, true);
    assert.match(
      notifications[0].data.message,
      /No chart was filled.*choose Use/
    );
    assert.doesNotMatch(JSON.stringify(notifications), /TESTLOT|Test vaccine/);
    assert.ok(
      h.tabMessages.every(
        ({ message }) =>
          !['vaxlinkScanCaptured', 'vaxlinkGridScanCaptured'].includes(
            message.action
          )
      )
    );
  }
});

test('show a receipt on the active chart and distinguish loading, occupied and unsupported forms', async () => {
  for (const [kind, blockedBy, reason] of [
    ['provider_single', 'panorama_busy', 'loading'],
    ['multiple_grid', 'no_grid_rows', 'unready'],
    ['non_provider_single', 'already_has_vaccine', 'occupied'],
    ['unknown', 'unrecognized_title', 'no_form']
  ]) {
    const { h, session, notifications } = setup({
      tabs: [chart],
      tabResponse: {
        supported: true,
        contextToken: 'sample-document',
        shown: true,
        formContext: { kind, ready: false, blockedBy }
      }
    });
    await h.captureScannerScan(scan);
    assert.equal(session.get(receiptKey)?.reason, reason);
    assert.equal(
      h.tabMessages.find(
        ({ message }) => message.action === 'showScannerTrayReceipt'
      )?.message.reason,
      reason
    );
    assert.equal(notifications.length, 0);
  }
});

test('respect tray-only preferences and keep ordinary receipts out of other scan workflows', async () => {
  const cases = [
    { storage: { vaxlink_workflow_mode_v1: 'inventory' } },
    {
      storage: {
        vaxlink_single_scan_autofill_v1: false,
        vaxlink_grid_scan_autofill_v1: false
      }
    },
    { storage: { vaxlink_notice_review_seconds_v1: 'off' } },
    { idleState: 'locked' },
    { rawText: 'no vaccine' }
  ];
  for (const { rawText, ...options } of cases) {
    const { h, session, notifications } = setup(options);
    await h.captureScannerScan(rawText ? { ...scan, rawText } : scan);
    assert.equal(session.has(receiptKey), false);
    assert.equal(notifications.length, 0);
  }
});
