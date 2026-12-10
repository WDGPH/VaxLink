import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';

test(
  'reopening the popup after Settings or Local Activity shows the saved tray',
  { timeout: 30000 },
  async (t) => {
    const { context, worker, page } = await openExtensionProfile(t);
    await worker.evaluate(() =>
      chrome.storage.local.set({
        vaxlink_settings_panel_open_v1: true,
        [MULTIPLE_INJECT_QUEUE_KEY]: [{ id: 'dose', lot: 'SAMPLE-DOSE' }],
        [INVENTORY_BATCH_KEY]: [{ id: 'inventory', lot: 'SAMPLE-STOCK' }]
      })
    );
    const url = new URL('popup.html', worker.url());
    const openPopup = async (popup) => {
      await popup.goto(url.href);
      await popup.locator('#continueWithoutScannerBtn').click();
      await popup.locator('#mainWorkflowPanel').waitFor();
      for (const panel of ['settingsPanel', 'analyticsPanel']) {
        assert.equal(await popup.locator('#' + panel).isVisible(), false);
      }
    };

    let popup = page;
    await openPopup(popup);
    for (const [mode, toggle, panel, lot] of [
      ['inventory', 'settingsToggleBtn', 'settingsPanel', 'SAMPLE-STOCK'],
      ['immunization', 'analyticsToggleBtn', 'analyticsPanel', 'SAMPLE-DOSE']
    ]) {
      const selectedMode = '#' + mode + 'ModeBtn[aria-selected="true"]';
      await popup.locator('#' + mode + 'ModeBtn').click();
      await popup.waitForFunction(
        async (mode) =>
          (await chrome.storage.local.get('vaxlink_workflow_mode_v1'))
            .vaxlink_workflow_mode_v1 === mode,
        mode
      );
      await popup.locator('#' + toggle).click();
      await popup.locator('#' + panel).waitFor();
      await popup.close();

      popup = await context.newPage();
      await openPopup(popup);
      await popup.locator(selectedMode).waitFor();
      await popup.getByText('Lot ' + lot, { exact: true }).waitFor();
    }

    const support = await context.newPage();
    await support.goto(new URL('#carry-support', url).href);
    assert.equal(
      await support.locator('#panelTitle').innerText(),
      'Report an autofill issue'
    );
    assert.equal(
      await support.locator('#mainWorkflowPanel').isVisible(),
      false
    );
  }
);

test(
  'staff can choose a tray while scanner status is loading',
  { timeout: 30000 },
  async (t) => {
    const { worker, page: popup } = await openExtensionProfile(t);

    const errors = [];
    popup.on('pageerror', (error) => errors.push(error.message));
    await popup.addInitScript(() => {
      const send = chrome.runtime.sendMessage.bind(chrome.runtime);
      chrome.runtime.sendMessage = (message, ...args) => {
        if (message.action !== 'scannerDaemon.getStatus')
          return send(message, ...args);
        return send(message, (answer) => {
          // The worker has replied. Hold delivery to the popup until staff choose a tray.
          window.deliverScannerStatus = () => args[0](answer);
        });
      };
    });
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.waitForFunction(
      () => typeof window.deliverScannerStatus === 'function'
    );
    await popup.locator('#inventoryModeBtn').click();
    const selectedInventoryTab = popup.locator(
      '#inventoryModeBtn[aria-selected="true"]'
    );
    await selectedInventoryTab.waitFor({ state: 'visible', timeout: 4000 });
    await popup.evaluate(() => window.deliverScannerStatus());
    await popup.locator('#settingsToggleBtn').click();
    await popup.locator('#settingsPanel').waitFor({ state: 'visible' });
    await popup.locator('#closePanelBtn').click();
    await selectedInventoryTab.waitFor({ state: 'visible' });
    await popup.locator('#analyticsToggleBtn').click();
    await popup.locator('#analyticsPanel').waitFor({ state: 'visible' });
    assert.deepEqual(errors, []);
  }
);

test('a scanner warning keeps Reconnect and Change scanner on the same line', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await page.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    chrome.runtime.sendMessage = (message, ...args) => {
      if (message.action !== 'scannerDaemon.getStatus')
        return send(message, ...args);
      args[0]({
        success: true,
        source: 'live',
        status: {
          state: 'waiting_for_device',
          profileId: 'zebra-ds8178-ssi-live'
        }
      });
    };
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page
    .locator('#connectionStatus')
    .filter({ hasText: 'Scanner not detected' })
    .waitFor();
  for (const width of [320, 440]) {
    await page.setViewportSize({ width, height: 500 });
    const reconnect = await page.locator('#connectGrantedBtn').boundingBox();
    const change = await page.locator('#requestPortBtn').boundingBox();
    assert.equal(change.y, reconnect.y);
    assert.ok(
      change.x >= reconnect.x + reconnect.width &&
        change.x + change.width <= width
    );
  }
});

