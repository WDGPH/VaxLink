import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { replayDetailExport } from '../../../scripts/replay-detail.js';
import {
  openExtensionProfile,
  simulateUnlockedWorkstation,
  until
} from './extension.js';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  agents,
  lots,
  clientHeader,
  chartPage,
  detailForm,
  detailNotesField,
  gridNotesField,
  lotField,
  lotText,
  siteField
} from './multiple-chart.js';

const url =
  'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/workflow';

async function findChartNode(debuggerSession, matches) {
  const { root } = await debuggerSession.send('DOM.getDocument', {
    depth: -1,
    pierce: true
  });
  function find(node) {
    if (matches(node)) return node;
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

function hasAttribute(node, name, value) {
  return node.attributes?.some(
    (attribute, i) =>
      i % 2 === 0 && attribute === name && node.attributes[i + 1] === value
  );
}

// Click the real button inside the extension's closed shadow tree.
async function clickNotice(page, debuggerSession, attribute, value = '') {
  let previous;
  const { x, y } = await until(`clickable ${attribute}`, async () => {
    const node = await findChartNode(
      debuggerSession,
      (node) =>
        ['BUTTON', 'INPUT'].includes(node.nodeName) &&
        hasAttribute(node, attribute, value)
    );
    if (!node) {
      previous = undefined;
      return;
    }
    const { backendNodeId } = node;
    try {
      await debuggerSession.send('DOM.scrollIntoViewIfNeeded', {
        backendNodeId
      });
      const { model } = await debuggerSession.send('DOM.getBoxModel', {
        backendNodeId
      });
      const box = model.content;
      const stable =
        previous?.backendNodeId === backendNodeId &&
        box.every((coordinate, index) => coordinate === previous.box[index]);
      previous = { backendNodeId, box };
      if (!stable) return;
      const x = Math.floor((box[0] + box[4]) / 2);
      const y = Math.floor((box[1] + box[5]) / 2);
      const hit = await debuggerSession.send('DOM.getNodeForLocation', {
        x,
        y,
        includeUserAgentShadowDOM: true
      });
      if (hit.backendNodeId === backendNodeId) return { x, y };
    } catch (error) {
      // A notice can be rebuilt during a tray update.
      if (
        !/find node|detached|compute box model|node found/i.test(error.message)
      )
        throw error;
      previous = undefined;
    }
  });
  await page.mouse.click(x, y);
}

function catalogue() {
  const bundle = makeTestNvcBundle();
  const [names, batches] = bundle.entry.map((entry) => entry.resource);
  const sample = batches.concept[0];
  names.compose.include[0].concept = [...agents, agents[0]].map(
    (display, i) => ({
      display,
      code: 'vaccine-' + i,
      extension: [
        {
          url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
          valueCodeableConcept: {
            coding: [{ code: 'sample-generic-' + i, display }]
          }
        }
      ]
    })
  );
  batches.concept = [...lots, 'SIMDUP'].map((code, i) => ({
    ...sample,
    code,
    property: [{ code: 'lotNumber', valueString: code }],
    extension: [
      {
        ...sample.extension[0],
        valueCodeableConcept: { coding: [{ code: 'vaccine-' + i }] }
      }
    ]
  }));
  return bundle;
}

test('lock review rejects a same-address record change and fills the confirmed grid scans in order', async (t) => {
  const productionUrl =
    'https://www.panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/workflow';
  const { context, worker, page } = await openExtensionProfile(t);
  const bundle = catalogue();
  const third = bundle.entry[0].resource.compose.include[0].concept[2];
  third.display = 'VAXCHORA';
  third.extension[0].valueCodeableConcept.coding[0].display =
    '[Chol-O] Cholera live attenuated oral vaccine';
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await loadNVCBundle();
    await chrome.storage.local.set({
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString(),
      [VaxLinkWorkflow.GRID_DETAIL_AUTOFILL_KEY]: false
    });
    bundleLoadPromise = null;
    await loadNVCBundle();
  }, bundle);
  await page.route(productionUrl, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage(false).replace(
        '<div id="topPageAnchor"></div>',
        '<header id="topPageAnchor"><h1>Training record A</h1></header>'
      )
    })
  );
  await page.goto(productionUrl);
  await page.bringToFront();
  await until('the original grid is available for locked scans', () =>
    worker.evaluate(
      async () => (await readScannerResumeWitness())?.kind === 'multiple_grid'
    )
  );
  const idle = (state) =>
    worker.evaluate(async (state) => {
      chrome.idle.queryState = (_seconds, reply) => reply(state);
      handleScannerIdleStateChanged(state);
      await scannerLockStateWrites;
    }, state);
  // Reproduce the older Chrome blur seen in rc7 without locking the test machine.
  await worker.evaluate(() =>
    saveScannerResumeWitness(null, Date.now() - 5000)
  );
  await idle('locked');
  for (const lot of lots) {
    const result = await worker.evaluate(
      (lot) =>
        routePhysicalScannerCapture({
          rawText: '10' + lot,
          source: 'web-serial'
        }),
      lot
    );
    assert.equal(result.locked && result.queuedToWorkflow, true);
  }
  const rows = page.locator('select[id*=":immsAgentMenu:"]');
  assert.equal(await rows.nth(0).inputValue(), '');
  await idle('active');
  const session = await context.newCDPSession(page);
  await clickNotice(page, session, 'data-review-locked-tray');
  await clickNotice(page, session, 'data-review-dose', '0');
  await page
    .getByRole('heading', { name: 'Training record A' })
    .evaluate((heading) => {
      heading.textContent = 'Training record B';
    });
  assert.equal(page.url(), productionUrl);
  await clickNotice(page, session, 'data-confirm-locked-tray');
  await until('the old checklist stops on the changed record', () =>
    findChartNode(session, (node) =>
      hasAttribute(node, 'data-vl-notice', 'locked_resume_interrupted')
    )
  );
  assert.equal(await rows.nth(0).inputValue(), '');
  assert.equal(
    await findChartNode(session, (node) =>
      hasAttribute(node, 'data-vl-notice', 'locked_tray_review')
    ),
    undefined
  );
  await page
    .getByRole('heading', { name: 'Training record B' })
    .evaluate((heading) => {
      heading.textContent = 'Training record A';
    });
  await page.evaluate(() => {
    // Panorama's EQCSS reapplies layout attributes on every window click.
    window.addEventListener('click', () => {
      document.querySelector('header').setAttribute('data-eqcss-0-0', '');
      document.body.setAttribute('data-eqcss-0-0-parent', '');
    });
  });
  await clickNotice(page, session, 'data-review-locked-tray');
  for (const index of ['0', '1', '2'])
    await clickNotice(page, session, 'data-review-dose', index);
  if (process.env.VAXLINK_LOCK_REVIEW_SCREENSHOT) {
    const { data } = await session.send('Page.captureScreenshot');
    await writeFile(
      process.env.VAXLINK_LOCK_REVIEW_SCREENSHOT,
      Buffer.from(data, 'base64')
    );
  }
  await clickNotice(page, session, 'data-confirm-locked-tray');
  await until('both captured doses reach separate grid rows', () =>
    rows.nth(1).inputValue().then(Boolean)
  );
  assert.deepEqual(
    await rows.evaluateAll((fields) =>
      fields.slice(0, 2).map((field) => field.selectedOptions[0].text)
    ),
    agents.slice(0, 2)
  );
  const link = await until('Agent mapping support email', () =>
    findChartNode(
      session,
      (node) =>
        node.nodeName === 'A' &&
        node.attributes?.some((value) =>
          value.startsWith('mailto:innovation@wdgpublichealth.ca')
        )
    )
  );
  const draft = new URL(link.attributes[link.attributes.indexOf('href') + 1]);
  assert.equal(
    draft.searchParams.get('subject'),
    'VaxLink Agent mapping request'
  );
  assert.match(draft.searchParams.get('body'), /VAXCHORA/i);
  const dose = await until('the unassigned dose returns to the tray', () =>
    worker.evaluate(async (lot) => {
      const stored = await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY);
      return stored[MULTIPLE_INJECT_QUEUE_KEY]?.find(
        (row) => row.lot === lot && !row.dose_reservations?.length
      );
    }, lots[2])
  );
  await clickNotice(
    page,
    session,
    'aria-label',
    `Use ${dose.tradename} · ${dose.lot}`
  );
  await until('retry shows the mapping request again', () =>
    findChartNode(
      session,
      (node) =>
        node.nodeName === 'A' &&
        node.backendNodeId !== link.backendNodeId &&
        hasAttribute(node, 'href', draft.href)
    )
  );
  assert.equal(await rows.nth(2).inputValue(), '');
  assert.ok(
    !(await findChartNode(session, (node) =>
      hasAttribute(node, 'data-vl-notice', 'locked_resume_interrupted')
    ))
  );
});

