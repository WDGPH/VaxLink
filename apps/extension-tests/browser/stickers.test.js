import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';

test('Settings opens the sticker editor, prints a partial sheet and downloads a PDF', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  const bundle = makeTestNvcBundle('A21-TEST');
  bundle.entry[1].resource.concept[0].property.push({
    code: 'expiryDate',
    valueDateTime: '2028-02-29'
  });
  await worker.evaluate(async (bundle) => {
    await loadNVCBundle();
    nvcIndexes = prepareNVCCatalogue(bundle);
    nvcBundle = bundle;
  }, bundle);
  await page.goto(new URL('popup.html', worker.url()).href);
  const link = page.getByRole('link', { name: 'Create barcode stickers' });
  assert.equal(await link.isVisible(), false);
  await page.locator('#settingsToggleBtn').click();
  const opened = context.waitForEvent('page');
  await link.click();
  const editor = await opened;
  const ui = (id) => editor.locator('#' + id);
  await ui('query').fill('a21-test');
  await ui('query').press('Enter');
  await ui('results').getByRole('button').click();
  assert.equal(await ui('expiry').inputValue(), '2028-02-29');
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
  assert.equal(await ui('save').isDisabled(), true);
  await ui('gtin').fill('09504000059118');
  assert.equal(await ui('save').isEnabled(), true);
  await ui('query').fill('missing product');
  await ui('query').press('Enter');
  await ui('matches')
    .getByText(/No matches/)
    .waitFor();
  await ui('name').fill('Product from carton');
  assert.equal(await ui('save').isEnabled(), true);
});
