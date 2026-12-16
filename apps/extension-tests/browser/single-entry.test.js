import assert from 'node:assert/strict';
import test from 'node:test';
import {
  openExtensionProfile,
  simulateUnlockedWorkstation,
  until
} from './extension.js';
import { addTestGtin, makeTestNvcBundle } from '../helpers/clinic-sim.js';
import {
  clientHeader,
  detailNotesField,
  lotField,
  siteField
} from './multiple-chart.js';

const url =
  'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/single';
const lot = 'SINGLETRAINING';
const holdingPointName =
  'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:addimmsdetails_vaccDetailssection1_holdingPointName:selectOneMenu';
const holdingPointLocation =
  'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:addimmsdetails_vaccDetailssection1_holdingPointLocation:selectOneMenu';

function operateChart(wrongLotWidget) {
  const agent = document.querySelector('select[id*="agentiterm"]');
  const date = document.querySelector('input[id$="dateInput_input"]');
  const time = document.querySelector('input[id$="timeInput:timeInput"]');
  const originalLot = document.querySelector('#lot-widget select');
  window.fieldChanges = [];
  document.addEventListener('change', ({ target }) => {
    if (target === agent) {
      window.fieldChanges.push('agent:' + target.value);
      if (wrongLotWidget) {
        if (target.value === 'mmr') {
          const options = agent.innerHTML;
          window.refreshLot = () => {
            document.querySelector('#lot-widget').innerHTML = wrongLotWidget;
            agent.querySelector('option[value=""]').remove();
            window.restoreAgentOptions = () => {
              agent.innerHTML = options;
              agent.value = 'mmr';
            };
          };
        } else if (!target.value) {
          document.querySelector('#lot-widget').replaceChildren();
        }
        return;
      }
      if (target.value !== 'mmr') return;

      date.disabled = true;
      // Both Lot lists offer the same value. Selecting it on the outgoing list is still wrong.
      window.refreshLot = () => {
        originalLot.replaceWith(originalLot.cloneNode(true));
      };
    } else if (target.matches('#lot-widget select') && wrongLotWidget) {
      window.fieldChanges.push('lot:' + target.value);
      window.restoreAgentOptions();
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

function chartPage({
  nonProvider = false,
  delayedConsent = false,
  missingLot = false,
  listedLotUnavailable = false,
  duplicateLot = false,
  holdingPoint = false,
  holdingPointAlternative = false
} = {}) {
  const lotWidget = (option, label) => `
    <div class="ui-selectonemenu" id="${lotField}">
      <select id="${lotField}_input"><option value="">Select</option>
        ${option}
      </select>
      <label id="${lotField}_label">${label}</label>
    </div>`;
  const lotLabel = `${lot} - Exp. 2099/12/31`;
  const availableLots = [
    duplicateLot ? '<option value="unrelated">SAMPLE-OTHER</option>' : '',
    `<option value="sample" ${listedLotUnavailable ? 'disabled' : ''}>${lotLabel}</option>`,
    duplicateLot
      ? `<option value="another-stock-row">${lotLabel}</option>`
      : '',
    listedLotUnavailable
      ? '<option value="different">SAMPLE-OTHER</option>'
      : ''
  ].join('');
  const wrongLotWidget = missingLot
    ? lotWidget('<option value="wrong" selected>MA7115</option>', 'MA7115')
    : '';
  return `<!doctype html>
    <form>
      ${nonProvider ? '<h1>Add Immunization</h1><div>Immunization Type: Non-Provider Recorded</div>' : '<h1>Add Provider Recorded</h1>'}
      <label>Agent <select id="immsDetailssection_recordImms_agentiterm:selectOneMenu_input">
        <option value="">Select</option><option value="mmr">[MMR] Sample Agent</option>
        <option value="staff">Staff-selected Agent</option>
      </select></label>
      <div id="lot-widget">
        ${missingLot ? '' : lotWidget(availableLots, 'Select')}
      </div>
      ${holdingPointAlternative ? `<input type="radio" id="${lotField}:fundedRadio:selectOneRadio:0" value="PUBLICLY_FUNDED">` : ''}
      ${
        holdingPoint
          ? `<span>Holding Point Name</span>
        <div class="ui-selectonemenu" id="${holdingPointName}">
          <select id="${holdingPointName}_input"><option>Sample office</option></select>
        </div>
        <span>Holding Point Location</span>
        <div class="ui-selectonemenu" id="${holdingPointLocation}">
          <input id="${holdingPointLocation}_focus" type="text" role="combobox"
            aria-label="Holding Point Location" aria-owns="${holdingPointLocation}_items" readonly>
          <select id="${holdingPointLocation}_input" hidden>
            <option value="original">Original</option>
            <option value="refreshed">Refreshed</option>
            <option value="settled">Settled</option>
            <option value="empty">Empty</option>
          </select>
        </div>`
          : ''
      }
      <label>Date <input id="immsDetailssection_dateAdministedDate:dateInput_input"></label>
      <label>Time <input id="immsDetailssection_dateAdministedDate:timeInput:timeInput" disabled></label>
      <label>Comments: <textarea id="${detailNotesField}" maxlength="4000"></textarea></label>
      ${
        holdingPoint
          ? `<label>Site <select id="${siteField}_input">
        <option value="">Select</option><option value="left">Left arm</option>
      </select></label>`
          : ''
      }
      ${
        delayedConsent
          ? `<span id="immsDetailssection_consentReadinessText"></span>
        <label><span id="immsDetailssection_createImms_consentReadinessReason_label_requiredIndicator">*</span>
          Consent <select id="consentReadinessReasonSelect:iTermSelectOneMenu_input" disabled>
            <option value="">Select</option><option value="obtained">Consent obtained</option>
          </select></label>`
          : ''
      }
    </form>
    ${
      holdingPoint
        ? `<div class="ui-selectonemenu-panel" id="${holdingPointLocation}_panel" hidden>
      <ul id="${holdingPointLocation}_items" role="listbox">
        <li role="option" class="ui-selectonemenu-item">Change location</li>
      </ul>
    </div>`
        : ''
    }
    ${
      holdingPointAlternative
        ? `<div class="ui-selectonemenu-panel" id="${lotField}_panel" hidden>
      <ul role="listbox" id="${lotField}_items">
        <li class="ui-selectonemenu-item" role="option">Another Lot</li>
      </ul>
    </div>`
        : ''
    }
    <script>(${operateChart})(${JSON.stringify(wrongLotWidget)})
      const holding = document.getElementById('${holdingPointLocation}_input');
      const holdingPanel = document.getElementById('${holdingPointLocation}_panel');
      const lotPanel = document.getElementById('${lotField}_panel');
      lotPanel?.addEventListener('click', () => {
        window.manualProductRefreshStarted = true;
      });
      document.getElementById('${holdingPointLocation}_focus')?.addEventListener('click', () => {
        holdingPanel.hidden = false;
      });
      holdingPanel?.addEventListener('click', () => {
        holdingPanel.hidden = true;
        if (lotPanel) holding.value = 'empty';
        else ++holding.selectedIndex;
        holding.dispatchEvent(new Event('change', { bubbles: true }));
        const previous = document.getElementById('${lotField}_input');
        previous.selectedIndex = 0;
        previous.nextElementSibling.textContent = 'Select';
        previous.addEventListener('change', () => { window.usedOldLotList = true; });
        setTimeout(() => {
          const updated = previous.cloneNode(true);
          if (lotPanel) {
            updated.options[1].value = 'other';
            updated.options[1].text = 'Another Lot';
            lotPanel.hidden = false;
          } else if (holding.value === 'empty') updated.options[1].remove();
          else updated.options[1].value = 'sample-at-' + holding.value;
          updated.selectedIndex = 0;
          previous.replaceWith(updated);
          updated.nextElementSibling.textContent = updated.options[updated.selectedIndex].text;
          window.holdingPointRefreshed = holding.value;
        }, 700);
      });
    </script>`;
}

const fictionalPackage = '00012345600012';

async function prepareScanner(worker, lot, { withGtin, unmapped } = {}) {
  const bundle = makeTestNvcBundle(lot);
  const product = bundle.entry[0].resource.compose.include[0].concept[0];
  product.display = unmapped
    ? 'Staff-selected Agent'
    : 'Fictional measles mumps rubella vaccine';
  if (withGtin) {
    if (!unmapped)
      product.extension = [
        {
          url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
          valueCodeableConcept: {
            coding: [
              {
                code: '871831003',
                display: '[MMR] Measles, mumps and rubella vaccine'
              }
            ]
          }
        }
      ];
    addTestGtin(bundle, product, fictionalPackage, '00000001');
  }
  await simulateUnlockedWorkstation(worker);
  await worker.evaluate(async (bundle) => {
    await chrome.storage.local.set({
      nvc_bundle_override: bundle,
      nvc_bundle_last_check_at: new Date().toISOString()
    });
    await loadNVCBundle();
    bundleLoadPromise = null;
    await loadNVCBundle();
  }, bundle);
}

function scan(worker, lot, gtin = '') {
  return worker.evaluate(
    async (rawText) => {
      let route;
      const result = await routePhysicalScannerCapture(
        { rawText, source: 'web-serial' },
        (observed) => (route = observed)
      );
      return { result, route };
    },
    (gtin && '01' + gtin) + '10' + lot
  );
}

function waitForRecentChartLot(worker, lot) {
  return until(
    `verified Single lot ${lot}`,
    () =>
      worker.evaluate(
        async (lot) =>
          (await getRecentChartLots()).some((row) => row.lot === lot),
        lot
      ),
    6000
  );
}

test('Single fills the configured notes after the current Lot is selected', async (t) => {
  const { page, worker } = await openExtensionProfile(t);
  const notes = 'Sample default note\nSecond line';
  await prepareScanner(worker, lot, { withGtin: true });
  await worker.evaluate(
    (notes) =>
      chrome.storage.local.set({
        vaxlink_administered_date_autofill_v1: false,
        vaxlink_administered_time_autofill_v1: false,
        vaxlink_reason_autofill_v1: false,
        vaxlink_consent_autofill_v1: false,
        [VaxLinkWorkflow.IMMUNIZATION_NOTES_ENABLED_KEY]: true,
        [VaxLinkWorkflow.IMMUNIZATION_NOTES_TEXT_KEY]: notes
      }),
    notes
  );
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage() })
  );
  await page.goto(url);
  await page.bringToFront();
  const { result } = await scan(worker, lot, fictionalPackage);
  assert.equal(result.routed, true, JSON.stringify(result));
  await page.waitForFunction(() => !!window.refreshLot);
  const field = page.locator(`[id="${detailNotesField}"]`);
  assert.equal(await field.inputValue(), '');
  await page.evaluate(() => window.refreshLot());
  await waitForRecentChartLot(worker, lot);
  assert.equal(await field.inputValue(), notes);
});

async function chartNotice(session, name, value) {
  const { root } = await session.send('DOM.getDocument', {
    depth: -1,
    pierce: true
  });
  function find(node) {
    const index = node.attributes?.indexOf(name) ?? -1;
    if (
      index >= 0 &&
      (value === undefined || node.attributes[index + 1] === value)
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

test('Single identifies a Lot that remains listed but disabled after the Agent refresh', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  await prepareScanner(worker, lot, { withGtin: true });
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage({ listedLotUnavailable: true })
    })
  );
  await page.goto(url);
  await page.bringToFront();
  assert.equal((await scan(worker, lot, fictionalPackage)).result.routed, true);
  await page.waitForFunction(() => !!window.refreshLot);
  await page.evaluate(() => window.refreshLot());
  const session = await context.newCDPSession(page);
  await until('listed Lot instruction', async () =>
    (
      JSON.stringify(
        await chartNotice(session, 'data-vl-notice', 'autofill_review')
      ) ?? ''
    ).includes('Select it in Panorama and check the selection.')
  );
  assert.equal(await page.locator(`[id="${lotField}_input"]`).inputValue(), '');
  assert.equal(
    await page.locator('select[id*="agentiterm"]').inputValue(),
    'mmr'
  );
});