test('the workstation popup keeps navigation visible while populated trays scroll', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await worker.evaluate(() => {
    const rows = (prefix) =>
      Array.from({ length: 12 }, (_, index) => ({
        id: `${prefix}-${index}`,
        lot: `SAMPLE-${index}`,
        tradename: index ? `Sample vaccine product ${index}` : '',
        barcode_expiry: '2030-01-01'
      }));
    return chrome.storage.local.set({
      [MULTIPLE_INJECT_QUEUE_KEY]: rows('immunization'),
      [INVENTORY_BATCH_KEY]: rows('inventory')
    });
  });
  const ui = (id) => page.locator('#' + id);
  const pageSize = () =>
    page.evaluate(() => [
      document.documentElement.scrollWidth,
      document.documentElement.scrollHeight
    ]);
  await page.setViewportSize({ width: 440, height: 460 });
  await page.goto(new URL('popup.html', worker.url()).href);
  await ui('continueWithoutScannerBtn').click();
  for (const [mode, list] of [
    ['immunizationModeBtn', 'multipleQueueList'],
    ['inventoryModeBtn', 'inventoryList']
  ]) {
    await ui(mode).click();
    const first = ui(list).locator('.inventory-item-details').first();
    assert.equal(
      await first.locator('.inventory-item-title').innerText(),
      'Lot SAMPLE-0'
    );
    assert.match(
      await first.locator('.inventory-item-meta').innerText(),
      /^Expir(?:es|ed) 2030-01-01$/
    );
    const last = ui(list).locator('[data-remove-id]').nth(11);
    await last.focus();
    assert.ok(
      await last.evaluate((button) => {
        const tray = button.closest('.inventory-list');
        const bottom = button.getBoundingClientRect().bottom;
        return (
          tray.scrollTop > 0 &&
          button === document.activeElement &&
          bottom <= tray.getBoundingClientRect().bottom &&
          bottom <= innerHeight
        );
      }),
      list + ' should keep the last focused row in view'
    );
    for (const id of ['workflowHeader', mode, 'recentScansSummary']) {
      assert.ok(
        await ui(id).evaluate((element) => {
          const { top, bottom } = element.getBoundingClientRect();
          return top >= 0 && bottom <= innerHeight && bottom > top;
        }),
        id + ' should stay in view'
      );
    }
    assert.deepEqual(await pageSize(), [440, 460]);
  }
  for (const [toggle, ready] of [
    ['settingsToggleBtn', 'clearActivityBtn'],
    ['analyticsToggleBtn', 'activityOverview']
  ]) {
    await ui(toggle).click();
    await ui(ready).waitFor();
    assert.deepEqual(await pageSize(), [440, 460]);
    await ui('closePanelBtn').click();
  }
  await page.setViewportSize({ width: 320, height: 400 });
  assert.equal((await pageSize())[0], 320);
});

