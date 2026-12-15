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
      const fixture = {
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
      };
      // A startup catalogue refresh also writes analytics through this queue.
      await analyticsStore.run(() => chrome.storage.local.set(fixture));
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
  await metric('Funding prompts 0 2');
  await page.evaluate(async () => {
    const { loadAnalyticsSummary } = await import('/popup/activity.js');
    await loadAnalyticsSummary();
  });
  await metric('Funding prompts 0 2');
  const all = JSON.parse(
    await download('exportAllAnalyticsBtn', /^vaxlink-activity-.*\.json$/)
  );
  await ui('activityExportStatus')
    .filter({ hasText: 'Activity download started.' })
    .waitFor();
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

test('Select all resets the six displayed categories and preserves preferences', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  const previousEvent = await worker.evaluate(async () => {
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
      [VaxLinkWorkflow.HUD_HIDDEN_KEY]: true,
      [GRID_SCAN_AUTOFILL_KEY]: false
    });
    await chrome.storage.session.set({
      [RECENT_CHART_LOTS_KEY]: [{ id: 'recent', lot: 'SAMPLE' }]
    });
    await recentActivity.manage('setRecentActivity', true);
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
    const { rows } = await recentActivity.manage('exportRecentActivity');
    return rows.findLast(
      (row) => row.event === 'tray_storage' && row.rows === 1
    );
  });
  assert.ok(previousEvent, 'the recorded tray event is present before reset');
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#settingsToggleBtn').click();
  await page.locator('#clearActivityBtn').click();
  const dialog = page.getByRole('dialog', { name: 'Reset VaxLink' });
  const all = dialog.getByRole('checkbox', { name: 'Select all', exact: true });
  const hud = dialog.getByRole('checkbox', { name: 'HUD position' });
  const confirm = dialog.getByRole('button', { name: 'Reset', exact: true });
  const checked = dialog.locator('input[name="section"]:checked');
  assert.equal(await dialog.getByRole('checkbox').count(), 7);
  assert.equal(await confirm.isEnabled(), false);
  await all.check();
  assert.equal(await checked.count(), 6);
  await all.uncheck();
  assert.equal(await checked.count(), 0);
  assert.equal(await confirm.isEnabled(), false);
  await hud.check();
  assert.equal(await all.evaluate((el) => el.indeterminate), true);
  await all.click();
  assert.equal(await checked.count(), 6);
  assert.equal(await all.evaluate((el) => el.indeterminate), false);
  await confirm.click();
  await page
    .locator('#clearActivityStatus')
    .filter({
      hasText: /^Selected items reset\. Choose Set up to pair again\.$/
    })
    .waitFor();
  const result = await worker.evaluate(async (previous) => {
    const local = await chrome.storage.local.get(null);
    const session = await chrome.storage.session.get(null);
    const debug = await recentActivity.manage('exportRecentActivity');
    return {
      trays: [local[MULTIPLE_INJECT_QUEUE_KEY], local[INVENTORY_BATCH_KEY]],
      recent: [
        local[PENDING_SCAN_INBOX_KEY],
        local[SKIPPED_DOSE_HISTORY_KEY],
        session[RECENT_CHART_LOTS_KEY]
      ].some(Boolean),
      position: VaxLinkWorkflow.HUD_POSITION_KEY in local,
      previousEvent: debug.rows.some(
        (row) =>
          row.event === previous.event &&
          row.operation === previous.operation &&
          row.rows === previous.rows
      ),
      counts: local[ANALYTICS_STORAGE_KEY].days,
      debugEnabled: debug.enabled,
      scanner: local[SCANNER_PROFILE_STORAGE_KEY],
      port: local[SCANNER_PORT_INFO_STORAGE_KEY],
      workflow: local[WORKFLOW_MODE_KEY],
      hudHidden: local[VaxLinkWorkflow.HUD_HIDDEN_KEY],
      autofill: local[GRID_SCAN_AUTOFILL_KEY]
    };
  }, previousEvent);
  assert.deepEqual(result, {
    trays: [[], []],
    recent: false,
    position: false,
    previousEvent: false,
    counts: {},
    debugEnabled: true,
    scanner: undefined,
    port: undefined,
    workflow: 'inventory',
    hudHidden: true,
    autofill: false
  });
});

test('Settings forgets scanners on their own and shows any permission warning', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(() =>
    chrome.storage.local.set({
      [SCANNER_PROFILE_STORAGE_KEY]: 'sample-profile'
    })
  );
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#settingsToggleBtn').click();
  const dialog = page.getByRole('dialog', { name: 'Reset VaxLink' });
  const all = dialog.getByRole('checkbox', { name: 'Select all', exact: true });
  const status = page.locator('#clearActivityStatus');
  const forget = async () => {
    await page.locator('#clearActivityBtn').click();
    await dialog
      .getByRole('checkbox', { name: 'Forget saved scanners' })
      .check();
    assert.equal(await all.evaluate((el) => el.indeterminate), true);
    assert.equal(
      await dialog.locator('input[name="section"]:checked').count(),
      1
    );
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  };
  await forget();
  await status
    .filter({
      hasText: /^Scanner setup cleared\. Choose Set up to pair again\.$/
    })
    .waitFor();
  await page.getByRole('button', { name: 'Set up', exact: true }).waitFor();

  await worker.evaluate(() => {
    const send = sendScannerDaemonMessage;
    sendScannerDaemonMessage = async (message) => {
      const reply = await send(message);
      if (message.action === SCANNER_DAEMON_ACTIONS.FORGET_ALL)
        return {
          ...reply,
          permissionWarning: 'Could not remove all scanner permissions.'
        };
      return reply;
    };
  });
  await forget();
  await status
    .filter({
      hasText:
        /^Scanner setup cleared\. Could not remove all scanner permissions\.$/
    })
    .waitFor();
});