async function clickChartButton(
  page,
  session,
  label,
  attribute = 'aria-label'
) {
  await until(`visible ${label} button`, async () => {
    const node = await chartNotice(session, attribute, label);
    if (!node) return false;
    try {
      const { model } = await session.send('DOM.getBoxModel', {
        backendNodeId: node.backendNodeId
      });
      const [left, top, , , right, bottom] = model.content;
      await page.mouse.click((left + right) / 2, (top + bottom) / 2);
      return true;
    } catch {
      return false;
    }
  });
}

async function seedSingleTrayDose(worker) {
  await worker.evaluate(
    (lot) =>
      chrome.storage.local.set({
        [MULTIPLE_INJECT_QUEUE_KEY]: [
          {
            id: 'sample-tray-dose',
            lot,
            generic_name: 'Fictional measles mumps rubella vaccine',
            remaining_doses: 1
          }
        ]
      }),
    lot
  );
}

for (const nonProvider of [false, true]) {
  for (const fromTray of [false, true]) {
    const duplicateLot = nonProvider && fromTray;
    test(`Single ${nonProvider ? 'Non-Provider' : 'Provider'} verifies Agent, Lot, Date and Time after ${fromTray ? 'tray Use' : 'a direct scan'}${duplicateLot ? ' with duplicate lots' : ''}`, async (t) => {
      const { context, page, worker } = await openExtensionProfile(t);
      await prepareScanner(worker, lot, { withGtin: true });
      if (fromTray) await seedSingleTrayDose(worker);
      await page.route(url, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: chartPage({ nonProvider, duplicateLot })
        })
      );
      await page.goto(url);
      await page.bringToFront();
      const session = await context.newCDPSession(page);
      if (fromTray) {
        await clickChartButton(
          page,
          session,
          `Use Fictional measles mumps rubella vaccine · ${lot}`
        );
      } else {
        const retail = await worker.evaluate(
          (rawText) =>
            routePhysicalScannerCapture({ rawText, source: 'web-serial' }),
          fictionalPackage
        );
        assert.equal(
          retail.response?.status,
          'missing_lot',
          JSON.stringify(retail)
        );
        await until('package barcode instruction', async () =>
          (
            JSON.stringify(
              await chartNotice(session, 'data-vl-notice', 'barcode_feedback')
            ) ?? ''
          ).includes('Scan the 2D package barcode with the lot number.')
        );
        assert.deepEqual(await page.evaluate(() => window.fieldChanges), []);
        const { result } = await scan(worker, lot, fictionalPackage);
        assert.equal(result.routed, true, JSON.stringify(result));
      }
      await page.waitForFunction(() => !!window.refreshLot);
      await page.evaluate(() => window.refreshLot());
      await page.waitForFunction(() => !!window.enableAdministrationFields);
      assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
        'agent:mmr',
        'lot'
      ]);
      await page.evaluate(() => window.enableAdministrationFields());
      await until('verified Single field notice', async () =>
        (
          JSON.stringify(
            await chartNotice(session, 'data-vl-notice', 'scan_feedback')
          ) ?? ''
        ).includes('Autofill complete. Review and save in Panorama.')
      );
      assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
        'agent:mmr',
        'lot',
        'date',
        'time'
      ]);
      assert.equal(
        await page.locator('#lot-widget select').inputValue(),
        'sample'
      );
      if (duplicateLot) {
        const warning = await chartNotice(
          session,
          'data-vl-notice',
          'duplicate_lot'
        );
        const notice = JSON.stringify(warning) || '';
        assert.match(notice, /first/i);
        assert.match(notice, /2099-12-31/);
        assert.doesNotMatch(notice, /before saving/);
        assert.equal(
          await page
            .locator('#lot-widget select')
            .evaluate((select) => select.selectedIndex),
          2
        );
      }
    });
  }
}

