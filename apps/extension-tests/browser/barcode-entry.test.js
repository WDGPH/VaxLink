import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import { openExtensionProfile, until } from './extension.js';

test('barcode paste preserves a copied lot and asks about a matching saved barcode when needed', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  await worker.evaluate(async (bundle) => {
    const makeRow = (id, lot) => ({
      id,
      lot,
      tradename: 'Sample vaccine',
      raw_barcode: '10' + lot
    });
    await chrome.storage.local.set({
      vaxlink_workflow_mode_v1: 'inventory',
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString(),
      [INVENTORY_BATCH_KEY]: [makeRow('copy-sample', 'LOT,SECOND')]
    });
    await chrome.storage.session.set({
      [RECENT_CHART_LOTS_KEY]: [makeRow('known-sample', 'KNOWN,10SECOND')]
    });
    bundleLoadPromise = null;
    await loadNVCBundle();
  }, makeTestNvcBundle('LOT,SECOND'));
  await page.goto(new URL('popup.html', worker.url()).href);
  const bypass = page.getByRole('button', { name: 'Continue without scanner' });
  const menu = page.locator('#inventoryTrayMenu summary');
  const toggle = page.getByRole('button', { name: 'Add by text' });
  await until(
    'Inventory or scanner setup',
    async () => (await menu.isVisible()) || (await bypass.isVisible())
  );
  if (await bypass.isVisible()) await bypass.click();
  await menu.click();
  await toggle.click();
  const input = page.locator('#inventoryBarcodeInput');
  assert.ok(await input.evaluate((field) => field === document.activeElement));
  assert.equal(await toggle.isVisible(), false);
  await page.locator('#cancelInventoryEntryBtn').click();
  assert.ok(
    await menu.evaluate((element) => element === document.activeElement)
  );
  await menu.press('Enter');
  await toggle.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Paste barcode text' });
  const paste = (text, selected = '') =>
    input.evaluate(
      (field, { text, selected }) => {
        field.focus();
        const start = selected
          ? field.value.indexOf(selected)
          : field.value.length;
        field.setSelectionRange(start, start + selected.length);
        const clipboardData = new DataTransfer();
        clipboardData.setData('text/plain', text);
        return field.dispatchEvent(
          new ClipboardEvent('paste', {
            clipboardData,
            bubbles: true,
            cancelable: true
          })
        );
      },
      { text, selected }
    );
  assert.equal(await paste(''), true);
  assert.equal(await paste('10FIRST,10LAST'), true);
  assert.equal(await paste('"10QUOTED,LOT"'), true);
  assert.equal(await input.inputValue(), '');

  const known = '10KNOWN,10SECOND';
  await page.locator('#recentLotRows tr').waitFor({ state: 'attached' });
  const quoted = '"10PREFIX,10MIDDLE,10SUFFIX"';
  for (const draft of [
    quoted,
    '{"lot":"10PREFIX,10MIDDLE,10SUFFIX","name":"Sample"}'
  ]) {
    await input.fill(draft);
    assert.equal(await paste(known, '10MIDDLE'), false);
    await page
      .getByText(/Start a new entry with a comma or new line/)
      .waitFor();
    assert.equal(await dialog.isVisible(), false);
    assert.equal(await input.inputValue(), draft);
  }

  const batch = `10FIRST, ${quoted},10LAST`;
  await input.fill(batch);
  assert.equal(await paste(known, quoted), false);
  await dialog.getByRole('button', { name: 'Paste as list' }).click();
  await until(
    'replaced a whole quoted entry between list separators',
    async () => (await input.inputValue()) === `10FIRST, ${known},10LAST`
  );

  await input.fill(batch);
  assert.equal(await paste(known, batch), false);
  await dialog.getByRole('button', { name: 'Paste as one barcode' }).click();
  await until(
    'replaced the whole batch with one quoted entry',
    async () => (await input.inputValue()) === `"${known}"`
  );

  await input.fill('10FIRST\n');
  assert.equal(await paste(known), false);
  await dialog.waitFor();
  await page.keyboard.press('Escape');
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await input.inputValue(), '10FIRST\n');

  assert.equal(await paste(known), false);
  await dialog.getByRole('button', { name: 'Paste as list' }).click();
  await until(
    'pasted the list at the chosen point',
    async () => (await input.inputValue()) === '10FIRST\n' + known
  );
  await input.clear();
  assert.equal(await paste(known), false);
  await dialog.getByRole('button', { name: 'Paste as one barcode' }).click();
  await until(
    'pasted one quoted barcode',
    async () => (await input.inputValue()) === `"${known}"`
  );

  await input.clear();
  await page.evaluate(() => {
    const write = navigator.clipboard.writeText.bind(navigator.clipboard);
    Object.defineProperty(navigator.clipboard, 'writeText', {
      value(text) {
        window.lastClipboardWrite = text;
        return write(text);
      }
    });
  });
  const copyRow = page.locator('[data-tray-row-id="copy-sample"]');
  await copyRow
    .getByRole('button', { name: /Actions for Sample vaccine/ })
    .click();
  await copyRow.getByRole('button', { name: 'Show barcode' }).click();
  const original = copyRow.getByRole('textbox', { name: 'Original barcode' });
  assert.equal(await original.inputValue(), '10LOT,SECOND');
  await copyRow
    .getByRole('button', { name: 'Copy barcode', exact: true })
    .click();
  await page.getByText('Barcode copied.', { exact: true }).waitFor();
  const raw = await page.evaluate(() => window.lastClipboardWrite);
  assert.equal(raw, '10LOT,SECOND');
  const lots = () =>
    worker.evaluate(async () => {
      const stored = await chrome.storage.local.get(INVENTORY_BATCH_KEY);
      return stored[INVENTORY_BATCH_KEY].map((row) => row.lot);
    });
  assert.deepEqual(await lots(), ['LOT,SECOND']);
  await input.fill('10PREFIX');
  assert.equal(await paste(raw), false);
  await page.getByText(/Start a new entry with a comma or new line/).waitFor();
  assert.equal(await input.inputValue(), '10PREFIX');
  assert.ok(await input.evaluate((field) => field === document.activeElement));
  await input.clear();
  assert.equal(await paste(raw), false);
  assert.equal(await input.inputValue(), '"10LOT,SECOND"');
  assert.equal(await dialog.isVisible(), false);
  await page.locator('#addBatchBtn').click();
  await until(
    'the full pasted Lot was saved',
    async () => (await lots()).length > 1
  );
  assert.deepEqual(await lots(), ['LOT,SECOND', 'LOT,SECOND']);

  await menu.click();
  await toggle.click();
  await input.fill('10FIRST,10LAST');
  await page.locator('#addBatchBtn').click();
  await until(
    'the typed list saved in order',
    async () => (await lots()).length > 2
  );
  assert.deepEqual(await lots(), ['LOT,SECOND', 'LOT,SECOND', 'FIRST', 'LAST']);
  await copyRow.getByRole('button', { name: /Actions for/ }).click();
  assert.equal(await original.count(), 0);
  await copyRow.getByRole('button', { name: 'Discard' }).click();
  await copyRow.waitFor({ state: 'detached' });
  assert.deepEqual(await lots(), ['LOT,SECOND', 'FIRST', 'LAST']);
});

test('each inventory issue opens only its own product draft', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  page.setDefaultTimeout(5000);
  await worker.evaluate(() => {
    const gtin = '09506000134352';
    return chrome.storage.local.set({
      vaxlink_workflow_mode_v1: 'inventory',
      [INVENTORY_BATCH_KEY]: ['DEMO1', 'DEMO2'].map((lot) => ({
        id: lot,
        lot,
        gtin,
        nvc_product_status: 'unidentified',
        nvc_lot_status: 'missing',
        raw_barcode: '01' + gtin + '1729123110' + lot + '\x1d21PRIVATE'
      }))
    });
  });
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#continueWithoutScannerBtn').click();
  assert.equal(await page.locator('#inventoryTrayMenu a').count(), 0);
  for (const lot of ['DEMO2', 'DEMO1']) {
    const row = page.locator(`[data-tray-row-id="${lot}"]`);
    await row.getByRole('button', { name: /^Actions for/ }).click();
    const report = row.getByRole('link', { name: 'Report product' });
    const draft = new URL(await report.getAttribute('href'));
    const body = draft.searchParams.get('body');
    assert.deepEqual(body.match(/DEMO\d|PRIVATE/g), [lot]);
    await page.keyboard.press('Escape');
  }
});
