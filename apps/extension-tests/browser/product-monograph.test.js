import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';

test('tray monographs use the NVC link for the exact resolved DIN', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  const productUrl =
    'https://health-products.canada.ca/dpd-bdpp/info?lang=eng&code=88773';
  const row = {
    id: 'sample',
    lot: 'SAMPLE',
    tradename: 'Sample vaccine',
    din: '02402904',
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'matched',
    nvc_concept_code: '21781000087106'
  };
  await worker.evaluate(async (row) => {
    await chrome.storage.local.set({
      [MULTIPLE_INJECT_QUEUE_KEY]: [
        row,
        { ...row, id: 'hud-conflict', nvc_lot_status: 'conflict' }
      ],
      [INVENTORY_BATCH_KEY]: [
        row,
        { ...row, id: 'conflict', nvc_lot_status: 'conflict' },
        { ...row, id: 'legacy', nvc_product_status: undefined },
        { ...row, id: 'without-link', din: '02402905' }
      ]
    });
  }, row);

  await context.route(
    'https://nvc-cnv.canada.ca/en/tradename/*',
    async (route) => {
      assert.equal(
        new URL(route.request().url()).pathname,
        '/en/tradename/21781000087106'
      );
      await route.fulfill({
        contentType: 'text/html',
        body: `<table>
        <tr id="hc-din-02402905"><td><a href="https://example.org/">Product Monograph</a></td></tr>
        <tr id="hc-din-02402904"><td><a href="${productUrl.replace('&', '&amp;')}">Product Monograph</a></td></tr>
      </table>`
      });
    }
  );
  await context.route(productUrl, (route) => route.fulfill({ body: 'Sample' }));
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.locator('#continueWithoutScannerBtn').click();
  await page.locator('#immunizationModeBtn').click();
  const immunization = page.locator('#multipleQueueList');
  await immunization
    .getByRole('button', { name: /Product monograph/ })
    .waitFor();

  await page.locator('#inventoryModeBtn').click();
  const inventory = page.locator('#inventoryList');
  const action = (id) =>
    inventory
      .locator(`[data-tray-row-id="${id}"]`)
      .getByRole('button', { name: /Product monograph/ });
  await action('sample').waitFor();
  assert.match(
    await action('sample').getAttribute('title'),
    /Product monograph/
  );
  assert.equal(await action('sample').innerText(), '');
  const bookPath = await action('sample').locator('svg path').getAttribute('d');
  assert.equal(await action('conflict').count(), 0);
  assert.equal(await action('legacy').count(), 0);
  await action('without-link').click();
  await page
    .getByText(
      'The National Vaccine Catalogue has no matching product monograph link for this vaccine.'
    )
    .waitFor();
  assert.equal(context.pages().length, 1);

  const [tab] = await Promise.all([
    context.waitForEvent('page'),
    action('sample').click()
  ]);
  await tab.waitForURL(productUrl);

  await page.locator('#immunizationModeBtn').click();
  await immunization
    .getByRole('button', { name: /Product monograph/ })
    .waitFor();
  const chart = await context.newPage();
  const chartUrl =
    'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/monograph';
  await chart.route(chartUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<main>Sample chart</main>'
    })
  );
  await chart.goto(chartUrl);
  await chart.bringToFront();
  const activeTab = () =>
    worker.evaluate(
      async () => (await chrome.tabs.query({ active: true }))[0].id
    );
  const chartTabId = await activeTab();
  const cdp = await context.newCDPSession(chart);
  const symbol = await until('HUD monograph symbol', async () => {
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const buttons = nodes.filter(
      (node) =>
        node.role?.value === 'button' &&
        node.name?.value.startsWith('Product monograph for ')
    );
    if (!buttons.length) return;
    assert.equal(buttons.length, 1);
    const { outerHTML } = await cdp.send('DOM.getOuterHTML', {
      backendNodeId: buttons[0].backendDOMNodeId
    });
    assert.ok(outerHTML.includes(`d="${bookPath}"`));
    assert.ok(outerHTML.includes('title="Product monograph'));
    const { model } = await cdp.send('DOM.getBoxModel', {
      backendNodeId: buttons[0].backendDOMNodeId
    });
    const [left, top, , , right, bottom] = model.border;
    return { x: (left + right) / 2, y: (top + bottom) / 2 };
  });
  const [hudTab] = await Promise.all([
    context.waitForEvent('page'),
    chart.mouse.click(symbol.x, symbol.y)
  ]);
  await hudTab.waitForURL(productUrl);
  assert.equal(await activeTab(), chartTabId);
});
