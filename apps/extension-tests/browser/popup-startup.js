import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';

test(
  'staff can choose a tray while scanner status is loading',
  { timeout: 30000 },
  async (t) => {
    const context = await openExtensionProfile();
    t.after(() => context.close());
    const worker =
      context.serviceWorkers()[0] ||
      (await context.waitForEvent('serviceworker'));
    const popup = context.pages()[0];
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
