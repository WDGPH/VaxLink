import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';

const origin = 'https://trpanoramadhir.prod.ehealthontario.ca';
const firstChartUrl = origin + '/ImmsWeb/pages/recordImms/first';
const secondChartUrl = origin + '/phsdsm/ImmsWeb/pages/recordImms/second';
const unrelatedUrl = origin + '/ImmsWeb/pages/unrelated';

async function chartNotice(debuggerSession, match) {
  const { root } = await debuggerSession.send('DOM.getDocument', {
    depth: -1,
    pierce: true
  });
  function find(node) {
    if (node.attributes?.includes(match)) return node;
    for (const child of [
      ...(node.children || []),
      ...(node.shadowRoots || [])
    ]) {
      const warning = find(child);
      if (warning) return warning;
    }
  }
  return find(root);
}

test('a second Panorama tab warns in the popup and on the chart until it leaves', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await context.route(origin + '/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><main>Sample Panorama page without an open form</main>'
    })
  );
  await page.goto(firstChartUrl);
  const debuggerSession = await context.newCDPSession(page);
  const chartWarning = () =>
    chartNotice(debuggerSession, 'data-panorama-tab-warning');
  const popup = await context.newPage();
  await popup.goto(new URL('popup.html', worker.url()).href);
  const banner = popup.locator('#panoramaTabWarning');

  const otherPage = context.waitForEvent('page');
  const windowId = await worker.evaluate(async (url) => {
    const { id } = await chrome.windows.create({ url });
    return id;
  }, unrelatedUrl);
  const other = await otherPage;
  await other.waitForURL(unrelatedUrl);
  const flags = () =>
    worker.evaluate(async () => (await updatePanoramaTabs()).multiple);
  assert.equal(await flags(), false);
  assert.equal(await banner.isVisible(), false);
  assert.equal(await chartWarning(), undefined);

  await other.goto(secondChartUrl);
  await banner.waitFor({ state: 'visible' });
  assert.match(await banner.textContent(), /Select the chart you intend/);
  await until('warning on the original Panorama tab', chartWarning);

  // Staff can dismiss the chart message while the other tab remains open.
  // Use CDP to access VaxLink's closed shadow root.
  await page.bringToFront();
  const warning = await chartWarning();
  const { object } = await debuggerSession.send('DOM.resolveNode', {
    nodeId: warning.nodeId
  });
  const { result } = await debuggerSession.send('Runtime.callFunctionOn', {
    objectId: object.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      const button = this.querySelector('button');
      const notice = this.getBoundingClientRect();
      const close = button.getBoundingClientRect();
      return {
        label: button.getAttribute('aria-label'),
        text: button.textContent,
        top: close.top - notice.top,
        right: notice.right - close.right,
        x: close.left + close.width / 2,
        y: close.top + close.height / 2
      };
    }`
  });
  const { label, text, top, right, x, y } = result.value;
  assert.equal(label, 'Dismiss notification');
  assert.equal(text, '×');
  assert.ok(top >= 0 && top <= 8);
  assert.ok(right >= 0 && right <= 8);
  await page.mouse.click(x, y);
  assert.equal(await chartWarning(), undefined);
  assert.equal(await banner.isVisible(), true);
  // A different page in the same supported scope keeps the warning active.
  await other.goto(secondChartUrl + '/another');
  assert.equal(await flags(), true);
  assert.equal(await chartWarning(), undefined);

  await other.evaluate((url) => history.pushState({}, '', url), unrelatedUrl);
  await banner.waitFor({ state: 'hidden' });
  await other.evaluate(() => history.back());
  await banner.waitFor({ state: 'visible' });
  await until('warning returns after navigating back', chartWarning);

  await other.goto(unrelatedUrl);
  await banner.waitFor({ state: 'hidden' });
  await other.goto(secondChartUrl);
  await banner.waitFor({ state: 'visible' });
  await until('warning on the chart after reopening', chartWarning);

  const discarded = await worker.evaluate(async (id) => {
    const [chart] = await chrome.tabs.query({ windowId: id });
    await chrome.tabs.create({ windowId: id });
    const tab = await chrome.tabs.discard(chart.id);
    return tab?.discarded;
  }, windowId);
  assert.equal(discarded, true);
  assert.equal(await flags(), true);

  await worker.evaluate((id) => chrome.windows.remove(id), windowId);
  await banner.waitFor({ state: 'hidden' });
  await until(
    'warning cleared from the chart',
    async () => !(await chartWarning())
  );
});

test('an unconfirmed scan appears on the next active Panorama chart and closes without removing the scan', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await context.route(origin + '/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main>Sample page</main>'
    })
  );
  await page.goto(unrelatedUrl);
  const debuggerSession = await context.newCDPSession(page);
  const chartWarning = () =>
    chartNotice(debuggerSession, 'capture_unconfirmed');
  await worker.evaluate(async () => {
    await chrome.storage.local.set({
      [PENDING_SCAN_INBOX_KEY]: [
        {
          captureId: 'pending-example',
          rawText: '10DEMO',
          reviewState: 'check_chart'
        }
      ]
    });
    await recordCaptureWarning();
  });
  assert.equal(await chartWarning(), undefined);
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#recentScansSummary').waitFor();
  assert.equal(await page.getByText('Scan unconfirmed').count(), 0);
  assert.equal(
    await worker.evaluate(() => chrome.action.getBadgeText({})),
    '!'
  );

  await page.goto(firstChartUrl);
  await page.bringToFront();
  const warning = await until('unconfirmed scan notice', chartWarning);
  const { object } = await debuggerSession.send('DOM.resolveNode', {
    nodeId: warning.nodeId
  });
  const { result } = await debuggerSession.send('Runtime.callFunctionOn', {
    objectId: object.objectId,
    returnByValue: true,
    functionDeclaration: `function () {
      const button = this.querySelector('button');
      const close = button.getBoundingClientRect();
      const notice = this.getBoundingClientRect();
      return { text: this.innerText, top: close.top - notice.top, right: notice.right - close.right, x: close.left + close.width / 2, y: close.top + close.height / 2 };
    }`
  });
  assert.match(result.value.text, /Scan unconfirmed.*Recent Scans/s);
  assert.ok(result.value.top >= 0 && result.value.top <= 8);
  assert.ok(result.value.right >= 0 && result.value.right <= 8);
  await page.mouse.click(result.value.x, result.value.y);
  await until('warning acknowledged', async () => !(await chartWarning()));
  assert.equal(await worker.evaluate(() => chrome.action.getBadgeText({})), '');
  const held = await worker.evaluate(() => getHeldScannerScans());
  assert.equal(held[0]?.captureId, 'pending-example');
});
