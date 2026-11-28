import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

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