test('Reset clears held scans and doses awaiting review together', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(() =>
    chrome.storage.local.set({
      [MULTIPLE_INJECT_QUEUE_KEY]: [
        {
          id: 'sample',
          lot: 'DEMO',
          dose_reservations: [{ token: crypto.randomUUID(), review: true }]
        }
      ],
      [PENDING_SCAN_INBOX_KEY]: [
        { captureId: 'held', rawText: '10HELD', reviewState: 'inactive_chart' }
      ]
    })
  );
  await page.goto(new URL('popup.html', worker.url()).href);
  const bypass = page.getByRole('button', { name: 'Continue without scanner' });
  if (await bypass.isVisible()) await bypass.click();
  await page.locator('[data-dose-review-id]').click();
  const panel = page.locator('#multipleDoseReview');
  await panel.waitFor();
  await page.locator('#settingsToggleBtn').click();
  const reset = async () => {
    await page.locator('#clearActivityBtn').click();
    const dialog = page.getByRole('dialog', { name: 'Reset VaxLink' });
    await dialog.getByLabel('Recent Scans, including held scans').check();
    await dialog.getByLabel('Empty both trays, including held doses').check();
    await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  };
  const status = page.locator('#clearActivityStatus');
  const counts = () =>
    worker.evaluate(async () => [
      (await getHeldScannerScans()).length,
      (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
        MULTIPLE_INJECT_QUEUE_KEY
      ].length
    ]);
  assert.deepEqual(await counts(), [1, 1]);
  await reset();
  await status.filter({ hasText: 'Selected items reset.' }).waitFor();
  assert.deepEqual(await counts(), [0, 0]);
  assert.equal(await panel.evaluate((panel) => panel.hidden), true);
  await page
    .locator('#heldScannerScans')
    .locator('tr')
    .waitFor({ state: 'detached' });
});

test('Settings resets selected items together and preserves drafts, trays and preferences', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(async () => {
    await accessAnalyticsStore((store) => {
      ensureAnalyticsDay(store, analyticsDayKey()).workflows.single.liveScans =
        7;
    });
    await chrome.storage.local.set({
      [VaxLinkWorkflow.HUD_POSITION_KEY]: { left: 1200, top: 900 },
      vaxlink_hud_hidden_v1: true,
      [GRID_SCAN_AUTOFILL_KEY]: false,
      [INVENTORY_BATCH_KEY]: [{ id: 'inventory', lot: 'SAMPLE' }]
    });
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#continueWithoutScannerBtn').click();
  await page.locator('#immunizationTrayMenu summary').click();
  await page.getByRole('button', { name: 'Add by text' }).click();
  await page.locator('#queueBarcodeInput').fill('DRAFT');
  await page.locator('#settingsToggleBtn').click();
  const reset = page.getByRole('button', { name: 'Reset', exact: true });
  await reset.click();
  const dialog = page.getByRole('dialog', { name: 'Reset VaxLink' });
  await dialog.getByLabel('HUD position').check();
  await dialog.getByLabel('Local Activity counts').check();
  await page.keyboard.press('Escape');
  await reset.click();
  assert.equal(await dialog.locator(':checked').count(), 0);
  await dialog.getByLabel('HUD position').check();
  await dialog.getByLabel('Local Activity counts').check();
  await dialog.getByRole('button', { name: 'Reset', exact: true }).click();
  await page
    .locator('#clearActivityStatus')
    .filter({ hasText: 'Selected items reset.' })
    .waitFor();
  assert.ok(await reset.isEnabled());
  await page.locator('#closePanelBtn').click();
  assert.equal(await page.locator('#queueBarcodeInput').inputValue(), 'DRAFT');
  const retained = await worker.evaluate(async () => {
    const local = await chrome.storage.local.get(null);
    return {
      savedPosition: VaxLinkWorkflow.HUD_POSITION_KEY in local,
      counts: local[ANALYTICS_STORAGE_KEY].days,
      hidden: local.vaxlink_hud_hidden_v1,
      gridAutofill: local[GRID_SCAN_AUTOFILL_KEY],
      inventoryLot: local[INVENTORY_BATCH_KEY][0].lot
    };
  });
  assert.deepEqual(retained, {
    savedPosition: false,
    counts: {},
    hidden: true,
    gridAutofill: false,
    inventoryLot: 'SAMPLE'
  });
});