test('automatic unlock fills only the original client and grid, once', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await chrome.storage.local.set({
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString()
    });
    bundleLoadPromise = null;
    await loadNVCBundle();
    await recentActivity.manage('setRecentActivity', true);
  }, catalogue());
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage(false).replace(
        '<div id="topPageAnchor"></div>',
        clientHeader
      )
    })
  );
  await page.goto(url);
  await page.bringToFront();
  const session = await context.newCDPSession(page);
  const rows = page.locator('select[id*=":immsAgentMenu:"]');
  await page.evaluate(() => {
    const consent = document.createElement('div');
    consent.id =
      'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:immsDetailsRecordConsent';
    document.querySelector('form').append(consent);
    document.addEventListener('change', () =>
      consent.replaceChildren('Updated')
    );
  });
  const idle = (state) =>
    worker.evaluate(async (state) => {
      chrome.idle.queryState = (_seconds, reply) => reply(state);
      handleScannerIdleStateChanged(state);
      await scannerLockStateWrites;
      return (await chrome.storage.local.get(SCANNER_LOCK_SESSION_KEY))[
        SCANNER_LOCK_SESSION_KEY
      ];
    }, state);
  await until('original grid', () =>
    worker.evaluate(
      async () => (await readScannerResumeWitness())?.kind === 'multiple_grid'
    )
  );
  const lockAndScan = async (batch) => {
    assert.ok((await idle('locked')).resumeTarget);
    for (const lot of batch)
      assert.ok(
        await worker.evaluate(
          async (lot) =>
            (
              await routePhysicalScannerCapture({
                rawText: '10' + lot,
                source: 'web-serial'
              })
            ).locked,
          lot
        )
      );
  };
  await lockAndScan(lots.slice(0, 2));
  assert.equal(await rows.nth(0).inputValue(), '');
  await idle('active');
  await until(
    'automatic grid assignments',
    async () => !!(await rows.nth(1).inputValue()),
    5000
  );
  assert.deepEqual(
    await rows.evaluateAll((fields) =>
      fields.slice(0, 2).map((field) => field.selectedOptions[0].text)
    ),
    agents.slice(0, 2)
  );
  const review = () =>
    findChartNode(session, (node) =>
      hasAttribute(node, 'data-vl-notice', 'locked_tray_review')
    );
  assert.equal(await review(), undefined);
  // A reservation precedes the Agent and date readback. Relock only once
  // both rows have finished, so this tests carry into Enter Details.
  await until('both assignments verified', () =>
    worker.evaluate(async () => {
      const { rows } = await recentActivity.manage('exportRecentActivity');
      return rows.some(
        (row) =>
          row.event === 'locked_resume' &&
          row.trigger === 'automatic' &&
          row.result === 'assigned' &&
          row.count === 2
      );
    })
  );
  await lockAndScan([lots[2]]);
  await page
    .locator('.phsdsm-ui-labeledgroup-contentarea')
    .evaluate((node) => (node.textContent = '900002'));
  await idle('active');
  await until('changed client requires review', review);
  assert.equal(await rows.nth(2).inputValue(), '');
  await clickNotice(page, session, 'data-review-locked-tray');
  await clickNotice(page, session, 'data-cancel-locked-tray');
  await until('dismissed checklist', async () => !(await review()));
  await until('unassigned dose stays in tray without an offer', () =>
    worker.evaluate(async () => {
      const saved = (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
        MULTIPLE_INJECT_QUEUE_KEY
      ];
      return (
        saved.length === 3 &&
        saved[2].remaining_doses === 1 &&
        !saved[2].dose_reservations?.length &&
        !recentLockedTrayScans(saved).length
      );
    })
  );
  assert.equal(await review(), undefined);
  assert.equal(await rows.nth(2).inputValue(), '');
  await page.route(new URL('details', url).href, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: detailForm(
        'Enter Details',
        JSON.parse(route.request().postData()).date,
        false
      )
    })
  );
  await page
    .getByRole('button', { name: 'Enter Details', exact: true })
    .click();
  const detailLot = page.locator(`[id="${lotField}_input"]`);
  await detailLot.waitFor({ state: 'attached' });
  await until('changed client releases both old grid assignments', () =>
    worker.evaluate(async () => {
      const saved = (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
        MULTIPLE_INJECT_QUEUE_KEY
      ];
      return (
        saved.length === 3 &&
        saved.every((row) => !row.dose_reservations?.length)
      );
    })
  );
  assert.equal(await detailLot.inputValue(), '');
});

