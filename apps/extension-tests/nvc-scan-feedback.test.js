import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { buildQueueRecord } from '../extension/popup-inventory.js';
import { preparePopupQueueRecord } from '../extension/popup/scan-data.js';
import { parseInputData } from '../extension/popup-parser.js';
import {
  addTestGtin,
  createBackgroundHarness,
  createContentHarness,
  deliverScannerScanToChart,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const liveProfile = 'zebra-ds8178-ssi-live';
const scannerHost = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/scanner-daemon.html'
};

function capture(
  harness,
  rawText,
  profileId = liveProfile,
  sender = scannerHost
) {
  return harness.sendMessage(
    {
      action: 'scannerScanCaptured',
      scan: { rawText, source: 'web-serial', device: { profileId } },
      feedbackToken: `capture-${rawText}`
    },
    sender
  );
}

test('live SSI reports recognition, attention and expiry without a chart or a catalogue download', async () => {
  const bundle = makeTestNvcBundle();
  const lots = bundle.entry[1].resource.concept;
  const addLot = (code, extra = {}) => {
    const { property, ...fields } = extra;
    lots.push({
      ...lots[0],
      code,
      property: [{ code: 'lotNumber', valueString: code }, ...(property || [])],
      ...fields
    });
  };
  addLot('NOIDENTITY', { extension: [] });
  addLot('EXPIREDINCOMPLETE', {
    extension: [],
    property: [{ code: 'expiryDate', valueDateTime: '2001-01-01T00:00:00Z' }]
  });
  addLot('EXPIREDNVC', {
    property: [{ code: 'expiryDate', valueDateTime: '2001-01-01T00:00:00Z' }]
  });
  addLot('BADDATE', {
    property: [{ code: 'expiryDate', valueDateTime: '2099-02-30' }]
  });
  const products = bundle.entry[0].resource.compose.include[0].concept;
  // Synthetic package codes exercise both Beyfortus presentations independently.
  // NVC 1.140 has the Canadian DINs and concepts, but no published GTINs for them.
  for (const [code, din, gtin, presentation] of [
    ['58301000087109', '02537206', '00012345600012', '50 mg/0.5 mL'],
    ['58291000087105', '02537214', '00012345600029', '100 mg/1 mL']
  ]) {
    const product = { code, display: 'Beyfortus ' + presentation };
    products.push(product);
    addTestGtin(bundle, product, gtin, din);
  }
  const cases = [
    ['010001234560001210ABSENT50', 'works'],
    ['010001234560002910ABSENT100', 'works'],
    ['010001234560001210TESTLOT', 'attention'],
    ['01000123456000291701010110ABSENT100', 'expired'],
    ['10TESTLOT', 'works'],
    ['10MISSING', 'attention'],
    ['10NOIDENTITY', 'attention'],
    ['10BADDATE', 'attention'],
    ['1799123110EXPIREDNVC', 'expired'],
    ['1799123110EXPIREDINCOMPLETE', 'expired'],
    ['1701010110MISSING', 'expired'],
    ['17991231', 'attention'],
    ['17010101', 'expired'],
    ['not a barcode', 'attention']
  ];
  for (const mode of ['inventory', 'immunization']) {
    const feedback = [];
    const harness = createBackgroundHarness(bundle, {
      storage: { vaxlink_workflow_mode_v1: mode },
      runtimeSendMessage(message, reply) {
        if (message.action === 'scannerDaemon.feedback') feedback.push(message);
        reply({ success: true });
      }
    });
    for (const [rawText] of cases) {
      const captureResult = await capture(harness, rawText);
      if (rawText === 'not a barcode')
        assert.equal(captureResult.response?.status, 'parse_error');
    }
    assert.deepEqual(
      feedback.map(({ target, feedbackToken, result }) => [
        target,
        feedbackToken,
        result
      ]),
      cases.map(([rawText, result]) => [
        'scannerDaemon',
        `capture-${rawText}`,
        result
      ])
    );
    assert.equal(harness.offscreenCreations.length, 0);
    assert.equal(harness.tabMessages.length, 0);
  }

  const feedback = [];
  const offline = createBackgroundHarness(null, {
    storage: { vaxlink_workflow_mode_v1: 'inventory' },
    fetch() {
      assert.fail('Feedback must never wait for a catalogue download');
    },
    runtimeSendMessage(message, reply) {
      if (message.action === 'scannerDaemon.feedback')
        feedback.push(message.result);
      reply({ success: true });
    }
  });
  await capture(offline, '10TESTLOT');
  await capture(offline, 'VAXLINK:INVENTORY');
  await capture(offline, '10TESTLOT', 'generic-usb-cdc');
  await capture(offline, '10TESTLOT', 'zebra-ds8178-usb-cdc');
  await capture(offline, '10TESTLOT', 'zebra-ds8178-cdc-long-range');
  const rejected = await capture(offline, '10TESTLOT', liveProfile, {
    ...scannerHost,
    url: 'chrome-extension://vaxlink-test/popup.html'
  });
  assert.equal(rejected.success, false);
  assert.deepEqual(feedback, ['attention']);
});