test('Single warns when the chart fields fill but VaxLink cannot confirm the scan', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  await prepareScanner(worker, lot, { withGtin: true });
  await worker.evaluate(() => {
    const write = setStorage;
    setStorage = (values) =>
      values[PENDING_SCAN_INBOX_KEY]?.length === 0
        ? Promise.reject(new Error('Could not confirm the scan'))
        : write(values);
  });
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage() })
  );
  await page.goto(url);
  await page.bringToFront();
  const session = await context.newCDPSession(page);
  assert.equal((await scan(worker, lot, fictionalPackage)).result.routed, true);
  await page.waitForFunction(() => !!window.refreshLot);
  await page.evaluate(() => window.refreshLot());
  await page.waitForFunction(() => !!window.enableAdministrationFields);
  await page.evaluate(() => window.enableAdministrationFields());
  await until(
    'review instructions when verification did not complete',
    async () =>
      (
        JSON.stringify(
          await chartNotice(session, 'data-vl-notice', 'entry_warning')
        ) ?? ''
      ).includes(
        'Review the open form in Panorama and check Recent Scans before scanning again.'
      )
  );
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
    'agent:mmr',
    'lot',
    'date',
    'time'
  ]);
  assert.equal(
    await chartNotice(session, 'data-vl-notice', 'scan_feedback'),
    undefined
  );
  assert.deepEqual(
    await worker.evaluate(async () =>
      (await getHeldScannerScans()).map((scan) => scan.reviewState)
    ),
    ['checking_chart']
  );
});

