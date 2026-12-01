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
          },
          recentEvents: [{ note: 'OLD-EVENT' }]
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
  assert.doesNotMatch(
    JSON.stringify(all),
    /UNLISTEDLOT|00123456789012|OLD-EVENT/
  );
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
