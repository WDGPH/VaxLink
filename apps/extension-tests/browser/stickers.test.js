import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';
import { addTestGtin, makeTestNvcBundle } from '../helpers/clinic-sim.js';

test('Inventory saves a product-only sticker and opens the editor for matching print and PDF', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  const bundle = makeTestNvcBundle('A21-TEST');
  const gtin = '09504000059118';
  addTestGtin(
    bundle,
    bundle.entry[0].resource.compose.include[0].concept[0],
    gtin,
    '09876543'
  );
  bundle.entry.at(-1).resource.concept[0].property.push({
    code: 'shortDescriptionEnglish',
    valueString: 'Test individual package'
  });
  bundle.entry[1].resource.concept[0].property.push({
    code: 'expiryDate',
    valueDateTime: '2028-02-29'
  });
  await worker.evaluate(async (bundle) => {
    await loadNVCBundle();
    nvcIndexes = prepareNVCCatalogue(bundle);
    nvcBundle = bundle;
    await chrome.storage.local.set({ vaxlink_workflow_mode_v1: 'inventory' });
  }, bundle);
  await page.goto(new URL('popup.html', worker.url()).href);
  const menu = page.locator('#inventoryTrayMenu summary');
  const bypass = page.locator('#continueWithoutScannerBtn');
  await until(
    'Inventory or scanner setup',
    async () => (await menu.isVisible()) || (await bypass.isVisible())
  );
  if (await bypass.isVisible()) await bypass.click();
  const link = page.locator('#inventoryModeSection').getByRole('link', {
    name: 'Create barcode stickers'
  });
  const opened = context.waitForEvent('page');
  await link.click();
  const editor = await opened;
  const ui = (id) => editor.locator('#' + id);
  await ui('query').press('Enter');
  const closeSearchNotice = editor.getByRole('button', {
    name: 'Dismiss search notice'
  });
  await closeSearchNotice.press('Enter');
  assert.equal(await ui('matches').textContent(), '');
  assert.equal(await editor.evaluate(() => document.activeElement.id), 'query');
  await ui('query').fill('a21-test');
  await ui('query').press('Enter');
  await ui('results').getByRole('button').click();
  assert.equal(await ui('expiry').inputValue(), '2028-02-29');
  assert.equal(await ui('gtin').inputValue(), gtin);
  assert.match(await ui('package').textContent(), /Test individual package/);
  await ui('first').fill('30');
  await ui('quantity').fill('2');
  await editor.evaluate(() => {
    window.print = () => dispatchEvent(new Event('beforeprint'));
  });
  await ui('print').click();
  await editor.waitForFunction(
    () => document.querySelectorAll('.sheet img').length === 2
  );
  assert.equal(await editor.locator('.sheet').count(), 2);
  const saved = editor.waitForEvent('download');
  await ui('save').click();
  const file = await saved;
  assert.equal(file.suggestedFilename(), 'vaxlink-stickers-5160.pdf');
  assert.match(
    (await readFile(await file.path())).toString('latin1'),
    /\/Count 2\b/
  );
  const tooLong = 'ABCDEFGHIJKLMNOPQRSTU';
  await ui('lot').fill(tooLong);
  assert.equal(await ui('lot').inputValue(), tooLong);
  assert.equal(await ui('save').isDisabled(), true);
  await ui('mode').selectOption('product');
  await until('product-only preflight', () => ui('save').isEnabled());
  assert.match(
    await ui('preview').getByRole('img').getAttribute('alt'),
    new RegExp(gtin)
  );

  await page.locator('#inventoryTrayMenu summary').click();
  await page.locator('#inventoryEntryToggleBtn').click();
  await page.locator('#inventoryBarcodeInput').fill('01' + gtin);
  await page.locator('#addBatchBtn').click();
  const row = await until('saved product-only stock', () =>
    worker.evaluate(
      async () =>
        (await chrome.storage.local.get(INVENTORY_BATCH_KEY))[
          INVENTORY_BATCH_KEY
        ]?.[0]
    )
  );
  assert.equal(row.barcode_lot_missing, true);
  assert.equal(row.nvc_product_status, 'resolved');
  assert.equal(row.nvc_lot_status, 'missing');
  assert.equal(row.nvc_lot_expiry, '');
  await page.reload();
  await until(
    'reloaded Inventory or scanner setup',
    async () => (await menu.isVisible()) || (await bypass.isVisible())
  );
  if (await bypass.isVisible()) await bypass.click();
  await page.getByText('Test vaccine', { exact: true }).waitFor();
  await page.locator('#inventoryTrayMenu summary').click();
  await page.locator('#inventoryEntryToggleBtn').click();
  await page
    .locator('#inventoryBarcodeInput')
    .fill('lot=A21-TEST;expiry=2099-02-28');
  await page.locator('#addBatchBtn').click();
  const manual = await until('saved independent expiry', () =>
    worker.evaluate(
      async () =>
        (await chrome.storage.local.get(INVENTORY_BATCH_KEY))[
          INVENTORY_BATCH_KEY
        ]?.[1]
    )
  );
  assert.equal(manual.barcode_expiry, '');
  assert.equal(manual.inventory_expiry, '2099-02-28');
  assert.equal(manual.nvc_lot_expiry, '2028-02-29');
  assert.equal(manual.expiry_source, 'manual');

  await ui('mode').selectOption('lot');
  await editor.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    window.restoreStickerMessages = () => {
      chrome.runtime.sendMessage = send;
    };
    window.preflightReplies = [];
    chrome.runtime.sendMessage = (message) =>
      message.action === 'preflightSticker'
        ? send(message).then(
            (response) =>
              new Promise((resolve) => {
                window.preflightReplies.push(() => resolve(response));
              })
          )
        : send(message);
  });
  await ui('lot').fill('FIRST');
  await editor.waitForFunction(() => window.preflightReplies.length === 1);
  await ui('lot').fill('SECOND');
  await editor.waitForFunction(() => window.preflightReplies.length === 2);
  await editor.evaluate(() => window.preflightReplies[0]());
  assert.equal(await ui('save').isDisabled(), true);
  assert.equal(await ui('lot').inputValue(), 'SECOND');
  await editor.evaluate(() => window.preflightReplies[1]());
  await until('newer preflight', () => ui('save').isEnabled());
  assert.match(
    await ui('verification').textContent(),
    /Printed lot is missing/
  );
  await editor.evaluate(() => window.restoreStickerMessages());

  const secondGtin = '00067055051005';
  const products = bundle.entry[0].resource.compose.include[0].concept;
  addTestGtin(bundle, products[0], secondGtin, '09876543');
  const replaceCatalogue = () =>
    worker.evaluate((updated) => {
      nvcIndexes = prepareNVCCatalogue(updated);
      nvcBundle = updated;
    }, bundle);
  await replaceCatalogue();
  await ui('mode').selectOption('product');
  await ui('query').fill('09876543');
  await ui('query').press('Enter');
  await ui('results').getByRole('button').click();
  assert.equal(await ui('gtin').inputValue(), '');
  assert.equal(await ui('save').isDisabled(), true);
  await ui('package').selectOption(gtin);
  await until('explicit package choice', () => ui('save').isEnabled());

  products.push({
    ...products[0],
    code: 'trade-2',
    display: 'Other test presentation'
  });
  await replaceCatalogue();
  await ui('gtin').fill(secondGtin);
  await editor.getByText(/more than one vaccine presentation/).waitFor();
  assert.equal(await ui('save').isDisabled(), true);
  await ui('manual').click();
  await until('explicit manual sticker', () => ui('save').isEnabled());
  assert.match(
    await ui('verification').textContent(),
    /Manual details are unverified/
  );
});