test('Single keeps a dose available for explicit Use after clearing an unavailable lot', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  await prepareScanner(worker, lot, { withGtin: true });
  await seedSingleTrayDose(worker);
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage({ missingLot: true })
    })
  );
  await page.goto(url);
  await page.bringToFront();
  const session = await context.newCDPSession(page);
  const use = `Use Fictional measles mumps rubella vaccine · ${lot}`;
  await clickChartButton(page, session, use);
  await page.waitForFunction(() => !!window.refreshLot);
  await page.evaluate(() => window.refreshLot());
  await until('confirmed cleanup', async () =>
    JSON.stringify(
      await chartNotice(session, 'data-vl-notice', 'autofill_review')
    )?.includes('The dose remains in your tray.')
  );
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
    'agent:mmr',
    'lot:',
    'agent:'
  ]);
  assert.equal(
    await chartNotice(session, 'data-vl-notice', 'dose_review'),
    undefined
  );
  await clickChartButton(page, session, use);
  await page.waitForFunction(() => window.fieldChanges[3] === 'agent:mmr');
});

test('Single offers Keep and Remove directly when the listed lot could not be selected', async (t) => {
  const { context, page, worker } = await openExtensionProfile(t);
  await prepareScanner(worker, lot, { withGtin: true });
  await seedSingleTrayDose(worker);
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage({ listedLotUnavailable: true })
    })
  );
  await page.goto(url);
  await page.bringToFront();
  const session = await context.newCDPSession(page);
  await clickChartButton(
    page,
    session,
    `Use Fictional measles mumps rubella vaccine · ${lot}`
  );
  await page.waitForFunction(() => !!window.refreshLot);
  await page.evaluate(() => window.refreshLot());
  await until('partial fill instructions', async () => {
    const notice =
      JSON.stringify(
        await chartNotice(session, 'data-vl-notice', 'autofill_review')
      ) ?? '';
    return (
      !notice.includes('Finish the open form') &&
      notice.includes('Lot is listed.')
    );
  });
  await until('reservation awaits review', () =>
    worker.evaluate(async () => {
      const rows = (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
        MULTIPLE_INJECT_QUEUE_KEY
      ];
      return (
        rows?.[0]?.remaining_doses === 1 &&
        rows[0].dose_reservations?.[0]?.review === true
      );
    })
  );
  const question = await until('dose question', () =>
    chartNotice(session, 'data-vl-notice', 'dose_review')
  );
  assert.match(JSON.stringify(question), /Yes, remove one from tray/);
  await clickChartButton(page, session, 'false', 'data-used');
  await until('Keep releases the dose', () =>
    worker.evaluate(async () => {
      const [row] = (await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY))[
        MULTIPLE_INJECT_QUEUE_KEY
      ];
      return row?.remaining_doses === 1 && !row.dose_reservations;
    })
  );
});