test('live SSI feedback finishes while chart routing is waiting, even if the sound fails', async () => {
  let releaseChart;
  let chartStarted;
  let soundResult;
  const chartWaiting = new Promise((resolve) => {
    chartStarted = resolve;
  });
  const feedback = new Promise((resolve) => {
    soundResult = resolve;
  });
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    tabs: [{ id: 1, active: true }],
    delayTabMessage(_tabId, message, reply) {
      if (message.action !== 'getPanoramaIntegration') return false;
      releaseChart = reply;
      chartStarted();
      return true;
    },
    runtimeSendMessage(message, reply) {
      if (message.action === 'scannerDaemon.feedback')
        soundResult(message.result);
      reply({ success: false });
    }
  });
  const arrival = capture(harness, '10TESTLOT');
  await chartWaiting;
  assert.equal(await feedback, 'works');
  assert.equal(harness.storageData.has('multiple_inject_queue_v1'), false);
  releaseChart();
  const result = await arrival;
  assert.equal(result.queuedToWorkflow, true);
  assert.equal(
    harness.storageData.get('multiple_inject_queue_v1')[0].lot,
    'TESTLOT'
  );
});

test('a fast expiry result cannot sound before the preceding live scan', async () => {
  const feedback = [];
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { vaxlink_workflow_mode_v1: 'inventory' },
    runtimeSendMessage(message, reply) {
      if (message.action === 'scannerDaemon.feedback')
        feedback.push(message.result);
      reply({ success: true });
    }
  });
  await Promise.all([
    capture(harness, '10TESTLOT'),
    capture(harness, '1701010110MISSING')
  ]);
  assert.deepEqual(feedback, ['works', 'expired']);
});

