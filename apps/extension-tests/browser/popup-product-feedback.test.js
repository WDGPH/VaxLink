import assert from 'node:assert/strict';
import test from 'node:test';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  openExtensionProfile,
  simulateUnlockedWorkstation,
  until
} from './extension.js';

test('popup warns when manual and scanner tray entries contain an unidentified product', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await loadNVCBundle();
    nvcIndexes = prepareNVCCatalogue(bundle);
    nvcBundle = bundle;
  }, makeTestNvcBundle('KNOWN'));
  await page.goto(new URL('popup.html', worker.url()).href);
  const ui = (id) => page.locator('#' + id);
  const bypass = ui('continueWithoutScannerBtn');
  await until(
    'tray or scanner setup',
    async () =>
      (await ui('immunizationTrayMenu').isVisible()) ||
      (await bypass.isVisible())
  );
  if (await bypass.isVisible()) await bypass.click();
  const unknown = '(01)00012345600012(10)UNKNOWN';
  await ui('immunizationTrayMenu').locator('summary').click();
  await ui('immunizationTrayMenu')
    .getByRole('button', { name: 'Add by text' })
    .click();
  await ui('queueBarcodeInput').fill(unknown);
  await ui('addQueueBtn').click();
  const notice = page.locator('#output.warning');
  await notice
    .filter({ hasText: /Added to Immunization tray.+Product not identified/ })
    .waitFor();
  await ui('inventoryModeBtn').click();
  await ui('inventoryTrayMenu').locator('summary').click();
  await ui('inventoryTrayMenu')
    .getByRole('button', { name: 'Add by text' })
    .click();
  await ui('inventoryBarcodeInput').fill(unknown + '\n(10)KNOWN');
  await ui('addBatchBtn').click();
  await notice
    .filter({ hasText: 'Product not identified for 1 of 2 saved scans.' })
    .waitFor();

  // Feed the scanner route result through the daemon's normal popup event.
  const scan = (rawText) =>
    worker.evaluate(async (rawText) => {
      const response = await routePhysicalScannerCapture({
        rawText,
        source: 'web-serial'
      });
      await chrome.runtime.sendMessage({
        action: 'scannerDaemon.scanEcho',
        response
      });
      return response.unidentifiedProduct;
    }, rawText);
  assert.equal(await scan(unknown), true);
  await notice
    .getByText('Product not identified. Check the package.', { exact: true })
    .waitFor();
  assert.equal(await scan('(10)KNOWN'), undefined);
  await until(
    'previous product warning cleared',
    async () => !(await ui('output').textContent())
  );
});
