import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright-core';

export async function until(description, read, timeout = 15_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw Error('Timed out waiting for ' + description);
}

export async function openExtensionProfile(t) {
  const extension =
    process.env.VAXLINK_EXTENSION_DIR ||
    fileURLToPath(new URL('../../extension', import.meta.url));
  const context = await chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND'
    ]
  });
  t.after(() => context.close());
  const worker =
    context.serviceWorkers()[0] ||
    (await context.waitForEvent('serviceworker'));
  return { context, worker, page: context.pages()[0] };
}

export function simulateUnlockedWorkstation(worker) {
  return worker.evaluate(async () => {
    // Only the workstation signal is synthetic. Browser focus, chart ownership
    // and the production lock handler still take part in the scenario.
    chrome.idle.onStateChanged.removeListener(handleScannerIdleStateChanged);
    chrome.idle.queryState = (_seconds, reply) => reply('active');
    lastScannerIdleState = 'active';
    await updateScannerLockState('active');
  });
}