test('popup and scanner agree on uncounted doses and catalogue expiry in both trays', async (t) => {
  t.after(() => delete globalThis.chrome);
  const expiry = '2099-12-31T00:00:00Z';
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.concept[0].property.push({
    code: 'expiryDate',
    valueDateTime: expiry
  });
  const rawBarcode = '10TESTLOT';
  for (const [workflow, key, mode, tracking] of [
    ['inventory', 'inventory_scan_batch_v1', 'inventory', 'manual'],
    ['immunization', 'multiple_inject_queue_v1', 'multiple', 'single_use']
  ]) {
    const harness = createBackgroundHarness(bundle, {
      storage: { vaxlink_workflow_mode_v1: workflow }
    });
    globalThis.chrome = {
      runtime: {
        sendMessage(request, reply) {
          if (request.action === 'logAnalyticsEvent') return reply({});
          return harness.sendMessage(request).then(reply);
        }
      }
    };
    await capture(harness, rawBarcode);
    const [record] = harness.storageData.get(key);
    const popup = await preparePopupQueueRecord(
      parseInputData(rawBarcode),
      mode,
      { rawBarcode }
    );
    assert.notEqual(popup.id, record.id);
    assert.deepEqual(popup, {
      ...record,
      id: popup.id,
      scanned_at: popup.scanned_at
    });
    assert.equal(record.tradename, 'Test vaccine');
    assert.equal(record.barcode_expiry, '');
    assert.equal(record.nvc_lot_expiry, expiry);
    assert.equal(record.inventory_expiry, expiry);
    assert.equal(record.expiry_source, 'nvc');
    assert.equal(record.total_doses, null);
    assert.equal(record.remaining_doses, null);
    assert.equal(record.dose_tracking, tracking);
  }

  const manual = await preparePopupQueueRecord(
    parseInputData('lot=TESTLOT;expiry=2001-01-01'),
    'inventory'
  );
  assert.equal(manual.barcode_expiry, '');
  assert.equal(manual.inventory_expiry, '2001-01-01');
  assert.equal(manual.nvc_lot_expiry, expiry);
  assert.equal(manual.expiry_source, 'manual');
  assert.equal(manual.expiry_flag, 'expired');
});

test('a package barcode saved without a scanned lot stays out of chart use after a rename', async () => {
  const h = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { vaxlink_workflow_mode_v1: 'inventory' }
  });
  await capture(h, '0100012345600012');
  const [row] = h.storageData.get('inventory_scan_batch_v1');
  assert.equal(row.gtin, '00012345600012');
  assert.equal(row.lot, '');
  assert.equal(row.nvc_product_status, 'unidentified');
  assert.equal(row.nvc_lot_status, 'missing');
  const { context } = createContentHarness();
  const renamed = buildQueueRecord({ ...row, name: 'Training vaccine' });
  const payload = context.buildAutofillPayloadFromQueueRecord(renamed);
  assert.match(
    context.VaxLinkScanData.productUseIssue(payload),
    /no lot number/
  );
});

test('support drafts distinguish a recognized package from a compatible catalogue batch', () => {
  const report = createContentHarness().context.VaxLinkNvcLotReport;
  const scan = {
    lot: 'SAMPLE-123',
    gtin: '00012345600012',
    tradename: 'Sample vaccine',
    nvc_product_status: 'resolved',
    nvc_concept_code: 'test-vaccine',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'missing',
    barcode_expiry: '12/31/2099',
    nvc_catalogue_version: '1.140',
    // Legacy data may have a date or success flag even on a contradicted batch.
    nvc_lot_expiry: '2099-01-01',
    nvc_lot_matched: true
  };
  const draft = (row) =>
    new URL(report.makeDraft(row)).searchParams.get('body');
  assert.match(draft(scan), /identified the product from its barcode/);
  assert.doesNotMatch(draft(scan), /matched this lot|2099-01-01/);
  assert.equal(report.makeDraft(scan, { panorama: true }), '');
  assert.equal(
    report.makeDraft(
      { ...scan, nvc_lot_status: 'matched', nvc_product_status: 'ambiguous' },
      { panorama: true }
    ),
    ''
  );
  assert.equal(
    report.isCatalogueMiss({ ...scan, catalogue_notice_dismissed: true }),
    true
  );
  assert.equal(
    report.makeDraft({ ...scan, catalogue_notice_dismissed: true }),
    ''
  );
  for (const status of ['conflict', 'ambiguous', 'unavailable']) {
    const held = report.heldReportData(
      {
        vaccine: { ...scan, nvc_lot_status: status },
        missing_catalogue_version: '1.139'
      },
      scan
    );
    assert.equal(report.showCatalogueMiss(held), false);
    assert.equal(report.makeDraft(held, { panorama: true }), '');
  }
});

