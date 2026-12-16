import assert from 'node:assert/strict';
import test from 'node:test';
import { trayIssue } from '../extension/popup/tray-issues.js';

import {
  ScanQueueManager,
  buildQueueRecord
} from '../extension/popup-inventory.js';

test('buildQueueRecord preserves popup inventory export fields', () => {
  const row = buildQueueRecord(
    {
      scanned_at: '2026-04-01T12:00:00.000Z',
      name: 'Comirnaty',
      tradename: 'Comirnaty',
      generic_name: 'COVID-19 mRNA',
      manufacturer: 'Pfizer',
      gtin: '00012345678901',
      lot: 'LOT-123',
      serial: 'SER-1',
      barcode_expiry: '2099-12-31',
      inventory_expiry: '2099-12-31',
      total_doses: '5',
      din: 'DIN-001',
      dose_value: '0.3',
      dose_unit: 'mL'
    },
    '01000123456789011799123110LOT-12321SER-1'
  );

  assert.equal(row.raw_barcode, '01000123456789011799123110LOT-12321SER-1');
  assert.equal(row.name, 'Comirnaty');
  assert.equal(row.total_doses, 5);
  assert.equal(row.remaining_doses, 5);
  assert.equal(row.drug_code, 'DIN-001');
  assert.equal(row.expiry_flag, 'valid');
  assert.equal(row.expiry_days_remaining > 0, true);
});

test('explicit counts and pinned doses survive Immunization defaults', () => {
  const chart = (data) => buildQueueRecord(data, '', { chartDose: true });
  const pinned = chart({ dose_tracking: 'retained' });
  assert.equal(pinned.dose_tracking, 'retained');
  assert.equal(pinned.remaining_doses, null);
  const counted = chart({ total_doses: '5', remaining_doses: '2' });
  assert.equal(counted.dose_tracking, 'manual');
  assert.equal(counted.remaining_doses, 2);
  assert.equal(buildQueueRecord({ remaining_doses: 0 }).remaining_doses, 0);
});

test('saved rows offer a support draft only for a confirmed catalogue miss', () => {
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { onChanged: { addListener() {} } } };
  try {
    const list = { querySelectorAll: () => [] };
    const manager = new ScanQueueManager({
      storageKey: 'inventory_scan_batch_v1',
      listEl: list,
      summaryEl: {}
    });
    const sample = {
      lot: 'TRAINING&LOT',
      gtin: '00012345678901',
      barcode_expiry: '2099-01-31',
      serial: 'OMIT-SERIAL',
      nvc_catalogue_version: '1.138'
    };
    manager.rows = [
      'initializing',
      'unavailable',
      'incomplete',
      'not_found'
    ].map((category) =>
      buildQueueRecord(
        {
          ...sample,
          lookup_error_category: category,
          lookup_error: category
        },
        'OMIT-RAW-BARCODE'
      )
    );
    manager.render();
    const links = manager.rows.flatMap(
      (row, index) => trayIssue(row, index, false).drafts
    );
    assert.equal(links.length, 1);
    const draft = new URL(links[0][1]);
    assert.equal(draft.pathname, 'innovation@wdgpublichealth.ca');
    assert.equal(draft.searchParams.has('cc'), false);
    assert.equal(
      draft.searchParams.get('subject'),
      'Missing vaccine lot in VaxLink — TRAINING&LOT'
    );
    const body = draft.searchParams.get('body');
    assert.match(body, /VaxLink catalogue overlay/);
    assert.match(body, /GTIN: 00012345678901/);
    assert.match(body, /Expiry date on barcode: 2099-01-31/);
    assert.match(body, /Catalogue version checked: 1\.138/);
    assert.doesNotMatch(body, /OMIT-SERIAL|OMIT-RAW-BARCODE/);
    manager.setRows(
      manager.rows.map((row) => ({ ...row, catalogue_notice_dismissed: true }))
    );
    assert.doesNotMatch(list.innerHTML, /mailto:|class="inventory-lot-report"/);
    assert.equal(
      trayIssue(manager.rows[3], 3, false).drafts[0][0],
      'Report lot'
    );
    manager.setRows([]);
    assert.equal(list.innerHTML, '');
  } finally {
    globalThis.chrome = previousChrome;
  }
});

test('resolved products skip the missing-lot notice only with an explicit passive flag', () => {
  const report = globalThis.VaxLinkNvcLotReport;
  const saved = {
    lot: 'SAMPLE',
    tradename: 'BEYFORTUS',
    nvc_product_status: 'resolved',
    nvc_lot_status: 'missing',
    nvc_product_source: 'gtin_supplement',
    nvc_concept_code: '58301000087109',
    nvc_generic_code: '58531000087106'
  };
  const passive = { ...saved, nvc_passive_immunizing_agent: true };
  assert.equal(report.isCatalogueMiss(passive), true);
  assert.equal(report.showCatalogueMiss(passive), false);
  assert.equal(report.makeDraft(passive), '');
  assert.equal(report.showCatalogueMiss(saved), true);
  for (const flag of [false, null])
    assert.match(
      report.makeDraft({ ...saved, nvc_passive_immunizing_agent: flag }),
      /^mailto:innovation@wdgpublichealth\.ca\?/
    );
});