async function queueScansOnUnrelatedTab(t, count, capacity = 2) {
  const { context, worker, page } = await openExtensionProfile(t);
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await chrome.storage.local.set({
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString(),
      [VaxLinkWorkflow.GRID_DETAIL_AUTOFILL_KEY]: false
    });
    bundleLoadPromise = null;
    await loadNVCBundle();
  }, catalogue());
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage(false) })
  );
  await page.goto(url);
  const debug = await context.newCDPSession(page);
  await debug.send('Emulation.setFocusEmulationEnabled', { enabled: false });
  await page.bringToFront();
  await page.locator('select[id*=":immsAgentMenu:"]').evaluateAll(
    (fields, limit) =>
      fields.slice(limit).forEach((field) => {
        field.closest('tr').hidden = true;
      }),
    capacity
  );
  const original = await until('the ready pause target is stored', () =>
    worker.evaluate(() => readWaitingGrid())
  );
  const otherId = await worker.evaluate(
    async (windowId) =>
      (await chrome.tabs.create({ windowId, url: 'about:blank', active: true }))
        .id,
    original.windowId
  );
  await until('the unrelated tab is active in Chrome', () =>
    worker.evaluate(
      async (tabId) => (await chrome.tabs.get(tabId)).active,
      otherId
    )
  );
  await until('the grid document has lost focus', () =>
    page.evaluate(() => !document.hasFocus())
  );
  for (const lot of lots.slice(0, count)) {
    const result = await worker.evaluate(
      (lot) =>
        routePhysicalScannerCapture({
          rawText: '10' + lot,
          source: 'web-serial'
        }),
      lot
    );
    assert.equal(result.queuedToWorkflow, true);
    assert.equal(result.routed, false);
  }
  const tray = () =>
    worker.evaluate(async () => {
      const saved = await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY);
      return saved[MULTIPLE_INJECT_QUEUE_KEY];
    });
  const waiting = await tray();
  assert.equal(waiting.length, count);
  assert.ok(waiting.every((row) => row.grid_pause?.id === original.id));
  await worker.evaluate(
    (tabId) => chrome.tabs.update(tabId, { active: true }),
    original.tabId
  );
  await page.bringToFront();
  return { debug, page, worker, original, tray };
}

test('returning from an unrelated tab offers the original grid a trusted Resume action', async (t) => {
  const { debug, page, tray } = await queueScansOnUnrelatedTab(t, 3);
  await until('Resume is visible on the original grid', () =>
    findChartNode(debug, (node) => node.nodeValue === 'Resume 2 of 3')
  );
  const rows = page.locator('select[id*=":immsAgentMenu:"]');
  assert.deepEqual(
    await rows.evaluateAll((fields) =>
      fields.slice(0, 3).map((field) => field.value)
    ),
    ['', '', '']
  );
  await clickNotice(page, debug, 'data-resume-grid');
  await until('both resumed doses have an Agent', () =>
    rows.nth(1).inputValue().then(Boolean)
  );
  assert.deepEqual(
    await rows.evaluateAll((fields) =>
      fields.slice(0, 2).map((field) => field.selectedOptions[0].text)
    ),
    agents.slice(0, 2)
  );
  assert.equal(await rows.nth(2).inputValue(), '');
  await until(
    'only the scan without capacity remains eligible to Resume',
    async () => (await tray()).filter((row) => row.grid_pause).length === 1
  );
  await until('the remaining scan can be reviewed from the grid', () =>
    findChartNode(debug, (node) =>
      hasAttribute(node, 'data-review-grid-tray', '')
    )
  );
  assert.equal(
    await findChartNode(debug, (node) =>
      hasAttribute(node, 'data-resume-grid', '')
    ),
    undefined
  );
  const dates = page.locator('input[id*=":dateIn1:"]');
  for (const index of [0, 1])
    assert.match(await dates.nth(index).inputValue(), /^\d{4}\/\d{2}\/\d{2}$/);
});

for (const navigation of ['Refresh', 'Back and Forward']) {
  test(`${navigation} retires the ordinary Resume offer and preserves the scan`, async (t) => {
    const { debug, page, worker, original, tray } =
      await queueScansOnUnrelatedTab(t, 1);
    const resume = () =>
      findChartNode(debug, (node) =>
        hasAttribute(node, 'data-resume-grid', '')
      );
    await until('the original grid offers Resume', resume);

    if (navigation === 'Refresh') await page.reload();
    else {
      await page.goto('about:blank');
      await page.goBack();
      await page.goForward();
      await page.goBack();
    }
    await page.bringToFront();
    await until('the replacement chart has a different pause identity', () =>
      worker.evaluate(async (originalId) => {
        const grid = await readWaitingGrid();
        return grid && grid.id !== originalId;
      }, original.id)
    );
    assert.equal(await resume(), undefined);
    const [untouched] = await tray();
    assert.equal(untouched.lot, lots[0]);
    assert.equal(untouched.remaining_doses, 1);
    assert.equal(untouched.dose_reservations, undefined);
    assert.equal(
      await page.locator('select[id*=":immsAgentMenu:"]').first().inputValue(),
      ''
    );
  });
}