test('Agent support drafts use barcode evidence only from barcode input', () => {
  const { context } = createContentHarness();
  const { makeAgentMappingDraft } = context.VaxLinkNvcLotReport;
  const row = {
    lot: 'KNOWNLOT',
    tradename: 'Training vaccine',
    nvc_product_status: 'resolved',
    nvc_product_source: 'lot',
    nvc_lot_status: 'matched',
    nvc_concept_code: '123456789'
  };
  const manual = parseInputData(
    'name=Private010001234560001210PATIENT001\nlot=KNOWNLOT'
  );
  const manualBody = new URL(
    makeAgentMappingDraft(row, manual)
  ).searchParams.get('body');
  assert.match(manualBody, /Catalogue lot: KNOWNLOT/);
  assert.doesNotMatch(manualBody, /Private|PATIENT001|GTIN on barcode/);
  const barcode = parseInputData('010001234560001210UNLISTED');
  const scannedBody = new URL(
    makeAgentMappingDraft(
      { ...row, lot: 'UNLISTED', nvc_lot_status: 'missing' },
      barcode
    )
  ).searchParams.get('body');
  assert.match(scannedBody, /Scanned lot: UNLISTED/);
  assert.match(scannedBody, /GTIN on barcode: 00012345600012/);
});

test('chart fill retains barcode fields on lookup failure and normalizes a catalogue fallback', async () => {
  const barcode = '01001234567890121799123110TRAININGLOT';
  for (const { raw, lookup, expectedExpiry, metric } of [
    {
      raw: barcode,
      lookup: { error: 'NVC catalogue is unavailable' },
      metric: 'lookup_error',
      expectedExpiry: '12/31/2099'
    },
    {
      raw: barcode,
      lookup: { error: 'Lot not found in the NVC catalogue' },
      metric: 'lookup_error',
      expectedExpiry: '12/31/2099'
    },
    {
      raw: '010012345678901210TRAININGLOT',
      lookup: { tradename: 'Test vaccine', lot_expiry: '12/31/2099' },
      metric: 'lookup_success',
      expectedExpiry: '2099-12-31'
    },
    {
      raw: barcode,
      lookup: {
        tradename: 'Test vaccine',
        nvc_product_status: 'resolved',
        nvc_product_source: 'gtin',
        nvc_lot_status: 'missing',
        nvc_concept_code: '123',
        nvc_generic_code: '456',
        lot_expiry: '01/01/2000'
      },
      expectedExpiry: '12/31/2099'
    }
  ]) {
    const chart = createContentHarness();
    const { context, storageReads } = chart;
    storageReads
      .find(({ keys }) => keys.includes('vaxlink_workflow_mode_v1'))
      .callback({});
    const form = { isConnected: true };
    const notices = [];
    let fillPayload;
    const sounds = [];
    Object.assign(context, {
      getPanoramaAutofillForm: () => form,
      getPanoramaFormContext: () => ({ kind: 'provider_single', ready: true }),
      getPanoramaAgentCandidates: () => ['Training vaccine'],
      showChartCatalogueNotice() {},
      getPanoramaMultiStepIndicatorKey: () => '',
      playAudioCue: (cue) => sounds.push(cue),
      showVaxlinkToast: (data) => notices.push(data),
      autoFillPanorama: (data) => {
        fillPayload = data;
        return { status: lookup.nvc_product_status ? 'pending' : 'failed' };
      }
    });
    const lookupCounts = [];
    context.chrome.runtime.sendMessage = (request, done) => {
      if (
        request.action === 'logAnalyticsEvent' &&
        request.eventType.startsWith('lookup_')
      )
        lookupCounts.push(request.eventType);
      const response =
        request.action === 'lookupVaccineInfo' ? lookup : { success: true };
      if (done) done(response);
      return Promise.resolve(response);
    };
    const result = await deliverScannerScanToChart(chart, raw);
    assert.equal(result.success, false);
    assert.deepEqual(lookupCounts, metric ? [metric] : []);
    assert.equal(fillPayload.lot, 'TRAININGLOT');
    assert.equal(fillPayload.gtin, '00123456789012');
    assert.equal(fillPayload.expiry, expectedExpiry);
    if (lookup.error) {
      assert.equal(notices[0].lookup_error, lookup.error);
    } else if (lookup.nvc_product_status) {
      assert.equal(result.pending, true);
      assert.deepEqual(sounds, []);
      const record = buildQueueRecord(fillPayload, raw);
      const reused = context.buildAutofillPayloadFromQueueRecord(record);
      assert.equal(reused.nvc_lot_matched, false);
      assert.equal(reused.nvc_lot_status, 'missing');
      assert.equal(reused.nvc_concept_code, '123');
      assert.equal(reused.nvc_generic_code, '456');
      assert.equal(reused.nvc_lot_expiry, '');
      assert.equal(reused.barcode_expiry, '12/31/2099');
    } else {
      assert.equal(fillPayload.tradename, 'Test vaccine');
      assert.equal(fillPayload.barcode_expiry, '');
      assert.equal(fillPayload.nvc_lot_expiry, '12/31/2099');
    }
  }
});