async function openHoldingPointChart(t, holdingPointAlternative = false) {
  const { context, worker, page } = await openExtensionProfile(t);
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage({ holdingPoint: true, holdingPointAlternative })
    })
  );
  await prepareScanner(worker, lot, { withGtin: true });
  await worker.evaluate(() => recentActivity.manage('setRecentActivity', true));
  await page.goto(url);
  await page.bringToFront();
  const { result } = await scan(worker, lot, fictionalPackage);
  assert.equal(result.routed, true, JSON.stringify(result));
  await page.waitForFunction(() => !!window.refreshLot);
  await page.evaluate(() => window.refreshLot());
  await page.waitForFunction(() => !!window.enableAdministrationFields);
  return { context, worker, page };
}

test('Holding Point Location uses the refreshed Lot menu and reports an unavailable scanned Lot', async (t) => {
  const { context, worker, page } = await openHoldingPointChart(t);
  const holding = page.getByRole('combobox', {
    name: 'Holding Point Location'
  });
  const lotSelect = page.locator('#lot-widget select');
  async function chooseHoldingPoint(point, expectedLot) {
    await holding.click();
    await page.getByRole('option', { name: 'Change location' }).click();
    await page.waitForFunction(
      (point) => window.holdingPointRefreshed === point,
      point
    );
    await until(
      `Lot at Holding Point ${point}`,
      async () => (await lotSelect.inputValue()) === expectedLot,
      6000
    );
  }

  await chooseHoldingPoint('refreshed', 'sample-at-refreshed');
  await page.evaluate(() => window.enableAdministrationFields());
  await waitForRecentChartLot(worker, lot);
  const originalDate = await page.getByLabel('Date').inputValue();
  const originalTime = await page.getByLabel('Time').inputValue();
  await chooseHoldingPoint('settled', 'sample-at-settled');
  assert.equal(await page.evaluate(() => !!window.usedOldLotList), false);
  assert.equal(await page.getByLabel('Date').inputValue(), originalDate);
  assert.equal(await page.getByLabel('Time').inputValue(), originalTime);
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
    'agent:mmr',
    'lot',
    'lot',
    'date',
    'time',
    'lot'
  ]);

  await until('both Holding Point Lot reselections verified', async () => {
    const { rows } = await worker.evaluate(() =>
      recentActivity.manage('exportRecentActivity')
    );
    return (
      rows.filter(
        ({ event, result }) =>
          event === 'holding_point_lot' && result === 'reselected'
      ).length === 2
    );
  });
  const site = page.getByLabel('Site');
  await site.press('ArrowDown');
  assert.equal(await site.inputValue(), 'left');
  await chooseHoldingPoint('empty', '');
  const debuggerSession = await context.newCDPSession(page);
  await until('Holding Point Lot notice', () =>
    chartNotice(debuggerSession, 'data-vl-holding-point-lot-miss')
  );
  assert.equal(await lotSelect.inputValue(), '');
  assert.equal(await site.inputValue(), 'left');
});

for (const change of ['detached Lot option', 'synthetic Funding change']) {
  test(`a ${change} clears the prior recovery notice before Panorama responds`, async (t) => {
    const { context, worker, page } = await openHoldingPointChart(t, true);
    await page.evaluate(() => window.enableAdministrationFields());
    await waitForRecentChartLot(worker, lot);
    await page
      .getByRole('combobox', { name: 'Holding Point Location' })
      .click();
    await page.getByRole('option', { name: 'Change location' }).click();
    const debuggerSession = await context.newCDPSession(page);
    const notice = () =>
      chartNotice(debuggerSession, 'data-vl-holding-point-lot-miss');
    await until('Holding Point Lot notice', notice);
    if (change === 'detached Lot option') {
      await page
        .locator('[id$="lotNumberSelect:selectOneMenu_items"]')
        .getByRole('option', { name: 'Another Lot' })
        .click();
      assert.ok(await page.evaluate(() => window.manualProductRefreshStarted));
    } else {
      await page
        .locator('input[id*="fundedRadio:selectOneRadio"]')
        .evaluate((radio) => {
          radio.checked = true;
          radio.dispatchEvent(new Event('change', { bubbles: true }));
        });
    }
    assert.equal(await notice(), undefined);
    assert.equal(await page.locator('#lot-widget select').inputValue(), '');
  });
}

test('expired feedback stays on the chart after blur and clears on a changed chart path', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage() })
  );
  await prepareScanner(worker, lot);
  await page.goto(url);
  await page.bringToFront();
  const debuggerSession = await context.newCDPSession(page);
  const hasExpiryWarning = async () =>
    Boolean(await chartNotice(debuggerSession, 'expired'));
  const { response } = await worker.evaluate(
    (lot) =>
      routePhysicalScannerCapture({
        rawText: '1701010110' + lot,
        source: 'web-serial'
      }),
    lot
  );
  assert.equal(response.status, 'expired');
  await until('expiry warning on the original chart', hasExpiryWarning);

  await page.evaluate(() => window.dispatchEvent(new FocusEvent('blur')));
  assert.equal(await hasExpiryWarning(), true);
  await page.evaluate(() => history.pushState({}, '', '#same-chart'));
  assert.equal(await hasExpiryWarning(), true);

  await page.evaluate(() => {
    const form = document.querySelector('form');
    form.replaceWith(form.cloneNode(true));
    history.pushState({}, '', 'different-chart');
  });
  await until(
    'expiry warning cleared from the new chart',
    async () => !(await hasExpiryWarning())
  );
});

