import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';

test('one held scan can show its actions without scrolling the list', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  await worker.evaluate(() =>
    enqueuePendingScan({
      captureId: 'sample',
      rawText: '1720013110C27YR',
      reviewState: 'expired'
    })
  );
  await page.setViewportSize({ width: 440, height: 360 });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#continueWithoutScannerBtn').click();
  await page.locator('#recentScansSummary').click();
  const trigger = page.getByRole('button', { name: /^Actions for Lot C27YR/ });
  await trigger.waitFor();
  const row = page
    .getByRole('table', { name: 'Recent scans' })
    .getByRole('row')
    .filter({ has: trigger });
  assert.deepEqual(
    await row
      .getByRole('cell')
      .allTextContents()
      .then((cells) => cells.slice(0, 3)),
    ['!Unknown', 'C27YR', '2020-01-31']
  );
  assert.match(await row.getAttribute('title'), /^Expired vaccine/);
  await trigger.press('Enter');
  await row.getByText('Expired vaccine', { exact: true }).waitFor();
  const discard = page.getByRole('button', { name: 'Discard', exact: true });
  await discard.waitFor();
  assert.ok(
    await discard.evaluate((button) => {
      const { x, y, width, height } = button.getBoundingClientRect();
      return (
        document.elementFromPoint(x + width / 2, y + height / 2) === button
      );
    })
  );
  assert.ok(
    await page
      .locator('#recentScanLists')
      .evaluate((list) => list.scrollHeight === list.clientHeight)
  );
  assert.equal(await row.getByText('Export CSV').count(), 0);
  await row.getByRole('button', { name: 'Show barcode' }).click();
  const barcode = row.getByRole('textbox', { name: 'Original barcode' });
  assert.equal(await barcode.inputValue(), '1720013110C27YR');
  await row.getByRole('button', { name: 'Hide barcode' }).click();
  assert.equal(await barcode.count(), 0);
  await discard.focus();
  await page.keyboard.press('Escape');
  await discard.waitFor({ state: 'hidden' });
  assert.ok(
    await trigger.evaluate((button) => document.activeElement === button)
  );
  await worker.evaluate(() =>
    chrome.storage.session.set({
      [RECENT_CHART_LOTS_KEY]: [
        {
          tradename: 'BEYFORTUS 50 mg/0.5 mL',
          lot: '6CA23C1',
          barcode_expiry: '2029-07-31'
        },
        { tradename: 'RABAVERT', lot: 'FDP00437', barcode_expiry: '2027-04-30' }
      ]
    })
  );
  await page.getByText('FDP00437', { exact: true }).waitFor();
  const heights = await page
    .locator('#recentChartLots tbody tr')
    .evaluateAll((rows) =>
      rows.map((row) => row.getBoundingClientRect().height)
    );
  assert.ok(
    Math.max(...heights) - Math.min(...heights) <= 0.5,
    String(heights)
  );
  await worker.evaluate(async (bundle) => {
    await chrome.storage.local.set({ nvc_bundle_override: bundle });
    bundleLoadPromise = null;
    await loadNVCBundle();
    await enqueuePendingScan({
      captureId: 'catalogue',
      rawText: '10FROMNVC',
      reviewState: 'expired',
      expiryAtCapture: '2001-01-31'
    });
    await enqueuePendingScan({
      rawText: '10INCOMPLETE',
      reviewState: 'expired'
    });
  }, makeTestNvcBundle('FROMNVC'));
  const held = page.locator('#heldScannerScans');
  await held
    .getByRole('button', { name: /^Actions for Test vaccine · Lot FROMNVC/ })
    .waitFor();
  await held
    .getByRole('row')
    .filter({ hasText: 'FROMNVC' })
    .getByRole('cell', { name: '2001-01-31' })
    .waitFor();
  const incomplete = held.getByRole('row').filter({ hasText: 'INCOMPLETE' });
  assert.match(
    await incomplete.getAttribute('title'),
    /Flagged as expired when scanned. Expiry date unavailable/
  );
  assert.ok(
    await incomplete.getByRole('button', { name: /^Add / }).isDisabled()
  );
  await page.locator('#selectHeldScans').check();
  assert.equal(await incomplete.getByRole('checkbox').isChecked(), false);
  assert.equal(await held.getByRole('checkbox', { checked: true }).count(), 2);
});