test('confirmed expiry extensions reach chart feedback without overriding an expired barcode', async () => {
  const today = new Date(2026, 11, 1, 12).getTime();
  class ClockDate extends Date {
    constructor(...args) {
      super(...(args.length ? args : [today]));
    }
    static now() {
      return today;
    }
  }
  const lot = 'LP5417';
  const bundle = makeTestNvcBundle(lot);
  const original = '2026-06-30';
  const current = '2027-06-30';
  bundle.entry[1].resource.concept[0].property.push(
    { code: 'originalExpiryDate', valueDateTime: original },
    { code: 'expiryDate', valueDateTime: current },
    { code: 'shelfLifeExtensionApprovalDate', valueDateTime: '2026-03-19' }
  );
  const worker = createBackgroundHarness(bundle, {
    tabs: [
      {
        id: 1,
        active: true,
        url: 'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form'
      }
    ],
    tabResponse: {
      supported: true,
      contextToken: 'training-grid',
      formContext: { kind: 'multiple_grid', ready: true }
    }
  });
  worker.context.Date = ClockDate;
  const chart = createContentHarness({
    Date: ClockDate,
    setTimeout: () => 1,
    clearTimeout() {}
  });
  const { context, storageReads } = chart;
  storageReads
    .find(({ keys }) => keys.includes('vaxlink_workflow_mode_v1'))
    .callback({});
  const routine = { innerHTML: '' };
  const warning = { innerHTML: '', querySelector: () => null };
  const form = { isConnected: true };
  let fills = 0;
  Object.assign(context, {
    routine,
    warning,
    ensureToastHost() {},
    getPanoramaAutofillForm: () => form,
    getPanoramaFormContext: () => ({ kind: 'provider_single', ready: true }),
    getPanoramaMultiStepIndicatorKey: () => '',
    playAudioCue() {},
    showChartCatalogueNotice() {},
    getPanoramaAgentCandidates: () => ['Test vaccine'],
    escapeToastHtml: (text) => text,
    autoFillPanorama() {
      fills += 1;
      return { status: 'success' };
    }
  });
  vm.runInContext(
    'toastRoutineSlot = routine; toastWarningSlot = warning;',
    context
  );
  const waits = [];
  context.chrome.runtime.sendMessage = (request, done) => {
    if (request.action !== 'lookupVaccineInfo') {
      done?.({ success: true });
      return Promise.resolve({ success: true });
    }
    waits.push(request.waitForDownload);
    void worker.sendMessage(request).then(done);
  };
  const assertNotice = (html) => {
    assert.match(html, /approved expiry extension for lot LP5417/);
    assert.match(html, /Original catalogue expiry 2026-06-30/);
    assert.match(html, /Revised catalogue expiry 2027-06-30/);
  };

  const single = await deliverScannerScanToChart(chart, `10${lot}`);
  assert.equal(single.status, 'success', single.error);
  assert.equal(single.vaccine.lot, lot);
  assertNotice(routine.innerHTML);
  assert.ok(context.showGridScanNotice(single.vaccine, 2));
  assert.match(routine.innerHTML, /Added to the grid/);
  assertNotice(routine.innerHTML);
  assert.doesNotMatch(routine.innerHTML, /Select Enter Details/);

  const raw = `1726063010${lot}`;
  const expired = await deliverScannerScanToChart(chart, raw);
  assert.equal(expired.status, 'expired');
  assert.equal(fills, 1);
  assert.deepEqual(waits, [true, false]);
  assert.match(warning.innerHTML, /Expired barcode date/);
  assert.match(warning.innerHTML, /Autofill stopped/);
  assertNotice(warning.innerHTML);

  const grid = await capture(worker, raw, 'generic-usb-cdc');
  assert.equal(grid.response.status, 'expired');
  assert.equal(grid.queuedToWorkflow, false);
  assert.equal(grid.response.vaccine.nvc_lot_expiry, current);
  const feedback = worker.tabMessages.find(
    ({ message }) => message.action === 'showScannerBarcodeFeedback'
  );
  assert.equal(feedback.message.feedback.vaccine.nvc_original_expiry, original);
  await capture(worker, raw, 'zebra-ds8178-cdc-long-range');
  const [held] = await worker.context.getHeldScannerScans();
  assert.equal(held.reviewState, 'expired');
  assert.equal(held.vaccine.nvc_original_expiry, original);
});