test(
  'a GTIN with an unlisted lot selects the mapped Agent, waits for the available Panorama Lot and verifies the deferred fields',
  { timeout: 25_000 },
  async (t) => {
    const { context, worker, page } = await openExtensionProfile(t);
    await page.route(url, (route) =>
      route.fulfill({ contentType: 'text/html', body: chartPage() })
    );
    await prepareScanner(worker, 'OTHER-CATALOGUE-BATCH', { withGtin: true });
    await page.goto(url);
    await page.bringToFront();
    const { result, route } = await scan(worker, lot, fictionalPackage);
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
    await waitForRecentChartLot(worker, lot);
    const [recent] = await worker.evaluate(() => getRecentChartLots());
    assert.equal(recent.nvc_product_source, 'gtin');
    assert.equal(recent.nvc_lot_status, 'missing');
    assert.ok(!recent.nvc_lot_matched && !recent.nvc_lot_expiry);
    assert.deepEqual(await held(), []);

    await page.reload();
    await page.getByLabel('Agent').selectOption('staff');
    const blocked = await scan(worker, 'OTHERTRAINING');
    assert.equal(blocked.route.formBlockedBy, 'already_has_vaccine');
    assert.equal(blocked.result.queuedToWorkflow, true);
    assert.equal(await page.getByLabel('Agent').inputValue(), 'staff');
    assert.deepEqual(await changes(), ['agent:staff']);

    // A missing lot on a blank Single form is held. Its report must survive
    // opening the popup alongside a different miss already saved to the tray.
    await page.reload();
    const missing = await scan(worker, 'HELDTRAINING');
    assert.equal(missing.route.formReady, true);
    assert.equal((await held())[0]?.reviewState, 'unknown_agent');
    assert.deepEqual(await changes(), []);
    const popup = await context.newPage();
    popup.setDefaultTimeout(5000);
    await popup.goto(new URL('popup.html', worker.url()).href);
    await popup.locator('#recentScansSummary').click();
    const review = popup.locator('#heldScannerScans');
    await review.getByRole('button', { name: /^Actions for/ }).click();
    const report = review.getByRole('link', {
      name: 'Contact VaxLink support'
    });
    const draft = new URL(await report.getAttribute('href'));
    assert.match(draft.searchParams.get('body'), /Lot number: HELDTRAINING/);
    await review
      .getByRole('button', { name: /Dismiss catalogue notice/ })
      .click();
    await report.waitFor({ state: 'detached' });
    assert.equal((await held()).length, 1);
    const continueWithoutScanner = popup.getByRole('button', {
      name: 'Continue without scanner'
    });
    if (await continueWithoutScanner.isVisible())
      await continueWithoutScanner.click();
    const tray = popup.locator('#multipleModeSection');
    await tray
      .getByRole('button', {
        name: /Show reporting options for .*OTHERTRAINING/
      })
      .click();
    const trayReport = tray.getByRole('link', {
      name: 'Report lot',
      exact: true
    });
    assert.equal(
      await trayReport.evaluate((link) => document.activeElement === link),
      true
    );
    const otherDraft = new URL(await trayReport.getAttribute('href'));
    for (const email of [draft, otherDraft]) {
      assert.equal(email.pathname, 'innovation@wdgpublichealth.ca');
      assert.equal(email.searchParams.has('cc'), false);
      assert.match(email.searchParams.get('body'), /VaxLink catalogue overlay/);
    }
    assert.match(
      otherDraft.searchParams.get('body'),
      /Lot number: OTHERTRAINING/
    );
  }
);

test('an unidentified GTIN offers VaxLink support without filling the chart', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage() })
  );
  await prepareScanner(worker, 'OTHER-CATALOGUE-BATCH');
  await page.goto(url);
  await page.bringToFront();
  await scan(worker, 'UNKNOWN-PRODUCT', fictionalPackage);

  const heldScans = () => worker.evaluate(() => getHeldScannerScans());
  const [held] = await heldScans();
  assert.equal(held.reviewState, 'unknown_agent');
  assert.equal(held.vaccine.nvc_product_status, 'unidentified');
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), []);
  const debuggerSession = await context.newCDPSession(page);
  const notice = await until('product support on chart', () =>
    chartNotice(debuggerSession, 'product_support')
  );
  const contact = { name: 'Contact VaxLink support' };
  const attributes = notice.children.find(
    (child) => child.nodeName === 'A'
  ).attributes;
  const draft = new URL(attributes[attributes.indexOf('href') + 1]);
  assert.equal(draft.pathname, 'innovation@wdgpublichealth.ca');
  assert.match(draft.searchParams.get('body'), new RegExp(fictionalPackage));
  assert.equal(await chartNotice(debuggerSession, 'catalogue_miss'), undefined);

  const popup = await context.newPage();
  popup.setDefaultTimeout(5000);
  await popup.goto(new URL('popup.html', worker.url()).href);
  await popup.locator('#recentScansSummary').click();
  const review = popup.locator('#heldScannerScans');
  await review.getByRole('button', { name: /^Actions for/ }).click();
  const support = review.getByRole('link', contact);
  assert.equal(
    new URL(await support.getAttribute('href')).pathname,
    draft.pathname
  );
  await review
    .getByRole('button', { name: /Dismiss catalogue notice/ })
    .click();
  await support.waitFor({ state: 'detached' });
  assert.equal((await heldScans())[0].catalogue_notice_dismissed, true);
});