test('opening populated Recent Scans keeps tray and history scrolling separate', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  await worker.evaluate(async () => {
    const rows = (prefix) =>
      Array.from({ length: 12 }, (_, index) => ({
        id: `${prefix}-${index}`,
        lot: `${prefix}-${index}`,
        tradename: `Sample vaccine ${index}`,
        barcode_expiry: '2030-01-01'
      }));
    await chrome.storage.local.set({
      [MULTIPLE_INJECT_QUEUE_KEY]: rows('IMM'),
      [INVENTORY_BATCH_KEY]: rows('INV')
    });
    await chrome.storage.session.set({
      [RECENT_CHART_LOTS_KEY]: rows('RECENT')
    });
  });

  const ui = (id) => page.locator('#' + id);
  const history = ui('recentScanLists');
  const scrollTop = (list) => list.evaluate((element) => element.scrollTop);
  const fitsViewport = (element) =>
    element.evaluate((element) => {
      const { top, bottom } = element.getBoundingClientRect();
      return top >= 0 && bottom > top && bottom <= innerHeight;
    });
  await page.setViewportSize({ width: 440, height: 460 });
  await page.goto(new URL('popup.html', worker.url()).href);
  await ui('continueWithoutScannerBtn').click();
  await ui('recentScansSummary').click();
  const recentRows = ui('recentChartLots').locator('tbody tr');
  const lastRecent = recentRows.nth(11).getByRole('button', { name: /^Add / });
  await lastRecent.waitFor();
  assert.equal(await recentRows.count(), 12);

  for (const height of [340, 460, 600]) {
    await page.setViewportSize({ width: 440, height });
    for (const [tabId, trayId, menuId, addId] of [
      [
        'immunizationModeBtn',
        'multipleQueueList',
        'immunizationTrayMenu',
        'queueEntryToggleBtn'
      ],
      [
        'inventoryModeBtn',
        'inventoryList',
        'inventoryTrayMenu',
        'inventoryEntryToggleBtn'
      ]
    ]) {
      await ui(tabId).click();
      const tray = ui(trayId);
      const lastTray = tray.locator('[data-remove-id]').nth(11);
      await lastTray.waitFor();
      assert.deepEqual(
        await page.evaluate(() => [
          document.documentElement.scrollWidth,
          document.documentElement.scrollHeight
        ]),
        [440, height]
      );
      for (const [list, otherList, last] of [
        [tray, history, lastTray],
        [history, tray, lastRecent]
      ]) {
        await list.evaluate((element) => (element.scrollTop = 0));
        const otherPosition = await scrollTop(otherList);
        const listId = await list.getAttribute('id');
        await list.hover();
        await page.mouse.wheel(0, 3000);
        await page.waitForFunction((id) => {
          const list = document.getElementById(id);
          return (
            list.scrollTop > 0 &&
            list.scrollTop + list.clientHeight >= list.scrollHeight - 1
          );
        }, listId);
        await last.focus();
        assert.ok(
          await last.evaluate((button, id) => {
            const bounds = document.getElementById(id).getBoundingClientRect();
            const { top, bottom } = button.getBoundingClientRect();
            return (
              button === document.activeElement &&
              top >= bounds.top &&
              bottom <= bounds.bottom
            );
          }, listId)
        );
        assert.equal(await scrollTop(otherList), otherPosition);
        assert.equal(await page.evaluate(() => scrollY), 0);
      }
      for (const id of ['workflowHeader', tabId, 'recentScansSummary'])
        assert.ok(await fitsViewport(ui(id)), id + ' should remain in view');
      const menu = ui(menuId).locator('summary');
      assert.ok(await fitsViewport(menu));
      assert.equal(await ui(addId).isVisible(), false);
      await menu.click();
      assert.ok(await fitsViewport(ui(addId)));
      await page.keyboard.press('Escape');
    }
  }

  await page.setViewportSize({ width: 440, height: 460 });
  const historyHeight = () =>
    history.evaluate((element) => element.clientHeight);
  const before = await historyHeight();
  await worker.evaluate(async () => {
    const stored = await chrome.storage.local.get(INVENTORY_BATCH_KEY);
    await chrome.storage.local.set({
      [INVENTORY_BATCH_KEY]: stored[INVENTORY_BATCH_KEY].slice(0, 1)
    });
  });
  await ui('inventoryList')
    .locator('[data-remove-id]')
    .nth(1)
    .waitFor({ state: 'detached' });
  const withOne = await historyHeight();
  assert.ok(withOne > before);
  await worker.evaluate(() =>
    chrome.storage.local.set({ [INVENTORY_BATCH_KEY]: [] })
  );
  await ui('inventoryList').waitFor({ state: 'hidden' });
  assert.ok((await historyHeight()) > withOne);

  await page.setViewportSize({ width: 320, height: 400 });
  await ui('inventoryModeBtn').focus();
  await lastRecent.focus();
  assert.ok(await fitsViewport(lastRecent));
  assert.equal(
    await history.evaluate((list) => getComputedStyle(list).overflowY),
    'visible'
  );
  assert.equal(
    await page.evaluate(() => document.documentElement.scrollWidth),
    320
  );
});
