import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';

const origin = 'https://trpanoramadhir.prod.ehealthontario.ca';
const firstChartUrl = origin + '/ImmsWeb/pages/recordImms/first';
const secondChartUrl = origin + '/phsdsm/ImmsWeb/pages/recordImms/second';
const unrelatedUrl = origin + '/ImmsWeb/pages/unrelated';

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
  async function chartWarning() {
    const { root } = await debuggerSession.send('DOM.getDocument', {
      depth: -1,
      pierce: true
    });
    function find(node) {
      if (node.attributes?.includes('data-panorama-tab-warning')) return node;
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
  await debuggerSession.send('Runtime.callFunctionOn', {
    objectId: object.objectId,
    functionDeclaration: `function () { this.querySelector('button').click(); }`
  });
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