test('a held Agent gap offers a support draft before chart ownership and after recovery', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await page.route(url, (route) =>
    route.fulfill({ contentType: 'text/html', body: chartPage() })
  );
  await prepareScanner(worker, 'OTHER-CATALOGUE-BATCH', {
    withGtin: true,
    unmapped: true
  });
  await page.goto(url);
  await page.bringToFront();
  await scan(worker, 'GAP-TRAINING', fictionalPackage);
  const [held] = await worker.evaluate(() => getHeldScannerScans());
  assert.equal(held.reviewState, 'unknown_agent');
  assert.equal(held.vaccine.nvc_lot_status, 'missing');
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), []);
  await page.close();

  const popup = await context.newPage();
  popup.setDefaultTimeout(6000);
  await popup.goto(new URL('popup.html', worker.url()).href);
  await popup.locator('#recentScansSummary').click();
  const linkName = 'Ask VaxLink support to add the Agent mapping';
  await popup
    .locator('#heldScannerScans')
    .getByRole('button', { name: /^Actions for/ })
    .click();
  const heldLink = popup.locator('#heldScannerScans').getByRole('link', {
    name: linkName
  });
  const urlDraft = new URL(await heldLink.getAttribute('href'));
  assert.equal(urlDraft.pathname, 'innovation@wdgpublichealth.ca');
  assert.match(urlDraft.searchParams.get('body'), /Scanned lot: GAP-TRAINING/);
  assert.match(urlDraft.searchParams.get('body'), /NVC concept: trade-1/);
  assert.doesNotMatch(
    urlDraft.searchParams.get('body'),
    /Catalogue lot:|https?:\/\//
  );
  await popup.keyboard.press('Escape');
  await popup
    .locator('#heldScannerScans')
    .getByRole('button', {
      name: /^Add Staff-selected Agent.*to tray$/
    })
    .click();
  await popup
    .getByRole('dialog', { name: 'Add 1 scan to Immunization?' })
    .getByRole('button', {
      name: 'Add to tray',
      exact: true
    })
    .click();
  const continueWithoutScanner = popup.getByRole('button', {
    name: 'Continue without scanner'
  });
  if (await continueWithoutScanner.isVisible())
    await continueWithoutScanner.click();
  const saved = popup
    .locator('#multipleQueueList .inventory-item')
    .filter({ hasText: 'Staff-selected Agent' });
  await saved.getByRole('button', { name: /^Actions for/ }).click();
  const trayLink = saved.getByRole('link', {
    name: /Report Agent mapping/
  });
  assert.equal(await trayLink.getAttribute('href'), urlDraft.href);
});

async function confirmLockedSingleReview(context, page) {
  const session = await context.newCDPSession(page);
  for (const name of [
    'data-review-locked-tray',
    'data-review-dose',
    'data-confirm-locked-tray'
  ]) {
    const { backendNodeId } = await until(name, () =>
      chartNotice(session, name)
    );
    await session.send('DOM.focus', { backendNodeId });
    await page.keyboard.press('Space');
  }
}

test('a same-address record change after the Agent write stops a confirmed Single Lot fill', async (t) => {
  const { context, worker, page } = await openExtensionProfile(t);
  await prepareScanner(worker, lot);
  await page.route(url, (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: chartPage().replace(
        '<form>',
        '<h2 id="training-record">Training record A</h2><form>'
      )
    })
  );
  await page.goto(url);
  await page.bringToFront();
  await until('the original Single chart is ready', () =>
    worker.evaluate(
      async () => (await readScannerResumeWitness())?.kind === 'provider_single'
    )
  );
  const idle = (state) =>
    worker.evaluate(async (state) => {
      chrome.idle.queryState = (_seconds, reply) => reply(state);
      handleScannerIdleStateChanged(state);
      await scannerLockStateWrites;
    }, state);
  await idle('locked');
  assert.equal((await scan(worker, lot)).result.locked, true);
  await idle('active');
  await confirmLockedSingleReview(context, page);
  await page.waitForFunction(() => !!window.refreshLot);
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
    'agent:mmr'
  ]);

  // Reuse the address and form controls for another fictional record.
  await page.locator('#training-record').evaluate((banner) => {
    banner.textContent = 'Training record B';
  });
  assert.equal(page.url(), url);
  await page.evaluate(() => window.refreshLot());
  await until('the partially attempted dose needs original-chart review', () =>
    worker.evaluate(async () => {
      const tray = await chrome.storage.local.get(MULTIPLE_INJECT_QUEUE_KEY);
      return tray[MULTIPLE_INJECT_QUEUE_KEY]?.[0]?.dose_reservations?.[0]
        ?.review;
    })
  );
  assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
    'agent:mmr'
  ]);
  assert.equal(await page.locator('#lot-widget select').inputValue(), '');
});