test('scanner setup, Local Activity and Debug work in the same popup', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await worker.evaluate(async () => {
    await recentActivity.manage('setRecentActivity', false);
    await recentActivity.manage('setRecentActivity', true);
    // Catalogue startup can record activity while this profile is being seeded.
    await accessAnalyticsStore((store) => {
      store.deviceId = 'SAMPLE-DEVICE-ID';
      store.deviceLabel = 'Sample workstation';
      const day = ensureAnalyticsDay(store, analyticsDayKey());
      day.workflows.single.liveScans = 2;
      day.workflows.single.popupParses = 1;
      day.workflows.multiple.liveScans = 3;
      day.workflows.inventory.liveScans = 4;
      day.autofill.success = 5;
    });
  });
  const ui = (id) => page.locator('#' + id);
  await page.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.popupRequests = [];
    chrome.runtime.sendMessage = (message, ...args) => {
      window.popupRequests.push(message.action);
      if (message.action === 'getNVCUpdateStatus') return args[0](undefined);
      if (message.action === 'scannerDaemon.getStatus')
        return args[0]({
          success: true,
          status: { state: 'never_configured' }
        });
      return send(message, ...args);
    };
    const query = chrome.tabs.query.bind(chrome.tabs);
    chrome.tabs.query = (...args) => {
      window.popupRequests.push('tabs.query');
      return query(...args);
    };
    // Inspect the draft without launching the workstation's mail application.
    document.addEventListener('click', (event) => {
      if (event.target.id === 'openSupportEmailLink') {
        event.preventDefault();
        window.supportDraft = event.target.href;
      }
    });
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  for (const mode of ['immunization', 'inventory']) {
    await ui(mode + 'ModeBtn').click();
    await ui('openScannerSettingsBtn').click();
    await page.waitForFunction(
      () => document.activeElement.id === 'scannerSettingsTitle'
    );
    assert.equal(
      await ui('closePanelBtn').getAttribute('aria-label'),
      'Close Settings'
    );
    assert.equal(await ui('mainWorkflowPanel').isVisible(), false);
    await ui('nvcStatus')
      .filter({ hasText: 'NVC status could not be checked' })
      .waitFor();
    await ui('closePanelBtn').click();
    await ui('analyticsToggleBtn').click();
    await ui('analyticsPanel').waitFor({ state: 'visible' });
    assert.equal(
      await ui('closePanelBtn').getAttribute('aria-label'),
      'Close Local Activity'
    );
    assert.equal(
      await ui('analyticsToggleBtn').getAttribute('aria-expanded'),
      'true'
    );
    const summary = ui('analyticsSummary');
    for (const [name, count] of [
      ['Scans', '10'],
      ['Autofills verified', '5']
    ]) {
      const row = summary
        .getByRole('row')
        .filter({ has: page.getByRole('rowheader', { name, exact: true }) });
      await row.waitFor();
      assert.deepEqual(await row.getByRole('cell').allTextContents(), [
        count,
        count
      ]);
    }
    assert.equal(await summary.locator('th[scope="row"]').count(), 18);
    assert.equal(await summary.locator('details').count(), 0);
    assert.ok(
      await summary.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)
    );
    assert.doesNotMatch(
      await summary.textContent(),
      /SAMPLE-DEVICE-ID|Sample workstation/
    );
    await ui('closePanelBtn').click();
  }
  await ui('settingsToggleBtn').click();
  await ui('recentActivityToggle').waitFor();
  await ui('troubleshootingActions').waitFor();
  assert.equal(await ui('recentActivityToggle').isChecked(), true);
  assert.ok(await ui('exportRecentActivityBtn').isEnabled());
  assert.ok(await ui('emailRecentActivityBtn').isEnabled());
  await worker.evaluate(() =>
    recentActivity.recordWorker({
      event: 'scan',
      operation: 1,
      ms: 0,
      mode: 'single',
      stage: 'none',
      decision: 'accepted'
    })
  );
  const downloaded = page.waitForEvent('download');
  await ui('emailRecentActivityBtn').click();
  const file = await downloaded;
  assert.equal(file.suggestedFilename(), 'vaxlink-debug-details.json');
  const log = JSON.parse(await readFile(await file.path(), 'utf8'));
  // Catalogue startup can add its own rows before this scan.
  assert.equal(
    log.rows.find((row) => row.event === 'scan')?.decision,
    'accepted'
  );
  const draft = new URL(await page.evaluate(() => window.supportDraft));
  assert.equal(draft.protocol, 'mailto:');
  assert.equal(draft.pathname, 'innovation@wdgpublichealth.ca');
  assert.match(
    draft.searchParams.get('body'),
    /Attach vaxlink-debug-details\.json/
  );
  assert.doesNotMatch(draft.searchParams.get('body'), /"operation"|"rows"/);
  assert.equal(await ui('openSupportEmailLink').isVisible(), true);
  await ui('recentActivityToggle').uncheck();
  await ui('troubleshootingActions').waitFor({ state: 'hidden' });
  await page.waitForFunction(
    async () =>
      (await chrome.storage.local.get('vaxlink_recent_activity_enabled'))
        .vaxlink_recent_activity_enabled === false
  );
  await ui('closePanelBtn').click();
  await page.evaluate(() => {
    const save = chrome.storage.local.set.bind(chrome.storage.local);
    window.popupPreferenceWrites = [];
    chrome.storage.local.set = (values, ...args) => {
      window.popupPreferenceWrites.push(Object.keys(values));
      return save(values, ...args);
    };
  });
  await ui('continueWithoutScannerBtn').click();
  assert.deepEqual(await page.evaluate(() => window.popupPreferenceWrites), []);
  for (const mode of ['immunization', 'inventory']) {
    await ui(mode + 'ModeBtn').click();
    assert.equal(await ui('scannerSetupPrompt').isVisible(), false);
  }
  const notify = (message) =>
    worker.evaluate((message) => chrome.runtime.sendMessage(message), message);
  await notify({
    action: 'scannerDaemon.statusChanged',
    status: { state: 'connected' }
  });
  assert.equal(await ui('scannerConnectionNote').isVisible(), false);
  await notify({
    action: 'scannerDaemon.scanEcho',
    response: { success: false }
  });
  await notify({
    action: 'scannerDaemon.statusChanged',
    status: { state: 'waiting_for_device' }
  });
  await ui('scannerConnectionNote')
    .getByText(/offline/i)
    .waitFor();
  assert.equal(await ui('scannerSetupPrompt').isVisible(), false);
  assert.equal(await ui('scannerCaptureWarning').count(), 0);
  assert.equal(await page.getByText('Scan unconfirmed').count(), 0);
  assert.equal(context.pages().length, 1);
  assert.deepEqual(
    await page.evaluate(() =>
      window.popupRequests.filter((action) =>
        [
          'getWorkstationHealth',
          'tabs.query',
          'scannerDaemon.connectGranted'
        ].includes(action)
      )
    ),
    []
  );
});
