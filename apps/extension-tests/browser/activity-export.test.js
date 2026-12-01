import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  openExtensionProfile,
  simulateUnlockedWorkstation
} from './extension.js';

test('exports during an Inventory save', { timeout: 30000 }, async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await simulateUnlockedWorkstation(worker);
  const firstSeenAt = '2026-06-09T15:00:00.000Z';
  const [yesterday, today, tomorrow] = await worker.evaluate(
    async ({ bundle, firstSeenAt }) => {
      const dates = [-1, 0, 1].map((offset) => {
        const date = new Date();
        date.setDate(date.getDate() + offset);
        return analyticsDayKey(date);
      });
      const [yesterday, today, tomorrow] = dates;
      const day = (key, count) => {
        const stats = createAnalyticsDay(key);
        stats.workflows.single.liveScans = count;
        stats.autofill.success = count;
        return stats;
      };
      await chrome.storage.local.set({
        nvc_bundle_override: bundle,
        vaxlink_workflow_mode_v1: 'inventory',
        [INVENTORY_BATCH_KEY]: [
          {
            id: 'existing',
            lot: '=1+1',
            tradename: '=UPPER("sample")',
            name: '+SUM(A1:A9)',
            manufacturer: '@sample',
            expiry_days_remaining: -5
          }
        ],
        [ANALYTICS_STORAGE_KEY]: {
          version: 1,
          deviceId: 'sample-device',
          deviceLabel: 'Sample workstation',
          firstSeenAt,
          days: {
            [tomorrow]: {
              ...day(tomorrow, 5),
              funding: { single: 3, both: 1, unmatched: 2 }
            },
            [today]: { ...day(today, 3), expiry: { noticesShown: 1 } },
            [yesterday]: {
              ...day(yesterday, 2),
              expiry: { expiringSoon: 5 },
              queues: { maxInventoryDepth: 9 },
              vaccines: { 'HISTORICAL-LOT': 2 },
              funding: { prompts: 2, choices: 1 }
            }
          }
        }
      });
      return dates;
    },
    { bundle: makeTestNvcBundle(), firstSeenAt }
  );

  const ui = (id) => page.locator('#' + id);
  const metric = (name) =>
    page.getByRole('row', { name, exact: true }).waitFor();
  await page.addInitScript(() => {
    const { createObjectURL, revokeObjectURL } = URL;
    window.downloadUrls = new Map();
    URL.createObjectURL = (blob) => {
      const url = createObjectURL(blob);
      window.downloadUrls.set(url, { type: blob.type, revoked: false });
      return url;
    };
    URL.revokeObjectURL = (url) => {
      revokeObjectURL(url);
      const download = window.downloadUrls.get(url);
      if (download) download.revoked = true;
    };
    const set = chrome.storage.local.set.bind(chrome.storage.local);
    chrome.storage.local.set = (values, ...args) => {
      if (Object.hasOwn(values, 'vaxlink_analytics_v1'))
        window.popupWroteAnalytics = true;
      return set(values, ...args);
    };
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.waitForFunction(async (today) => {
    const { vaxlink_analytics_v1: activity } = await chrome.storage.local.get(
      'vaxlink_analytics_v1'
    );
    return activity.days[today]?.popupOpens === 1;
  }, today);
  await ui('analyticsToggleBtn').click();
  await metric('Scans 3 10');
  await ui('closePanelBtn').click();
  const bypass = ui('continueWithoutScannerBtn');
  if (await bypass.isVisible()) await bypass.click();

  await worker.evaluate(() => {
    const original = setStorage;
    const saving = Promise.withResolvers();
    const paused = Promise.withResolvers();
    globalThis.resumeInventorySave = paused.resolve;
    setStorage = async (values) => {
      if (Object.hasOwn(values, INVENTORY_BATCH_KEY)) {
        saving.resolve();
        await paused.promise;
      }
      return original(values);
    };
    globalThis.inventoryCapture = routePhysicalScannerCapture({
      rawText: '(01)00123456789012(10)UNLISTEDLOT'
    });
    return saving.promise;
  });
  const download = async (button, filename) => {
    const [file] = await Promise.all([
      page.waitForEvent('download'),
      ui(button).click()
    ]);
    assert.match(file.suggestedFilename(), filename);
    return readFile(await file.path(), 'utf8');
  };
  try {
    await ui('inventoryTrayMenu').locator('summary').click();
    const csv = await download('exportCsvBtn', /^vaxlink-inventory-.*\.csv$/);
    // Text must open as text in a spreadsheet, while negative day counts stay numeric.
    for (const cell of [
      `"'=1+1"`,
      `"'=UPPER(""sample"")"`,
      `"'+SUM(A1:A9)"`,
      `"'@sample"`,
      '"-5"'
    ]) {
      assert.ok(csv.includes(cell), cell);
    }
    assert.doesNotMatch(csv, /UNLISTEDLOT/);
  } finally {
    await worker.evaluate(() => globalThis.resumeInventorySave());
  }
  assert.equal(
    (await worker.evaluate(() => globalThis.inventoryCapture)).queued,
    true
  );
  await ui('analyticsToggleBtn').click();
  const all = JSON.parse(
    await download('exportAllAnalyticsBtn', /^vaxlink-activity-.*\.json$/)
  );
  assert.deepEqual(Object.keys(all.days), [yesterday, today, tomorrow]);
  assert.equal(all.deviceId, 'sample-device');
  assert.equal(all.deviceLabel, 'Sample workstation');
  assert.equal(all.firstSeenAt, firstSeenAt);
  assert.equal(all.days[today].popupOpens, 1);
  assert.equal(all.rollup.workflows.single.liveScans, 10);
  assert.equal(all.rollup.workflows.inventory.liveScans, 1);
  assert.equal(all.rollup.autofill.success, 10);
  assert.equal(all.rollup.queues.maxInventoryDepth, 9);
  assert.deepEqual(all.rollup.exports, {
    inventoryCount: 1,
    inventoryRows: 1
  });
  assert.deepEqual(all.rollup.vaccines, { 'HISTORICAL-LOT': 2 });
  assert.deepEqual(all.rollup.funding, {
    prompts: 2,
    choices: 1,
    single: 3,
    both: 1,
    unmatched: 2
  });
  assert.equal(all.rollup.expiry.expiringSoon, 5);
  assert.equal(all.rollup.expiry.noticesShown, 1);
  assert.equal(all.days[yesterday].expiry.noticesShown, undefined);
  assert.doesNotMatch(JSON.stringify(all), /UNLISTEDLOT|00123456789012/);
  await metric('Inventory exports 1 1');
  await metric('Expiry notices shown 1 1');
  const types = await page.waitForFunction(() => {
    const downloads = Array.from(window.downloadUrls.values());
    return (
      downloads.length === 2 &&
      downloads.every(({ revoked }) => revoked) &&
      downloads.map(({ type }) => type)
    );
  });
  assert.deepEqual(await types.jsonValue(), [
    'text/csv;charset=utf-8',
    'application/json;charset=utf-8'
  ]);
  assert.equal(await page.evaluate(() => !!window.popupWroteAnalytics), false);
});

test('Settings clears retained activity only after confirmation', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      [MULTIPLE_INJECT_QUEUE_KEY]: [{ id: 'dose', lot: 'SAMPLE' }],
      [INVENTORY_BATCH_KEY]: [{ id: 'inventory', lot: 'SAMPLE' }],
      [PENDING_SCAN_INBOX_KEY]: [{ captureId: 'held', rawText: 'SAMPLE' }],
      [SKIPPED_DOSE_HISTORY_KEY]: [{ id: 'skipped', lot: 'SAMPLE' }],
      [SCANNER_PROFILE_STORAGE_KEY]: 'sample-profile',
      [SCANNER_PORT_INFO_STORAGE_KEY]: {
        usbVendorId: 1504,
        usbProductId: 4608
      },
      [WORKFLOW_MODE_KEY]: 'inventory',
      [VaxLinkWorkflow.HUD_POSITION_KEY]: { left: 150, top: 250 },
      vaxlink_hud_hidden_v1: true,
      [VaxLinkRecentActivity.preferenceKey]: true
    });
    await chrome.storage.session.set({
      [RECENT_CHART_LOTS_KEY]: [{ id: 'recent', lot: 'SAMPLE' }]
    });
    await recentActivity.recordWorker({
      event: 'tray_storage',
      operation: 1,
      mode: 'multiple',
      stage: 'none',
      ms: 0,
      rows: 1,
      reservations: 0,
      review: 0
    });
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#settingsToggleBtn').click();
  const clear = page.locator('#clearActivityBtn');
  const dialog = page.locator('#clearActivityDialog');
  await clear.click();
  assert.equal(
    await dialog
      .getByRole('button', { name: 'Cancel' })
      .evaluate((el) => el === document.activeElement),
    true
  );
  await page.keyboard.press('Escape');
  assert.equal(
    await worker.evaluate(async () => (await getHeldScannerScans()).length),
    1
  );
  await clear.click();
  await page.locator('#confirmClearActivityBtn').click();
  await page.getByText('Local activity cleared.', { exact: true }).waitFor();
  const result = await worker.evaluate(async () => {
    const local = await chrome.storage.local.get(null);
    const session = await chrome.storage.session.get(null);
    return {
      retained: [
        MULTIPLE_INJECT_QUEUE_KEY,
        INVENTORY_BATCH_KEY,
        PENDING_SCAN_INBOX_KEY,
        SKIPPED_DOSE_HISTORY_KEY
      ].filter((key) => key in local),
      recent: RECENT_CHART_LOTS_KEY in session,
      debug: VaxLinkRecentActivity.sessionKey in session,
      enabled: local[VaxLinkRecentActivity.preferenceKey],
      configured:
        !!local[SCANNER_PROFILE_STORAGE_KEY] ||
        !!local[SCANNER_PORT_INFO_STORAGE_KEY] ||
        local[SCANNER_DAEMON_ENABLED_KEY] === true,
      mode: local[WORKFLOW_MODE_KEY],
      hud: local[VaxLinkWorkflow.HUD_POSITION_KEY],
      hudHidden: local.vaxlink_hud_hidden_v1,
      days: local[ANALYTICS_STORAGE_KEY].days
    };
  });
  assert.deepEqual(result, {
    retained: [],
    recent: false,
    debug: false,
    enabled: true,
    configured: false,
    mode: 'inventory',
    hud: { left: 150, top: 250 },
    hudHidden: true,
    days: {}
  });
});

test('Settings resets the HUD position independently of activity and preferences', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      [VaxLinkWorkflow.HUD_POSITION_KEY]: { left: 1200, top: 900 },
      vaxlink_hud_hidden_v1: true,
      [GRID_SCAN_AUTOFILL_KEY]: false,
      [INVENTORY_BATCH_KEY]: [{ id: 'inventory', lot: 'SAMPLE' }]
    });
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#settingsToggleBtn').click();
  const reset = page.getByRole('button', { name: 'Reset HUD position' });
  await reset.click();
  await page.getByText('HUD position reset.', { exact: true }).waitFor();
  assert.ok(await reset.isEnabled());
  const retained = await worker.evaluate(async () => {
    const local = await chrome.storage.local.get(null);
    return {
      savedPosition: VaxLinkWorkflow.HUD_POSITION_KEY in local,
      hidden: local.vaxlink_hud_hidden_v1,
      gridAutofill: local[GRID_SCAN_AUTOFILL_KEY],
      inventoryLot: local[INVENTORY_BATCH_KEY][0].lot
    };
  });
  assert.deepEqual(retained, {
    savedPosition: false,
    hidden: true,
    gridAutofill: false,
    inventoryLot: 'SAMPLE'
  });
});