test('Multiple Details verifies duplicate non-public lots with a starts-with filter', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  const lot = lots[2];
  const agent = agents[2];
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(
    async ({ bundle, lot, agent }) => {
      await chrome.storage.local.set({
        nvc_bundle_override: bundle,
        nvc_bundle_last_check_at: new Date().toISOString(),
        vaxlink_administered_date_autofill_v1: false,
        vaxlink_administered_time_autofill_v1: true,
        [MULTIPLE_INJECT_QUEUE_KEY]: [
          { id: 'sample', generic_name: agent, lot, remaining_doses: 1 }
        ]
      });
      bundleLoadPromise = null;
      await loadNVCBundle();
    },
    { bundle: catalogue(), lot, agent }
  );
  const detail = detailForm('Delete', '2026/11/24', false).replace(
    'value="09:30"',
    'value=""'
  );
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: `<form id="recordImmsForm">${detail}</form>`
    })
  );
  await page.goto(url);
  await page.bringToFront();
  // PrimeFaces highlights the first filter match without changing the native
  // value. Closing the menu restores the label for the selected stock entry.
  await page.evaluate(
    ({ id, label }) => {
      const root = document.getElementById(id);
      const select = document.getElementById(id + '_input');
      const display = document.getElementById(id + '_label');
      select.replaceChildren(
        new Option('', ''),
        new Option(label, 'public'),
        new Option('N-' + label, 'first'),
        new Option('N-' + label, 'second')
      );
      display.textContent = '\u00a0';
      const panel = document.createElement('div');
      panel.id = id + '_panel';
      panel.hidden = true;
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.textContent = 'Open';
      trigger.className = 'ui-selectonemenu-trigger';
      trigger.onclick = () => {
        panel.hidden = !panel.hidden;
        if (panel.hidden) display.textContent = select.selectedOptions[0].text;
      };
      root.append(trigger);
      const filter = document.createElement('input');
      filter.id = id + '_filter';
      panel.append(filter);
      for (const option of select.options) {
        const item = document.createElement('li');
        item.className = 'ui-selectonemenu-item';
        item.dataset.label = option.text || '&nbsp;';
        item.textContent = option.text || '\u00a0';
        panel.append(item);
      }
      filter.onkeyup = () => {
        const prefix = filter.value.toUpperCase();
        const items = panel.querySelectorAll('li');
        for (const [i, item] of items.entries())
          item.hidden = !select.options[i].text
            .toUpperCase()
            .startsWith(prefix);
        const first = panel.querySelector('li:not([hidden])');
        if (first) display.textContent = first.textContent;
      };
      document.body.append(panel);
    },
    { id: lotField, label: lotText(lot) }
  );
  const session = await context.newCDPSession(page);
  await clickNotice(page, session, 'aria-label', `Use ${agent} · ${lot}`);
  const select = page.locator(`[id="${lotField}_input"]`);
  await clickNotice(
    page,
    session,
    'data-vl-funded-choice',
    'NON_PUBLICLY_FUNDED'
  );
  await until(
    'non-public native selection',
    async () => (await select.inputValue()) === 'first'
  );
  await until(
    'duplicate stock label on the chart',
    async () =>
      (await page.locator(`[id="${lotField}_label"]`).textContent()) ===
      'N-' + lotText(lot)
  );
  await until('verified dose deducted', () =>
    worker.evaluate(
      async () =>
        (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
          MULTIPLE_INJECT_QUEUE_KEY
        ]?.length === 0
    )
  );
  assert.equal(await select.inputValue(), 'first');
  assert.equal(await page.locator(`[id="${lotField}_panel"]`).isHidden(), true);
  assert.equal(
    await page.locator(`[id="${lotField}_label"]`).textContent(),
    'N-' + lotText(lot)
  );
  assert.match(
    await page.locator('input[id$="timeInput:timeInput"]').inputValue(),
    /^\d\d:\d\d$/
  );
  assert.equal(
    await page.locator(`[id="${lotField}_filter"]`).inputValue(),
    ''
  );
  assert.ok(
    await findChartNode(session, (node) =>
      hasAttribute(node, 'data-vl-notice', 'duplicate_lot')
    )
  );
});