test('partial catalogue evidence blocks use even after a tray round trip', () => {
  const { context } = createContentHarness();
  const { productUseIssue } = context.VaxLinkScanData;
  const imported = { gtin: '00123456789012', tradename: 'Training vaccine' };
  assert.equal(productUseIssue(buildQueueRecord(imported)), '');

  for (const evidence of [
    { nvc_concept_code: '123' },
    { nvc_product_source: 'gtin' },
    { nvc_product_status: 'unexpected' },
    {
      lot: 'LOT1',
      nvc_product_status: 'resolved',
      nvc_product_source: 'gtin',
      nvc_concept_code: '123',
      nvc_lot_status: 'unavailable'
    },
    {
      lot: 'LOT1',
      nvc_product_status: 'resolved',
      nvc_product_source: 'gtin',
      nvc_lot_status: 'matched'
    }
  ]) {
    const raw = { ...imported, ...evidence };
    assert.ok(productUseIssue(raw));
    const saved = buildQueueRecord(raw);
    assert.ok(
      productUseIssue(context.buildAutofillPayloadFromQueueRecord(saved))
    );
  }

  const equivalents = buildQueueRecord({
    ...imported,
    lot: 'LOT1',
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'missing',
    nvc_generic_code: '456',
    nvc_candidate_codes: ['123', '234']
  });
  assert.equal(productUseIssue(equivalents), '');
});

