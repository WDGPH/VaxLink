import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';
import { chartPage } from './multiple-chart.js';

async function seedTray(worker, anotherReview = false) {
  const rows = await worker.evaluate(async (anotherReview) => {
    const dose = (id, generic_name, lot, review) => ({
      id,
      generic_name,
      lot,
      remaining_doses: 1,
      dose_reservations: [
        {
          token: crypto.randomUUID(),
          tabId: 999,
          documentId: 'original-chart',
          review
        }
      ]
    });
    const rows = [
      dose('needs-review', 'Sample MMR vaccine', 'MMR-SAMPLE', true),
      dose('reserved', 'Sample HPV vaccine', 'HPV-SAMPLE', false),
      ...(anotherReview
        ? [dose('other-review', 'Sample second vaccine', 'SECOND-SAMPLE', true)]
        : [])
    ];
    await chrome.storage.local.set({ [MULTIPLE_INJECT_QUEUE_KEY]: rows });
    return rows;
  }, anotherReview);
  return {
    reserved: rows[1],
    initialRows: rows,
    read: () =>
      worker.evaluate(
        async () =>
          (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
            MULTIPLE_INJECT_QUEUE_KEY
          ]
      )
  };
}

test('the popup opens the dose question from its row or Clear and keeps other reservations', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  const { reserved, read } = await seedTray(worker);
  await page.setViewportSize({ width: 440, height: 660 });
  await page.goto(new URL('popup.html', worker.url()).href);
  const continueWithoutScanner = page.getByRole('button', {
    name: 'Continue without scanner'
  });
  if (await continueWithoutScanner.isVisible())
    await continueWithoutScanner.click();
  const panel = page.getByRole('region', { name: 'Check original chart' });
  const rowAction = page.getByRole('button', {
    name: /Check original chart for Sample MMR vaccine/
  });
  await rowAction.click();
  await panel
    .getByText(
      'Does the original immunization record include this vaccine and lot?'
    )
    .waitFor();
  assert.match(await panel.innerText(), /Sample MMR vaccine · Lot MMR-SAMPLE/);
  const clear = async () => {
    await page.locator('#immunizationTrayMenu summary').click();
    await page.locator('#clearMultipleBtn').click();
  };
  await clear();
  await clear();
  assert.equal(await panel.isVisible(), true);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  await clear();
  await panel
    .getByRole('button', { name: 'Yes, remove one from tray' })
    .click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), [reserved]);
  await clear();
  await page
    .getByText(
      /finish Enter Details or remove the dose assignment from the Multiple grid/
    )
    .waitFor();
  assert.deepEqual(await read(), [reserved]);
});

test('the popup switches an open dose review to the row staff choose', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  const { initialRows, read } = await seedTray(worker, true);
  await page.goto(new URL('popup.html', worker.url()).href);
  const bypass = page.getByRole('button', { name: 'Continue without scanner' });
  if (await bypass.isVisible()) await bypass.click();
  const panel = page.getByRole('region', { name: 'Check original chart' });
  await page
    .getByRole('button', {
      name: /Check original chart for Sample MMR vaccine/
    })
    .click();
  assert.match(await panel.innerText(), /MMR-SAMPLE/);
  const second = page.getByRole('button', {
    name: /Check original chart for Sample second vaccine/
  });
  await second.click();
  assert.match(await panel.innerText(), /SECOND-SAMPLE/);
  assert.deepEqual(await read(), initialRows);
  await panel.getByRole('button', { name: 'Close', exact: true }).click();
  assert.ok(
    await second.evaluate((button) => button === document.activeElement)
  );
  await second.click();
  await panel
    .getByRole('button', { name: 'Yes, remove one from tray' })
    .click();
  await panel.waitFor({ state: 'hidden' });
  assert.deepEqual(await read(), initialRows.slice(0, 2));
});

test('chart Clear keeps an open question and No releases only its pending reservation', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  const { reserved, read } = await seedTray(worker);
  const url =
    'https://panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/multi';
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage(false) })
  );
  await page.goto(url);
  const session = await context.newCDPSession(page);
  async function button(name, value) {
    const { root } = await session.send('DOM.getDocument', {
      depth: -1,
      pierce: true
    });
    function find(node) {
      if (
        node.nodeName === 'BUTTON' &&
        node.attributes?.some(
          (key, i) =>
            i % 2 === 0 && key === name && node.attributes[i + 1] === value
        )
      )
        return node;
      for (const child of [
        ...(node.children || []),
        ...(node.shadowRoots || [])
      ]) {
        const match = find(child);
        if (match) return match;
      }
    }
    return find(root);
  }
  async function click(name, value) {
    const target = await until(value, () => button(name, value));
    const { model } = await session.send('DOM.getBoxModel', {
      backendNodeId: target.backendNodeId
    });
    const [left, top, , , right, bottom] = model.content;
    await page.mouse.click((left + right) / 2, (top + bottom) / 2);
  }
  await click('aria-label', 'Clear Immunization tray');
  const initialQuestion = await until('the dose question', () =>
    button('data-used', 'false')
  );
  await click('aria-label', 'Clear Immunization tray');
  assert.equal(
    (await button('data-used', 'false')).backendNodeId,
    initialQuestion.backendNodeId
  );
  await click('data-used', 'false');
  await until('the reviewed dose stays in the tray', async () => {
    const rows = await read();
    return (
      rows[0]?.id === 'needs-review' &&
      rows[0].remaining_doses === 1 &&
      !rows[0].dose_reservations
    );
  });
  assert.deepEqual((await read())[1], reserved);
});
