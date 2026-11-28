import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

export function openExtensionProfile() {
  const extension =
    process.env.VAXLINK_EXTENSION_DIR ||
    fileURLToPath(new URL('../../extension', import.meta.url));
  return chromium.launchPersistentContext('', {
    channel: 'chromium',
    headless: true,
    args: [
      '--disable-extensions-except=' + extension,
      '--load-extension=' + extension,
      '--disable-background-networking',
      '--host-resolver-rules=MAP * ~NOTFOUND'
    ]
  });
}