test('a confirmed native Reset can restore the verified dose to the tray', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await chrome.storage.local.set({
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString(),
      vaxlink_administered_time_autofill_v1: false,
      vaxlink_reason_autofill_v1: false,
      vaxlink_consent_autofill_v1: false
    });
    await loadNVCBundle();
    bundleLoadPromise = null;
    await loadNVCBundle();
    await recentActivity.manage('setRecentActivity', true);
  }, catalogue());
  const factory = 'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:';
  const resetAction = factory + '_btnReset';
  const top = factory + 'factoryActionPanel';
  const area = factory + 'factoryArea';
  const bottom = factory + 'factoryActionPanelBottom';
  const dialog = factory + 'resetConfirmation';
  const addReset = (markup) =>
    markup
      .replace(
        /<section[^>]*>/,
        (opening) =>
          `${opening}<div id="${top}"><button id="${resetAction}" type="button">Reset</button></div><div id="${area}">`
      )
      .replace(
        '</section>',
        `</div><div id="${bottom}"></div><div id="${dialog}" class="ui-confirm-dialog" role="dialog" hidden>
          <p class="ui-confirm-dialog-message">Confirm page reset - any data entered will not be saved.</p>
          <button type="button" class="ui-confirmdialog-yes">Confirm</button>
          <button type="button" class="ui-confirmdialog-no">Cancel</button></div></section>`
      );
  await context.route('**/*', (route) => {
    if (route.request().url() === url) {
      const script = `<script>
        document.addEventListener('click', ({ target }) => {
          const confirmation = document.getElementById(${JSON.stringify(dialog)});
          if (target.id === ${JSON.stringify(resetAction)}) confirmation.hidden = false;
          if (target.matches('.ui-confirmdialog-no')) confirmation.hidden = true;
          if (!target.matches('.ui-confirmdialog-yes')) return;
          confirmation.hidden = true;
          window.completeReset = () => {
            for (const id of ${JSON.stringify([top, area, bottom])}) {
              const panel = document.getElementById(id);
              panel.replaceWith(panel.cloneNode(true));
            }
            const lot = document.getElementById(${JSON.stringify(lotField + '_input')});
            lot.value = '';
            lot.dispatchEvent(new Event('change', { bubbles: true }));
          };
        });
      </script>`;
      return route.fulfill({
        contentType: 'text/html',
        body: addReset(chartPage(true)) + script
      });
    }
    if (route.request().url() !== new URL('details', url).href)
      return route.abort();
    const { action, date } = JSON.parse(route.request().postData());
    const detail = detailForm(action, date, false, { blankLot: true }).replace(
      'of 3 Immunizations',
      'of 2 Immunizations'
    );
    return route.fulfill({
      contentType: 'text/html',
      body: addReset(
        action === 'Next' ? detail.replaceAll('OTHER', lots[1]) : detail
      )
    });
  });
  await page.goto(url);
  await page.bringToFront();
  const debuggerSession = await context.newCDPSession(page);
  for (const [row, lot] of lots.slice(0, 2).entries()) {
    const result = await worker.evaluate(
      (rawText) =>
        routePhysicalScannerCapture({ rawText, source: 'web-serial' }),
      '10' + lot
    );
    assert.ok(result.routed, JSON.stringify(result));
    await page.waitForFunction(
      (selector) => !!document.querySelector(selector).value,
      `select[id*=":${row}:immsAgentMenu"]`
    );
  }
  const queue = () =>
    worker.evaluate(async () => {
      const stored = await chrome.storage.local.get('multiple_inject_queue_v1');
      return stored.multiple_inject_queue_v1 ?? [];
    });
  const reset = page.getByRole('button', { name: 'Reset', exact: true });
  const cancel = page.getByRole('button', { name: 'Cancel', exact: true });
  const gridReservation = await until(
    'grid reservation',
    async () => (await queue())[0]?.dose_reservations?.[0]?.token
  );
  await reset.press('Enter');
  await cancel.click();
  assert.equal(
    (await queue())[0]?.dose_reservations?.[0]?.token,
    gridReservation
  );
  await page
    .getByRole('button', { name: 'Enter Details', exact: true })
    .click();
  const rows = async () =>
    (await worker.evaluate(() => recentActivity.manage('exportRecentActivity')))
      .rows;
  const settled = (count) =>
    until(
      `verified fill ${count}`,
      async () =>
        (await rows()).filter(
          ({ event, reason }) => event === 'stop' && reason === 'settled'
        ).length === count
    );
  await settled(1);
  const [later] = await queue();
  assert.equal(later.lot, lots[1]);
  const laterReservation = later.dose_reservations[0].token;

  await reset.click();
  await cancel.click();
  assert.equal(
    await page.locator(`[id="${lotField}_input"]`).inputValue(),
    'v0'
  );
  assert.equal(await page.evaluate(() => !!window.completeReset), false);

  await reset.click();
  await page.getByRole('button', { name: 'Confirm', exact: true }).click();
  await page.waitForFunction(() => !!window.completeReset);
  assert.equal(
    await findChartNode(debuggerSession, (node) =>
      hasAttribute(node, 'data-restore-dose', '')
    ),
    undefined
  );
  await page.evaluate(() => window.completeReset());
  await clickNotice(page, debuggerSession, 'data-restore-dose');
  await until('dose restored', async () =>
    (await queue()).some(({ lot }) => lot === lots[0])
  );
  const lotSelect = page.locator(`[id="${lotField}_input"]`);
  assert.equal(await lotSelect.inputValue(), '');
  assert.equal(
    (await queue()).find(({ lot }) => lot === lots[1]).dose_reservations[0]
      .token,
    laterReservation
  );
  await until('recovery debug events', async () => {
    const debugRows = await rows();
    const reset = debugRows.some(
      ({ event, action, result }) =>
        event === 'multiple_form_action' &&
        action === 'reset' &&
        result === 'confirmed'
    );
    const recovery = debugRows
      .filter(
        ({ event, trigger }) => event === 'dose_recovery' && trigger === 'reset'
      )
      .map(({ result }) => result);
    return reset && recovery.join(',') === 'offered,requested,restored';
  });

  await clickNotice(
    page,
    debuggerSession,
    'aria-label',
    `Use ${agents[0]} · ${lots[0]}`
  );
  await settled(2);
  await page.getByRole('button', { name: 'Next', exact: true }).click();
  await page.waitForFunction(() => !!window.installNextDetail);
  await page.evaluate(() => window.installNextDetail());
  await page.waitForFunction(() => !!window.installNextAnchor);
  await page.evaluate(() => window.installNextAnchor());
  await settled(3);
  assert.equal(
    await lotSelect.evaluate((select) => select.selectedOptions[0].text),
    lotText(lots[1])
  );
  assert.deepEqual(await queue(), []);
});

function replayVisit(debug, verifiedCount) {
  const visits = replayDetailExport(debug);
  assert.equal(visits.length, 1);
  const [{ gaps, firstDifference, steps }] = visits;
  assert.deepEqual(gaps, []);
  assert.equal(firstDifference, null);
  assert.equal(
    steps.filter(
      ({ recorded, outcome }) =>
        recorded.action === 'fill' && outcome === 'verified'
    ).length,
    verifiedCount
  );
  assert.ok(
    steps.some(
      ({ input, recorded }) =>
        input.navigation === 'next' &&
        recorded.action === 'advance' &&
        recorded.reason === 'step_changed'
    )
  );
  return steps;
}

async function checkReplayViewer(context, debug, observationCount) {
  await context.unroute('**/*');
  const viewer = await context.newPage();
  await viewer.goto(
    new URL('../../../scripts/detail-replay/index.html', import.meta.url).href
  );
  await viewer.getByLabel('Debug JSON file').setInputFiles({
    name: 'debug.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(debug))
  });
  const { operation } = debug.rows.find((row) => row.event === 'detail_action');
  await viewer.getByLabel('Recorded visit').selectOption({
    label: `Visit ${operation}`
  });
  assert.equal(
    await viewer.locator('#summary').textContent(),
    `All ${observationCount} readable observations agree with this checkout.`
  );
  assert.equal(await viewer.locator('#gaps').textContent(), '');
  await viewer
    .getByText('The worker confirmed that the scan moved to Recent Scans.', {
      exact: true
    })
    .waitFor({ state: 'visible' });
}