test('terminal feedback names the fields or catalogue to review and counts rendered expiry notices', () => {
  const { context } = createContentHarness();
  const routine = { innerHTML: '' };
  const review = { innerHTML: '' };
  const warning = { innerHTML: '', querySelector: () => null };
  const carry = { innerHTML: '', querySelector: () => null };
  const catalogueButton = {};
  const catalogue = {
    innerHTML: '',
    querySelector: () => catalogueButton,
    replaceChildren() {
      this.innerHTML = '';
    }
  };
  const events = [];
  Object.assign(context, {
    routine,
    warning,
    carry,
    review,
    catalogue,
    ensureToastHost() {},
    escapeToastHtml: (text) => text,
    setTimeout() {},
    clearTimeout() {},
    playAudioCue() {},
    logAnalyticsEvent: (event) => events.push(event)
  });
  vm.runInContext(
    'toastRoutineSlot = routine; toastReviewSlot = review; toastWarningSlot = warning; toastCarrySlot = carry; toastCatalogueSlot = catalogue;',
    context
  );
  context.showVaxlinkToast({
    _fillFeedback: 'deadline_details',
    _reviewFields: ['time', 'consent']
  });
  assert.match(
    review.innerHTML,
    /Check the administration time and Consent for Service Override\/Bypass Reason/
  );
  context.location.hostname = 'trpanoramadhir.prod.ehealthontario.ca';
  const missingLot = {
    _fillFeedback: 'lot_not_matched',
    _lotNeedsReview: true,
    lot: 'TRAIN&LOT',
    lookup_error_category: 'not_found'
  };
  context.showChartCatalogueNotice(missingLot, 'tray-miss');
  context.showVaxlinkToast(missingLot);
  assert.match(review.innerHTML, /Lot not found in Panorama training/);
  assert.match(review.innerHTML, /Check the Agent and Lot in Vaccine Details/);
  assert.doesNotMatch(review.innerHTML, /mailto:|National Vaccine Catalogue/);
  assert.match(
    catalogue.innerHTML,
    /missing from the National Vaccine Catalogue/
  );
  assert.doesNotMatch(review.innerHTML, /Resolution Coordinator/);
  const draft = (slot) =>
    new URL(
      slot.innerHTML.match(/href="(mailto:[^"]+)"/)[1].replaceAll('&amp;', '&')
    );
  assert.match(catalogue.innerHTML, /Contact VaxLink support/);
  assert.equal(draft(catalogue).pathname, 'innovation@wdgpublichealth.ca');
  assert.equal(draft(catalogue).searchParams.has('cc'), false);
  assert.match(catalogue.innerHTML, /verify the vaccine on the package/i);
  const catalogueNotice = catalogue.innerHTML;
  context.showVaxlinkToast({ _gridAdded: true });
  assert.match(review.innerHTML, /Lot not found in Panorama training/);
  assert.equal(catalogue.innerHTML, catalogueNotice);
  context.updateChartCatalogueNotice({
    multiple_inject_queue_v1: {
      newValue: [{ id: 'tray-miss', catalogue_notice_dismissed: true }]
    }
  });
  assert.equal(catalogue.innerHTML, '');
  const localLot = {
    lot: 'TRAIN&LOT',
    gtin: '09506000134352',
    tradename: 'Training vaccine',
    nvc_concept_code: '12345',
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_source: 'lot_addition',
    nvc_lot_status: 'missing'
  };
  context.showChartCatalogueNotice(localLot, 'local');
  assert.match(catalogue.innerHTML, /VaxLink reviewed this lot/);
  assert.match(catalogue.innerHTML, /Check the expiry on the package/);
  assert.doesNotMatch(catalogue.innerHTML, /mailto:|Contact VaxLink support/);
  context.clearChartCatalogueNotice();
  const catalogueMatch = {
    lot: 'TRAIN&LOT',
    tradename: 'Training vaccine',
    nvc_lot_matched: true,
    nvc_catalogue_version: '1.138'
  };
  context.showVaxlinkToast({
    ...catalogueMatch,
    _vaxlinkOwner: {
      kind: 'provider_single',
      trayDose: { reserved: true },
      writeAttempted: true
    },
    _fillFeedback: 'lot_not_matched',
    _lotCleanup: 'cleared',
    _doseKept: true
  });
  assert.match(review.innerHTML, /Lot not found in Panorama training/);
  assert.match(review.innerHTML, /The lot was cleared./);
  assert.match(review.innerHTML, /The dose remains in your tray./);
  assert.equal(review.innerHTML.match(/class="vl-toast-detail"/g).length, 2);

  for (const training of [true, false]) {
    context.location.hostname = training
      ? 'trpanoramadhir.prod.ehealthontario.ca'
      : 'panorama.prod.ehealthontario.ca';
    for (const multiple of [true, false]) {
      const slot = multiple ? carry : review;
      context.showVaxlinkToast({
        ...catalogueMatch,
        _vaxlinkOwner: {
          kind: multiple ? 'multiple_detail' : 'provider_single'
        },
        _fillFeedback: training ? 'lot_not_matched' : 'funding_exhausted',
        _doseKept: multiple
      });
      assert.match(
        slot.innerHTML,
        /vl-toast-title">Lot not found in (Panorama training|either funding category)/
      );
      assert.equal(slot.innerHTML.includes('Panorama training'), training);
      assert.equal(
        slot.innerHTML.includes('Draft email to Panorama support'),
        !training
      );
      assert.equal(slot.innerHTML.includes('mailto:'), !training);
      assert.equal(
        slot.innerHTML.includes('choose Delete in Panorama'),
        multiple
      );
      assert.equal(
        slot.innerHTML.includes('The dose remains in your tray.'),
        multiple
      );
      if (!training) {
        assert.equal(draft(slot).pathname, '');
        assert.equal(
          draft(slot).searchParams.get('cc'),
          'innovation@wdgpublichealth.ca'
        );
      }
    }
  }
  context.showVaxlinkToast({
    ...catalogueMatch,
    _fillFeedback: 'deadline_details'
  });
  assert.doesNotMatch(review.innerHTML, /mailto:/);
  context.showVaxlinkToast({
    lot: 'TRAIN',
    _fillFeedback: 'lot_not_matched',
    lookup_error_category: 'unavailable'
  });
  assert.doesNotMatch(review.innerHTML, /mailto:/);
  context.showVaxlinkToast({ expiry_flag: 'valid' });
  context.showVaxlinkToast({ expiry_flag: 'expired' });
  context.showVaxlinkToast({ expiry_flag: 'expiring_soon' });
  assert.match(warning.innerHTML, /Expired vaccine/);
  assert.deepEqual(events, ['expiry_notice_shown', 'expiry_notice_shown']);

  const scan = { tradename: 'Sample', lot: 'DEMO' };
  context.showVaxlinkToast({
    ...scan,
    barcode_expiry: '2000-11-30',
    _chartUseBlocked: true
  });
  assert.match(
    warning.innerHTML,
    /vl-toast-title">Sample<.*Lot DEMO · Expired 2000-11-30.*Autofill stopped/s
  );
  for (const duplicate of [true, false]) {
    context.showVaxlinkToast({
      ...scan,
      barcode_expiry: '2099-11-30',
      _duplicateIgnored: duplicate
    });
    assert.match(
      routine.innerHTML,
      /vl-toast-title">Sample<.*Lot DEMO · Expires 2099-11-30/s
    );
  }

  // Older tray rows can keep different recorded, barcode and catalogue dates.
  const saved = context.buildAutofillPayloadFromQueueRecord({
    lot: 'SAMPLE-LOT',
    barcode_expiry: '04/05/2099',
    inventory_expiry: '2099-04-30',
    nvc_lot_expiry: '2099-04-03T00:00:00+10:00'
  });
  context.showVaxlinkToast(saved);
  assert.match(
    routine.innerHTML,
    /Catalogue expiry 2099-04-03 · Barcode expiry 2099-04-05 · Recorded expiry 2099-04-30/
  );

  const routineBefore = routine.innerHTML;
  const carried = { _vaxlinkOwner: { gridDetail: {} } };
  context.showVaxlinkToast({ ...carried, tradename: 'Carried vaccine' });
  assert.equal(routine.innerHTML, routineBefore);
  context.showVaxlinkToast({
    ...carried,
    lookup_error: 'Catalogue unavailable'
  });
  assert.match(review.innerHTML, /Catalogue unavailable/);
  context.showVaxlinkToast({ ...carried, expiry_flag: 'expiring_soon' });
  assert.match(review.innerHTML, /vl-toast expiring/);
  for (const duplicate of [true, false]) {
    context.showVaxlinkToast({
      lot: 'SAMPLE-LOT',
      _duplicateIgnored: duplicate
    });
    assert.equal(routine.innerHTML.match(/SAMPLE-LOT/g)?.length, 1);
  }
});