for (const kind of ['provider_single', 'non_provider_single'])
  test(
    `automatic unlock on ${kind} waits for required consent before consuming the dose`,
    { timeout: 25_000 },
    async (t) => {
      const { context, worker, page } = await openExtensionProfile(t);
      page.setDefaultTimeout(6000);
      await page.route(url, (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: chartPage({
            nonProvider: kind === 'non_provider_single',
            delayedConsent: true
          }).replace('<form>', clientHeader + '<form>')
        })
      );
      await prepareScanner(worker, lot);
      await worker.evaluate(() =>
        recentActivity.manage('setRecentActivity', true)
      );
      await page.goto(url);
      await page.bringToFront();
      const witness = await until(
        'the original Single chart lock witness',
        () =>
          worker.evaluate(async (kind) => {
            const witness = await readScannerResumeWitness();
            if (witness?.kind === kind && !witness.blurredAt) return witness;
          }, kind),
        6000
      );
      const idle = (state) =>
        worker.evaluate(async (state) => {
          // Only the OS idle signal is simulated. Chrome still checks the active
          // tab and exchanges the original form anchor with the content script.
          chrome.idle.queryState = (_seconds, reply) => reply(state);
          handleScannerIdleStateChanged(state);
          await scannerLockStateWrites;
          const stored = await chrome.storage.local.get(
            SCANNER_LOCK_SESSION_KEY
          );
          return stored[SCANNER_LOCK_SESSION_KEY];
        }, state);
      const locked = await idle('locked');
      assert.equal(locked.state, 'locked');
      assert.deepEqual(locked.resumeTarget, witness);
      const { result } = await scan(worker, lot);
      assert.equal(result.locked, true);
      assert.equal(result.queuedToWorkflow, true);
      assert.deepEqual(await page.evaluate(() => window.fieldChanges), []);

      const unlocked = await idle('active');
      assert.equal(unlocked.id, locked.id);
      assert.equal(unlocked.resumeCaptureCount, 1);
      await page.waitForFunction(() => !!window.refreshLot, null, {
        timeout: 8000
      });
      await page.evaluate(() => window.refreshLot());
      await page.waitForFunction(() => !!window.enableAdministrationFields);
      await page.evaluate(() => window.enableAdministrationFields());
      await page.waitForFunction(() => window.fieldChanges.includes('time'));
      await until(
        'required Consent is still pending after the date write',
        () =>
          worker.evaluate(async () => {
            const { rows } = await recentActivity.manage(
              'exportRecentActivity'
            );
            return rows.some(
              ({ deferred, deferredCheck }) =>
                deferred === 'mismatch' &&
                deferredCheck?.after?.date === 'match' &&
                deferredCheck.after.consent === 'disabled'
            );
          })
      );
      const readTray = () =>
        worker.evaluate(async () => {
          const stored = await chrome.storage.local.get(
            MULTIPLE_INJECT_QUEUE_KEY
          );
          return stored[MULTIPLE_INJECT_QUEUE_KEY];
        });
      assert.equal((await readTray())[0]?.dose_reservations?.length, 1);
      assert.equal(
        (await worker.evaluate(() => getRecentChartLots())).length,
        0
      );
      // The date response replaces Consent after the local Date and Time already match.
      const consent = page.getByRole('combobox', { name: /Consent/ });
      await consent.evaluate((field) => {
        document.querySelector('[id$="consentReadinessText"]').textContent =
          'Missing';
        const replacement = field.cloneNode(true);
        replacement.disabled = false;
        field.replaceWith(replacement);
      });
      assert.equal(
        await page.locator('#lot-widget select').inputValue(),
        'sample'
      );
      assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
        'agent:mmr',
        'lot',
        'date',
        'time'
      ]);
      await waitForRecentChartLot(worker, lot);
      assert.equal(await consent.inputValue(), 'obtained');
      assert.deepEqual(await readTray(), []);
    }
  );

test(
  'a Non-Provider Recorded miss clears the sole default Lot and the Agent it locked',
  { timeout: 25_000 },
  async (t) => {
    const { worker, page } = await openExtensionProfile(t);
    const scannedLot = 'RC2256';
    await page.route(url, (route) =>
      route.fulfill({
        contentType: 'text/html',
        body: chartPage({ nonProvider: true, missingLot: true })
      })
    );
    await prepareScanner(worker, 'OTHER-CATALOGUE-BATCH', { withGtin: true });
    await page.goto(url);
    await page.bringToFront();
    const { result, route } = await scan(worker, scannedLot, fictionalPackage);
    assert.equal(route.form, 'non_provider_single');
    assert.equal(result.response.pending, true);
    await page.waitForFunction(() => !!window.refreshLot);
    await page.evaluate(() => window.refreshLot());
    assert.equal(
      await page.locator('#lot-widget select').inputValue(),
      'wrong'
    );
    await page.waitForFunction(() => window.fieldChanges.length >= 3, null, {
      timeout: 12000
    });
    assert.deepEqual(await page.evaluate(() => window.fieldChanges), [
      'agent:mmr',
      'lot:',
      'agent:'
    ]);
    assert.equal(await page.getByLabel('Agent').inputValue(), '');
    assert.equal(await page.locator('#lot-widget select').count(), 0);
    assert.deepEqual(await worker.evaluate(() => getRecentChartLots()), []);
  }
);
