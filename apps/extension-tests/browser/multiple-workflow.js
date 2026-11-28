import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  agents,
  lots,
  chartPage,
  detailForm,
  lotField
} from './multiple-chart.js';

const url =
  'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/workflow';
const extension =
  process.env.VAXLINK_EXTENSION_DIR ||
  fileURLToPath(new URL('../../extension', import.meta.url));

async function until(description, read) {
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await delay(50);
  }
  throw Error('Timed out waiting for ' + description);
}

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
        node.nodeName === 'BUTTON' && hasAttribute(node, attribute, value)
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
    (display, i) => ({ display, code: 'vaccine-' + i })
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

for (const scenario of ['ordered', 'reordered', 'leave chart']) {
  const leaveChart = scenario === 'leave chart';
  const reordered = scenario === 'reordered';
  test(
    leaveChart
      ? 'changing charts during Next leaves the incoming detail untouched'
      : `keep a grid scan, clear the wrong Lot, delete it and fill the following dose (${scenario})`,
    { timeout: 90_000 },
    async (t) => {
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
      await worker.evaluate(async (bundle) => {
        // This visit takes place at an unlocked workstation. A background CI
        // machine may be locked even while its chart tab has browser focus.
        chrome.idle.queryState = (_seconds, reply) => reply('active');
        lastScannerIdleState = 'active';
        await updateScannerLockState('active');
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
      await context.route('**/*', (route) => {
        if (route.request().url() === url)
          return route.fulfill({ contentType: 'text/html', body: chartPage() });
        if (route.request().url() === new URL('details', url).href) {
          const { action, date } = JSON.parse(route.request().postData());
          return route.fulfill({
            contentType: 'text/html',
            body: detailForm(action, date, reordered)
          });
        }
        return route.abort();
      });
      const page = context.pages()[0];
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
      const events = () =>
        worker.evaluate(
          async () => (await recentActivity.manage('exportRecentActivity')).rows
        );
      const settled = (count) =>
        until(
          'verified fill ' + count,
          async () =>
            (await events()).filter(
              (row) => row.event === 'stop' && row.reason === 'settled'
            ).length === count
        );
      for (const lot of [lots[0], 'SIMDUP', ...lots.slice(1)]) {
        const result = await worker.evaluate(
          (lot) =>
            routePhysicalScannerCapture({
              rawText: '10' + lot,
              source: 'web-serial'
            }),
          lot
        );
        assert.ok(result.routed, JSON.stringify(result));
        if (lot === 'SIMDUP') {
          await clickNotice(page, session, 'data-keep-repeated-grid', '0');
          await until('duplicate removed', async () =>
            (await storage()).archived.some((row) => row.lot === 'SIMDUP')
          );
        }
      }
      await page
        .getByRole('button', { name: 'Enter Details', exact: true })
        .click();
      await settled(1);
      await page.getByRole('button', { name: 'Next', exact: true }).click();
      await page.waitForFunction(() => !!window.installNextDetail);
      if (leaveChart)
        await page.evaluate(() => history.pushState({}, '', '?chart=other'));
      await page.evaluate(() => window.installNextDetail());
      assert.equal(
        await page.evaluate(() => window.outgoingLot),
        reordered ? lots[1] : lots[0]
      );
      const selectedLot = () =>
        page
          .locator('[id="' + lotField + '_input"]')
          .evaluate((el) => el.selectedOptions[0]?.text);
      if (leaveChart) {
        await until('both unused scans released', async () => {
          const { queue } = await storage();
          return (
            queue.length === 2 &&
            queue.every((row) => !row.dose_reservations?.length)
          );
        });
        assert.equal(await selectedLot(), 'OTHER');
        return;
      }
      await until(
        'wrong Lot cleared',
        async () => (await selectedLot()) === 'Select'
      );
      assert.equal(
        await page.locator('[id="' + lotField + '_label"]').textContent(),
        'Select'
      );
      await clickNotice(page, session, 'data-delete-detail');
      await settled(2);
      assert.equal(await selectedLot(), lots[2]);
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
        reordered ? 'SIMAA' : 'SIMBB',
        'SIMDUP'
      ]);
      assert.deepEqual(
        (await events())
          .filter((row) => row.event === 'tray_mutation')
          .map((row) => [row.action, row.source]),
        [
          ['archive', 'grid'],
          ['consume', 'verified_fill'],
          ['archive', 'detail'],
          ['consume', 'verified_fill']
        ]
      );
    }
  );
}
