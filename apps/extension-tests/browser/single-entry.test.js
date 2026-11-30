import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';
import { makeTestNvcBundle } from '../helpers/clinic-sim.js';
import { lotField } from './multiple-chart.js';

const url =
  'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/single';
const lot = 'SINGLETRAINING';

function operateChart() {
  const agent = document.querySelector('select[id*="agentiterm"]');
  const date = document.querySelector('input[id$="dateInput_input"]');
  const time = document.querySelector('input[id$="timeInput:timeInput"]');
  const originalLot = document.querySelector('#lot-widget select');
  window.fieldChanges = [];
  document.addEventListener('change', ({ target }) => {
    if (target === agent) {
      window.fieldChanges.push('agent:' + target.value);
      if (target.value !== 'mmr') return;

      date.disabled = true;
      // Both Lot lists offer the same value. Selecting it on the outgoing list is still wrong.
      window.refreshLot = () => {
        originalLot.replaceWith(originalLot.cloneNode(true));
      };
    } else if (target.matches('#lot-widget select') && target.value) {
      window.fieldChanges.push(target === originalLot ? 'old lot' : 'lot');
      target.nextElementSibling.textContent = target.selectedOptions[0].text;
      window.enableAdministrationFields = () => {
        date.disabled = false;
        time.disabled = false;
      };
    } else if (target === date) {
      window.fieldChanges.push('date');
    } else if (target === time) {
      window.fieldChanges.push('time');
    }
  });
}

function chartPage() {
  return `<!doctype html>
    <form>
      <h1>Add Provider Recorded</h1>
      <label>Agent <select id="immsDetailssection_recordImms_agentiterm:selectOneMenu_input">
        <option value="">Select</option><option value="mmr">[MMR] Sample Agent</option>
        <option value="staff">Staff-selected Agent</option>
      </select></label>
      <div id="lot-widget">
        <div class="ui-selectonemenu" id="${lotField}">
          <select id="${lotField}_input"><option value="">Select</option>
            <option value="sample">${lot} - Exp. 2099/12/31</option>
          </select>
          <label id="${lotField}_label">Select</label>
        </div>
      </div>
      <label>Date <input id="immsDetailssection_dateAdministedDate:dateInput_input"></label>
      <label>Time <input id="immsDetailssection_dateAdministedDate:timeInput:timeInput" disabled></label>
    </form>
    <script>(${operateChart})()</script>`;
}

test(
  'a Single scan selects the mapped Agent, waits for the new Lot control and verifies the deferred fields',
  { timeout: 25_000 },
  async (t) => {
    const { context, worker, page } = await openExtensionProfile(t);
    const bundle = makeTestNvcBundle(lot);
    bundle.entry[0].resource.compose.include[0].concept[0].display =
      'Fictional measles mumps rubella vaccine';
    await page.route(url, (route) =>
      route.fulfill({ contentType: 'text/html', body: chartPage() })
    );
    await worker.evaluate(async (bundle) => {
      chrome.idle.queryState = (_seconds, reply) => reply('active');
      lastScannerIdleState = 'active';
      await updateScannerLockState('active');
      await chrome.storage.local.set({
        nvc_bundle_override: bundle,
        nvc_bundle_last_check_at: new Date().toISOString()
      });
      await loadNVCBundle();
      bundleLoadPromise = null;
      await loadNVCBundle();
    }, bundle);
    await page.goto(url);
    await page.bringToFront();
    const scan = (lot) =>
      worker.evaluate(async (lot) => {
        let route;
        const result = await routePhysicalScannerCapture(
          { rawText: '10' + lot, source: 'web-serial' },
          (observed) => {
            route = observed;
          }
        );
        return { result, route };
      }, lot);
    const { result, route } = await scan(lot);
    assert.equal(route.form, 'provider_single');
    assert.equal(result.routed, true, JSON.stringify(result));
    assert.equal(result.response.pending, true);

    const changes = () => page.evaluate(() => window.fieldChanges);
    await page.waitForFunction(() => !!window.refreshLot, null, {
      timeout: 8000
    });
    assert.deepEqual(await changes(), ['agent:mmr']);
    assert.equal(await page.locator('#lot-widget select').inputValue(), '');
    await page.evaluate(() => window.refreshLot());
    await page.waitForFunction(() => !!window.enableAdministrationFields);
    assert.deepEqual(await changes(), ['agent:mmr', 'lot']);
    assert.equal(await page.getByLabel('Date').inputValue(), '');
    assert.equal(await page.getByLabel('Time').inputValue(), '');
    const held = () => worker.evaluate(() => getHeldScannerScans());
    assert.equal((await held())[0].reviewState, 'checking_chart');
    await page.evaluate(() => window.enableAdministrationFields());
    await page.waitForFunction(() => window.fieldChanges.length === 4);
    assert.deepEqual(await changes(), ['agent:mmr', 'lot', 'date', 'time']);
    assert.match(
      await page.getByLabel('Date').inputValue(),
      /^\d{4}\/\d{2}\/\d{2}$/
    );
    assert.match(await page.getByLabel('Time').inputValue(), /^\d{2}:\d{2}$/);
    await worker.evaluate(
      (lot) =>
        new Promise((resolve) => {
          async function check() {
            if ((await getRecentChartLots()).some((row) => row.lot === lot)) {
              chrome.storage.onChanged.removeListener(check);
              resolve();
            }
          }
          chrome.storage.onChanged.addListener(check);
          void check();
        }),
      lot
    );
    assert.deepEqual(await held(), []);

    await page.reload();
    await page.getByLabel('Agent').selectOption('staff');
    const blocked = await scan('OTHERTRAINING');
    assert.equal(blocked.route.formBlockedBy, 'already_has_vaccine');
    assert.equal(blocked.result.queuedToWorkflow, true);
    assert.equal(await page.getByLabel('Agent').inputValue(), 'staff');
    assert.deepEqual(await changes(), ['agent:staff']);

    // A missing lot on a blank Single form is held. Its report must survive
    // opening the popup alongside a different miss already saved to the tray.
    await page.reload();
    const missing = await scan('HELDTRAINING');
    assert.equal(missing.route.formReady, true);
    assert.equal((await held())[0]?.reviewState, 'unknown_agent');
    assert.deepEqual(await changes(), []);
    const popup = await context.newPage();
    popup.setDefaultTimeout(5000);
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.locator('#continueWithoutScannerBtn').click();
    await popup.locator('#heldScannerScanCount').click();
    const review = popup.locator('#heldScannerScans');
    const report = review.getByRole('link', { name: 'Draft catalogue report' });
    const draft = new URL(await report.getAttribute('href'));
    assert.match(draft.searchParams.get('body'), /Lot number: HELDTRAINING/);
    await review
      .getByRole('button', { name: /Dismiss catalogue notice/ })
      .click();
    await report.waitFor({ state: 'detached' });
    assert.equal((await held()).length, 1);
    const trayReport = popup
      .locator('#multipleModeSection')
      .getByRole('link', { name: 'Draft catalogue report' });
    const otherDraft = new URL(await trayReport.getAttribute('href'));
    assert.match(
      otherDraft.searchParams.get('body'),
      /Lot number: OTHERTRAINING/
    );
  }
);