test('unknown packages offer support with scanned fields and prompts for label details', () => {
  const previousChrome = globalThis.chrome;
  globalThis.chrome = { storage: { onChanged: { addListener() {} } } };
  try {
    const list = { querySelectorAll: () => [] };
    const manager = new ScanQueueManager({
      storageKey: 'inventory_scan_batch_v1',
      listEl: list,
      summaryEl: {}
    });
    const gtin = '09506000134352';
    const data = {
      gtin,
      nvc_product_status: 'unidentified',
      nvc_catalogue_version: '1.142',
      nvc_lot_status: 'missing'
    };
    for (const productOnly of [false, true]) {
      const raw =
        '01' +
        gtin +
        (productOnly ? '' : '1729123110ABC123\x1d21PRIVATE-SERIAL');
      const row = buildQueueRecord(
        {
          ...data,
          lot: productOnly ? '' : 'ABC123',
          barcode_lot_missing: productOnly
        },
        raw
      );
      manager.setRows([row]);
      assert.match(list.innerHTML, /class="tray-tool tray-attention"/);
      assert.doesNotMatch(
        list.innerHTML,
        /mailto:|class="inventory-lot-report"/
      );
      const drafts = () => trayIssue(manager.rows[0], 0, false).drafts;
      assert.deepEqual(
        drafts().map(([action]) => action),
        ['Report product']
      );
      const draft = new URL(drafts()[0][1]);
      assert.equal(draft.pathname, 'innovation@wdgpublichealth.ca');
      assert.equal(draft.searchParams.has('cc'), false);
      const body = draft.searchParams.get('body');
      for (const value of [
        gtin,
        'VaxLink catalogue overlay',
        'Catalogue version checked: 1.142',
        'Product name',
        'Strength and presentation',
        'DIN',
        'Packaging level',
        'Number of units',
        'photo'
      ])
        assert.ok(body.includes(value), value);
      assert.equal(body.includes('Lot on barcode: ABC123'), !productOnly);
      assert.equal(
        body.includes('Expiry on barcode: 2029-12-31'),
        !productOnly
      );
      assert.doesNotMatch(body, /PRIVATE-SERIAL/);
      manager.setRows([{ ...row, raw_barcode: 'name=Private\nlot=ABC123' }]);
      assert.deepEqual(drafts(), []);
      manager.setRows([
        {
          ...row,
          nvc_product_status: 'unavailable',
          nvc_lot_status: 'unavailable'
        }
      ]);
      assert.deepEqual(drafts(), []);
    }
  } finally {
    globalThis.chrome = previousChrome;
  }
});

test('a verified Panorama miss prepares a staff-addressed draft with explicit environment and expiry sources', () => {
  const makeDraft = globalThis.VaxLinkNvcLotReport.makeDraft;
  const row = {
    nvc_lot_matched: true,
    tradename: 'Training vaccine',
    manufacturer: 'Training manufacturer',
    lot: 'TRAINING&LOT',
    gtin: '00012345678901',
    din: '01234567',
    barcode_expiry: '',
    nvc_lot_expiry: '2099-01-31T00:00:00Z',
    nvc_catalogue_version: '1.138',
    expiry: '2099-01-31',
    expiry_source: 'nvc',
    raw_barcode: 'OMIT-RAW-BARCODE',
    serial: 'OMIT-SERIAL'
  };
  for (const training of [false, true]) {
    const draft = new URL(
      makeDraft(row, { panorama: true, training, bothFundingCategories: true })
    );
    assert.equal(draft.pathname, '', 'staff choose the recipient');
    assert.equal(draft.searchParams.get('cc'), 'innovation@wdgpublichealth.ca');
    assert.equal(
      draft.searchParams.get('subject'),
      `Vaccine lot not found in Panorama${training ? ' training' : ''} — TRAINING&LOT`
    );
    const body = draft.searchParams.get('body');
    assert.match(body, /under either funding category/);
    assert.match(body, /Vaccine name: Training vaccine/);
    assert.match(body, /DIN: 01234567/);
    assert.match(body, /Expiry date in catalogue: 2099-01-31/);
    assert.doesNotMatch(
      body,
      /Expiry date on barcode|OMIT-SERIAL|OMIT-RAW-BARCODE/
    );
  }
  assert.equal(
    makeDraft(
      { ...row, lookup_error_category: 'incomplete' },
      { panorama: true }
    ),
    ''
  );
});
