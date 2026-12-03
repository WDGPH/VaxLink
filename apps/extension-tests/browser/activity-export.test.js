import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  openExtensionProfile,
  simulateUnlockedWorkstation,
  until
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

test('Settings resets local activity, scanner setup and preferences only after confirmation', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  const previousRecording = await worker.evaluate(async (catalogue) => {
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
      [VaxLinkWorkflow.AUDIO_FEEDBACK_KEY]: false,
      [GRID_SCAN_AUTOFILL_KEY]: false,
      vaxlink_administered_datetime_autofill_v1: false,
      [VaxLinkRecentActivity.preferenceKey]: true,
      nvc_bundle_override: catalogue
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
    const key = VaxLinkRecentActivity.sessionKey;
    const area =
      chrome.runtime.getManifest().name === 'VaxLink Alpha'
        ? chrome.storage.local
        : chrome.storage.session;
    return (await area.get(key))[key];
  }, makeTestNvcBundle('RESET-FIXTURE'));
  assert.ok(previousRecording?.token && previousRecording.rows.length);
  const chart = await context.newPage();
  const chartUrl =
    'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/reset-fixture';
  await chart.route(chartUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main>Sample chart</main>'
    })
  );
  await chart.goto(chartUrl);
  const cdp = await context.newCDPSession(chart);
  async function isHudMinimized() {
    const { root } = await cdp.send('DOM.getDocument', {
      depth: -1,
      pierce: true
    });
    function find(node) {
      if (
        node.attributes?.some(
          (attribute) =>
            attribute.startsWith('vl-hud-mini ') || attribute === 'vl-hud-mini'
        )
      )
        return node.attributes.includes('vl-hud-mini visible');
      for (const child of [
        ...(node.children || []),
        ...(node.shadowRoots || [])
      ]) {
        const minimized = find(child);
        if (minimized !== undefined) return minimized;
      }
    }
    return find(root);
  }
  await until('minimized HUD in the open chart', isHudMinimized);

  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#settingsToggleBtn').click();
  await page.locator('#autofillSettingsSection > summary').click();
  const drainTray = page.locator('#drainImmunizationTrayToggle');
  assert.equal(await drainTray.isChecked(), true);
  await drainTray.uncheck();
  await page.locator('#workstationSettings > summary').click();
  const otherPopup = await context.newPage();
  await otherPopup.goto(new URL('popup.html', worker.url()).href);
  await otherPopup.waitForFunction(
    () =>
      document
        .getElementById('inventoryModeBtn')
        ?.getAttribute('aria-selected') === 'true' &&
      !document.getElementById('gridScanAutofillToggle').checked &&
      !document.getElementById('drainImmunizationTrayToggle').checked
  );
  const clear = page.getByRole('button', {
    name: 'Reset',
    exact: true
  });
  const dialog = page.getByRole('dialog', {
    name: 'Reset VaxLink'
  });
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
  assert.equal(await isHudMinimized(), true);
  await clear.click();
  const confirm = dialog.getByRole('button', { name: 'Reset', exact: true });
  assert.equal(await confirm.isEnabled(), false);
  const hud = dialog.getByLabel('HUD position');
  const all = dialog.getByLabel('All data and settings');
  await all.check();
  await hud.check();
  assert.equal(await all.isChecked(), false);
  await all.check();
  assert.equal(await hud.isChecked(), false);
  await confirm.click();
  await page
    .locator('#clearActivityStatus')
    .filter({ hasText: 'Data and settings reset.' })
    .waitFor();
  await until(
    'default HUD restored in the existing chart',
    async () => (await isHudMinimized()) === false
  );
  assert.equal(
    await page.locator('#immunizationModeBtn').getAttribute('aria-selected'),
    'true'
  );
  await otherPopup.waitForFunction(
    () =>
      document
        .getElementById('immunizationModeBtn')
        ?.getAttribute('aria-selected') === 'true' &&
      document.getElementById('gridScanAutofillToggle').checked
  );
  const result = await worker.evaluate(async (previous) => {
    const local = await chrome.storage.local.get(null);
    const session = await chrome.storage.session.get(null);
    // Alpha enables Debug by default. An open chart can start a fresh recording
    // once reset removes the preference and clears the previous recording.
    const alpha = chrome.runtime.getManifest().name === 'VaxLink Alpha';
    const recording = (alpha ? local : session)[
      VaxLinkRecentActivity.sessionKey
    ];
    const oldRows = new Set(previous.rows.map((row) => JSON.stringify(row)));
    return {
      retained: [
        MULTIPLE_INJECT_QUEUE_KEY,
        INVENTORY_BATCH_KEY,
        PENDING_SCAN_INBOX_KEY,
        SKIPPED_DOSE_HISTORY_KEY
      ].filter((key) => key in local),
      recent: RECENT_CHART_LOTS_KEY in session,
      debugCleared:
        !recording ||
        (alpha &&
          recording.token !== previous.token &&
          recording.rows.every((row) => !oldRows.has(JSON.stringify(row)))),
      configured:
        !!local[SCANNER_PROFILE_STORAGE_KEY] ||
        !!local[SCANNER_PORT_INFO_STORAGE_KEY] ||
        local[SCANNER_DAEMON_ENABLED_KEY] === true,
      remainingPreferences: [
        WORKFLOW_MODE_KEY,
        VaxLinkWorkflow.HUD_POSITION_KEY,
        VaxLinkWorkflow.HUD_HIDDEN_KEY,
        VaxLinkWorkflow.AUDIO_FEEDBACK_KEY,
        VaxLinkWorkflow.SETTINGS_PANEL_OPEN_KEY,
        ...VaxLinkWorkflow.AUTOFILL_STORAGE_KEYS,
        VaxLinkRecentActivity.preferenceKey
      ].filter((key) => key in local),
      catalogueVersion: local.nvc_bundle_override?.entry[1].resource.version,
      days: local[ANALYTICS_STORAGE_KEY].days
    };
  }, previousRecording);
  assert.deepEqual(result, {
    retained: [],
    recent: false,
    debugCleared: true,
    configured: false,
    remainingPreferences: [],
    catalogueVersion:
      makeTestNvcBundle('RESET-FIXTURE').entry[1].resource.version,
    days: {}
  });
  await page.locator('#autofillSettingsSection > summary').click();
  assert.equal(await drainTray.isChecked(), true);
  assert.equal(await page.locator('#gridScanAutofillToggle').isChecked(), true);
  assert.equal(
    await page.locator('#adminDateAutofillToggle').isChecked(),
    true
  );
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
  await page.locator('#queueEntryToggleBtn').click();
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
