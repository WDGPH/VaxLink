import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';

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
  const lastRecent = recentRows.nth(11).getByRole('button');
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
      await menu.click();
      assert.ok(await fitsViewport(ui(addId)));
      await menu.click();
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