for (const scenario of [
  'ordered',
  'reordered',
  'reordered with an initially blank Lot',
  'leave chart during Delete'
]) {
  const leaveChart = scenario === 'leave chart during Delete';
  const blankLot = scenario === 'reordered with an initially blank Lot';
  const reordered = scenario === 'reordered' || blankLot;
  const notes = scenario === 'ordered' ? 'Sample default note' : '';
  const carriedNotes = scenario === 'reordered' ? 'Sample carried note' : '';
  test(
    leaveChart
      ? 'returning to the chart does not resume a Delete after leaving it'
      : blankLot
        ? 'a blank Training Lot field reports an unlisted scanned Lot and offers Delete'
        : `keep a grid scan, clear the wrong Lot, delete it and fill the following dose (${scenario})`,
    { timeout: 90_000 },
    async (t) => {
      const { context, worker, page } = await openExtensionProfile(t);
      await simulateUnlockedWorkstation(worker);
      await worker.evaluate(
        async ({ bundle, notes, carriedNotes }) => {
          await chrome.storage.local.set({
            nvc_bundle_override: bundle,
            nvc_bundle_last_check_at: new Date().toISOString(),
            vaxlink_administered_time_autofill_v1: false,
            vaxlink_reason_autofill_v1: false,
            vaxlink_consent_autofill_v1: false,
            [VaxLinkWorkflow.IMMUNIZATION_NOTES_ENABLED_KEY]: !!(
              notes || carriedNotes
            ),
            [VaxLinkWorkflow.IMMUNIZATION_NOTES_TEXT_KEY]: 'Sample default note'
          });
          await loadNVCBundle();
          bundleLoadPromise = null;
          await loadNVCBundle();
          await recentActivity.manage('setRecentActivity', true);
        },
        { bundle: catalogue(), notes, carriedNotes }
      );
      await context.route('**/*', (route) => {
        if (route.request().url() === url)
          return route.fulfill({
            contentType: 'text/html',
            body: chartPage(reordered)
          });
        if (route.request().url() === new URL('details', url).href) {
          const { action, date, lot, site } = JSON.parse(
            route.request().postData()
          );
          const rejected = action === 'Next' && site === '';
          return route.fulfill({
            contentType: 'text/html',
            body: detailForm(
              rejected ? 'Enter Details' : action,
              date,
              reordered,
              {
                rejectedLot: rejected ? lot : undefined,
                blankLot,
                carriedNotes: action === 'Enter Details' ? carriedNotes : ''
              }
            )
          });
        }
        return route.abort();
      });
      page.on('dialog', (dialog) => dialog.accept());
      await page.goto(url);
      await page.bringToFront();
      const session = await context.newCDPSession(page);
      const storage = () =>
        worker.evaluate(async () => {
          const saved = await chrome.storage.local.get([
            'multiple_inject_queue_v1',
            'vaxlink_skipped_dose_history_v1'
          ]);
          return {
            queue: saved.multiple_inject_queue_v1 || [],
            archived: saved.vaxlink_skipped_dose_history_v1 || []
          };
        });
      const exportDebug = () =>
        worker.evaluate(() => recentActivity.manage('exportRecentActivity'));
      const events = async () => (await exportDebug()).rows;
      const settled = (count) =>
        until(
          'verified fill ' + count,
          async () =>
            (await events()).filter(
              (row) => row.event === 'stop' && row.reason === 'settled'
            ).length === count
        );
      const expiry = await page.evaluate(() => {
        const today = new Date();
        const tomorrow = new Date(today);
        tomorrow.setDate(today.getDate() + 1);
        const localDate = (date) =>
          [date.getFullYear(), date.getMonth() + 1, date.getDate()]
            .map((value) => String(value).padStart(2, '0'))
            .join('-');
        return { today: localDate(today), tomorrow: localDate(tomorrow) };
      });
      const checkExpiryNotice = async (title, lot) => {
        await until(title, async () => {
          const notice = await findChartNode(session, (node) =>
            hasAttribute(node, 'data-vl-notice', 'expiring')
          );
          return (
            notice?.children?.some((child) =>
              child.children?.some((text) => text.nodeValue === title)
            ) &&
            notice.children.some((child) =>
              child.children?.some((text) => text.nodeValue.includes(lot))
            )
          );
        });
        assert.equal(
          await page.getByRole('row').getByText(title, { exact: true }).count(),
          0
        );
      };
      for (const lot of [lots[0], 'SIMDUP', ...lots.slice(1)]) {
        if (scenario === 'ordered' && lot === lots[2]) {
          await worker.evaluate(
            async ({ lot, expiry, agent }) => {
              const key = 'multiple_inject_queue_v1';
              const saved = (await chrome.storage.local.get(key))[key];
              await chrome.storage.local.set({
                [key]: [
                  ...saved,
                  {
                    id: crypto.randomUUID(),
                    lot,
                    generic_name: agent,
                    inventory_expiry: expiry,
                    expiry_flag: 'valid',
                    expiry_days_remaining: 45,
                    remaining_doses: 1
                  }
                ]
              });
            },
            { lot, expiry: expiry.tomorrow, agent: agents[2] }
          );
          await clickNotice(
            page,
            session,
            'aria-label',
            `Use ${agents[2]} · ${lot}`
          );
          await checkExpiryNotice('Expires in 1 day', lot);
          continue;
        }
        const date = lot === lots[0] ? expiry.today : '';
        const expiryAi = date ? '17' + date.slice(2).replaceAll('-', '') : '';
        const result = await worker.evaluate(
          (rawText) =>
            routePhysicalScannerCapture({
              rawText,
              source: 'web-serial'
            }),
          expiryAi + '10' + lot
        );
        assert.ok(result.routed, JSON.stringify(result));
        if (lot === lots[0]) await checkExpiryNotice('Expires today', lot);
        if (lot === 'SIMDUP') {
          await clickNotice(page, session, 'data-keep-repeated-grid', '0');
          await until('duplicate removed', async () =>
            (await storage()).archived.some((row) => row.lot === 'SIMDUP')
          );
        }
      }
      assert.equal(
        await page.locator(`[id="${gridNotesField}"]`).inputValue(),
        notes || (carriedNotes ? 'Sample default note' : '')
      );
      await page
        .getByRole('button', { name: 'Enter Details', exact: true })
        .click();
      await settled(1);
      assert.equal(
        await page.locator(`[id="${detailNotesField}"]`).inputValue(),
        carriedNotes || notes
      );
      const noteEvents = (await events()).filter(
        ({ event }) => event === 'immunization_notes'
      );
      assert.deepEqual(
        [
          ...new Set(
            noteEvents.map(
              ({ mode, stage, result }) => `${mode}/${stage}/${result}`
            )
          )
        ],
        notes || carriedNotes
          ? [
              'multiple/grid/filled',
              'multiple/grid/preserved',
              'multiple/detail/' + (carriedNotes ? 'preserved' : 'filled')
            ]
          : []
      );
      assert.doesNotMatch(
        JSON.stringify(noteEvents),
        /Sample (default|carried) note/
      );
      const lotSelect = page.locator('[id="' + lotField + '_input"]');
      const selectedLot = () =>
        lotSelect.evaluate((el) => el.selectedOptions[0]?.text);
      const lotLabel = () =>
        page.locator('[id="' + lotField + '_label"]').textContent();
      const next = page.getByRole('button', { name: 'Next', exact: true });
      if (reordered) {
        const site = page.locator('[id="' + siteField + '_input"]');
        const submittedLot = await lotSelect.elementHandle();
        const submittedSite = await site.elementHandle();
        const submittedNext = await next.elementHandle();
        const { queue: reserved } = await storage();
        assert.deepEqual(
          reserved.map((row) => row.lot),
          [lots[0], lots[2]]
        );
        assert.ok(reserved.every((row) => row.dose_reservations?.length === 1));

        await next.click();
        await page
          .getByText('Site is a required field', { exact: true })
          .waitFor();
        await until('rejected Next observed on the same step', async () =>
          (await events()).some(
            ({ event, field, step, total }) =>
              event === 'detail_validation' &&
              field === 'site' &&
              step === 1 &&
              total === 3
          )
        );
        // Cross the 10-second navigation deadline before staff correct Site.
        await delay(11_000);

        assert.equal(
          await page.locator('#pageCounterSpan').textContent(),
          '1 of 3 Immunizations'
        );
        assert.equal(page.url(), url);
        for (const control of [submittedLot, submittedSite, submittedNext]) {
          assert.equal(await control.evaluate((el) => el.isConnected), false);
        }
        assert.equal(await selectedLot(), lotText(lots[1]));
        assert.equal(await lotLabel(), lotText(lots[1]));
        assert.equal(await site.inputValue(), '');
        assert.deepEqual((await storage()).queue, reserved);
        assert.equal(
          (await events()).filter(
            (row) =>
              row.event === 'detail_action' &&
              row.action === 'fill' &&
              row.outcome === 'verified'
          ).length,
          1
        );
        await site.press('ArrowDown');
        assert.equal(
          await site.evaluate((el) => el.selectedOptions[0]?.text),
          'Left arm'
        );
      }
      const firstLot = await lotSelect.elementHandle();
      await next.click();
      await page.waitForFunction(() => !!window.installNextDetail);
      await page.evaluate(() => window.installNextDetail());
      assert.equal(
        await page.evaluate(() => window.outgoingLot),
        lotText(reordered ? lots[1] : lots[0])
      );
      if (reordered) {
        await page.waitForFunction(() => !!window.installNextAnchor);
        assert.equal(page.url(), url);
        assert.equal(await firstLot.evaluate((el) => el.isConnected), false);
        await until('Next advanced before the chart anchor', async () =>
          (await events()).some(
            ({ event, action, reason, input }) =>
              event === 'detail_action' &&
              action === 'advance' &&
              reason === 'step_changed' &&
              input.navigation === 'next'
          )
        );
        await page.evaluate(() => window.installNextAnchor());
        await until('Next recognized the chart anchor', async () =>
          (await events()).some(
            ({ event, action, result }) =>
              event === 'multiple_form_action' &&
              action === 'next' &&
              result === 'anchor_hashchange'
          )
        );
      }
      await until('blank Lot', async () => (await selectedLot()) === '');
      assert.equal(await lotLabel(), '');
      const getCleanup = async () => {
        const choices = (await events()).filter(
          (row) =>
            row.event === 'detail_action' &&
            row.action === 'clear' &&
            row.row === (reordered ? 1 : 2) &&
            row.input.step === 2 &&
            row.input.total === 3 &&
            ((row.input.stage === 'lot_cleanup' &&
              row.reason === 'cleanup_conflicting_lot') ||
              (reordered &&
                row.input.stage === 'detail' &&
                row.reason === 'incoming_default_lot'))
        );
        return choices;
      };
      if (!blankLot) {
        const cleanup = await until('recorded Lot cleanup', async () => {
          const choices = await getCleanup();
          return (
            choices.some(({ outcome }) => outcome === 'verified') && choices
          );
        });
        assert.deepEqual(
          cleanup.map(({ outcome }) => outcome),
          [undefined, 'submitted', 'verified']
        );
      }
      if (reordered) {
        await until('Training Lot notice', () =>
          findChartNode(
            session,
            (node) => node.nodeValue === 'Lot not found in Panorama training'
          )
        );
        assert.ok(
          await findChartNode(
            session,
            (node) =>
              node.nodeValue ===
              (blankLot
                ? 'Lot listed in the vaccine catalogue.'
                : 'The lot was cleared.')
          )
        );
        assert.equal(
          await findChartNode(
            session,
            (node) => node.nodeValue === 'Report an autofill issue'
          ),
          undefined
        );
        if (blankLot) {
          assert.equal(await lotSelect.locator('option').count(), 2);
          assert.equal(
            await lotSelect.locator('option').last().textContent(),
            lotText('OTHER')
          );
          assert.equal(
            await findChartNode(
              session,
              (node) => node.nodeValue === 'The lot was cleared.'
            ),
            undefined
          );
          assert.deepEqual(await getCleanup(), []);
        }
      }
      const outgoingLot = await lotSelect.elementHandle();
      await clickNotice(page, session, 'data-delete-detail');
      if (blankLot) {
        const noticeAction = await until(
          'Training notice Delete result',
          async () =>
            (await events()).find(
              ({ event, action, result, step }) =>
                event === 'detail_notice_action' &&
                action === 'delete' &&
                result !== 'selected' &&
                step === 2
            )
        );
        assert.equal(noticeAction.result, 'submitted');
      }
      await page.waitForFunction(() => !!window.installDetailLot);
      const installDetailLot = async () => {
        await page.evaluate(() => window.installDetailLot());
        await until('outgoing Lot replaced', () =>
          outgoingLot.evaluate((el) => !el.isConnected)
        );
      };
      await until('Delete waiting for a replacement Lot', async () =>
        (await events()).some(
          (row) =>
            row.event === 'detail_action' &&
            row.action === 'wait' &&
            row.reason === 'outgoing_surface' &&
            row.input.navigation === 'delete'
        )
      );
      assert.equal(await outgoingLot.evaluate((el) => el.isConnected), true);
      assert.equal(await selectedLot(), '');
      assert.equal(await lotLabel(), '');
      assert.equal(await lotSelect.locator('option').count(), 7);
      const skippedLot = reordered ? lots[0] : lots[1];
      const pending = await storage();
      assert.deepEqual(
        pending.queue.map((row) => row.lot),
        [skippedLot, lots[2]]
      );
      assert.deepEqual(
        pending.archived.map((row) => row.lot),
        ['SIMDUP']
      );

      if (leaveChart) {
        const originalUrl = page.url();
        await page.evaluate(() => {
          history.pushState({}, '', '?chart=other');
          document.getElementById('pageCounterSpan').append(' ');
        });
        await until('both unused scans released', async () => {
          const { queue } = await storage();
          return (
            queue.length === 2 &&
            queue.every((row) => !row.dose_reservations?.length)
          );
        });
        await page.goBack();
        assert.equal(page.url(), originalUrl);
        await installDetailLot();
        assert.equal(await selectedLot(), '');
        assert.equal(await lotLabel(), '');
        const { queue, archived } = await storage();
        assert.deepEqual(
          queue.map((row) => row.lot),
          lots.slice(1)
        );
        assert.deepEqual(
          archived.map((row) => row.lot),
          ['SIMDUP']
        );
        const debug = await until('recorded stop on chart change', async () => {
          const exported = await exportDebug();
          return (
            exported.rows.some(
              (row) =>
                row.event === 'detail_action' &&
                row.input.navigation === 'delete' &&
                row.action === 'stop' &&
                row.reason === 'chart_url_changed'
            ) && exported
          );
        });
        const steps = replayVisit(debug, 1);
        assert.ok(
          !steps.some(
            ({ input, recorded }) =>
              (input.navigation === 'delete' &&
                recorded.action === 'advance') ||
              recorded.action === 'archive'
          )
        );
        return;
      }

      await installDetailLot();
      await settled(2);
      assert.equal(await selectedLot(), lotText(lots[2]));
      assert.equal(await lotLabel(), lotText(lots[2]));
      // The last two entries display the same Lot and have distinct stock values.
      assert.equal(await lotSelect.inputValue(), 'v4');
      assert.ok(
        await findChartNode(session, (node) =>
          hasAttribute(node, 'data-vl-notice', 'duplicate_lot')
        )
      );
      const { queue, archived } = await storage();
      assert.equal(queue.length, 0);
      await until('HUD showing no remaining scans', () =>
        findChartNode(
          session,
          (node) =>
            hasAttribute(node, 'class', 'vl-hud-count') &&
            node.children?.some((child) => child.nodeValue === '0')
        )
      );

      assert.deepEqual(archived.map((row) => row.lot).sort(), [
        skippedLot,
        'SIMDUP'
      ]);
      await until('recorded archive commit', async () =>
        (await events()).some(
          (row) =>
            row.event === 'detail_action' &&
            row.action === 'archive' &&
            row.reason === 'delete_confirmed' &&
            row.outcome === 'committed'
        )
      );
      const debug = await exportDebug();
      const steps = replayVisit(debug, 2);
      assert.deepEqual(
        debug.rows
          .filter((event) => event.expiryNoticeShown)
          .map((event) => event.row),
        reordered ? [1] : [1, 3]
      );
      if (reordered) {
        assert.deepEqual(
          steps
            .filter(
              ({ recorded, outcome }) =>
                recorded.action === 'fill' && outcome === 'verified'
            )
            .map(({ input }) => [input.step, input.total]),
          [
            [1, 3],
            [2, 2]
          ]
        );
        assert.equal(
          debug.rows.filter((row) => row.event === 'tray_use').length,
          0
        );
      }
      const waiting = steps.find(
        ({ input, recorded }) =>
          input.navigation === 'delete' &&
          recorded.reason === 'outgoing_surface'
      );
      const advanced = steps.find(
        ({ input, recorded }) =>
          input.navigation === 'delete' && recorded.reason === 'step_changed'
      );
      assert.ok(
        waiting && advanced && waiting.sequence < advanced.sequence,
        'Delete must wait for the Lot replacement before advancing'
      );
      assert.deepEqual(advanced.input, { ...waiting.input, replacement: true });
      assert.ok(
        steps.some(
          ({ sequence, recorded, outcome }) =>
            sequence > advanced.sequence &&
            recorded.action === 'fill' &&
            outcome === 'verified'
        )
      );
      assert.deepEqual(
        debug.rows
          .filter((row) => row.event === 'tray_mutation')
          .map(({ action, source, result }) => [action, source, result])
          .sort(),
        [
          ['archive', 'detail', 'archived'],
          ['archive', 'grid', 'archived'],
          ['consume', 'verified_fill', 'removed'],
          ['consume', 'verified_fill', 'removed']
        ]
      );
      if (!reordered) await checkReplayViewer(context, debug, steps.length);
    }
  );
}
