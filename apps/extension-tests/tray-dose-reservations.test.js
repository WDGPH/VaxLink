import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import vm from 'node:vm';
import {
  createBackgroundHarness,
  createContentHarness,
  loadTestCatalogueOverlay,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const key = 'multiple_inject_queue_v1';
const skippedHistoryKey = 'vaxlink_skipped_dose_history_v1';
const chartUrl =
  'https://panorama.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form';
const popup = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/popup.html'
};

function chart(tabId, documentId = `document-${tabId}`) {
  return {
    id: 'vaxlink-test',
    frameId: 0,
    documentId,
    url: chartUrl,
    tab: { id: tabId, url: chartUrl }
  };
}

function tray(rows, options = {}) {
  const harness = createBackgroundHarness(makeTestNvcBundle(), {
    ...options,
    storage: { [key]: rows, ...options.storage }
  });
  return {
    context: harness.context,
    change(sender, operation, id, token, details) {
      return harness.sendMessage(
        {
          action: 'mutateQueue',
          storageKey: key,
          operation,
          payload: { id, ...(token !== undefined && { token }), ...details }
        },
        sender
      );
    },
    get(id) {
      return harness.storageData.get(key).find((row) => row.id === id);
    },
    skippedHistory() {
      return harness.storageData.get(skippedHistoryKey);
    }
  };
}

test('an exact expired batch blocks a saved dose even if current product details are incomplete', async () => {
  const freshExpiry = '2099-12-31';
  const old = {
    id: 'old',
    lot: 'SAMPLE',
    tradename: 'GARDASIL',
    dose_tracking: 'single_use',
    barcode_expiry: freshExpiry,
    nvc_lot_expiry: freshExpiry,
    inventory_expiry: freshExpiry,
    expiry_flag: 'valid'
  };
  const { change, get, context } = tray([old]);
  context.lookupVaccineInfo = async () => ({
    nvc_product_status: 'unidentified',
    nvc_lot_status: 'matched',
    lot_expiry: '2001-01-01',
    errorCategory: 'incomplete'
  });
  const first = await change(chart(1), 'reserve_dose', old.id, randomUUID());
  assert.match(first.error, /expired/);
  assert.equal(get(old.id).dose_reservations, undefined);
  assert.equal(get(old.id).barcode_expiry, freshExpiry);
  assert.equal(get(old.id).nvc_lot_expiry, '2001-01-01');
  assert.equal(get(old.id).expiry_flag, 'expired');

  context.lookupVaccineInfo = async () => ({
    nvc_product_status: 'unavailable',
    nvc_lot_status: 'unavailable'
  });
  const retry = await change(chart(1), 'reserve_dose', old.id, randomUUID());
  assert.match(retry.error, /expired/);
  assert.equal(get(old.id).dose_reservations, undefined);
});

test('an offline tray scan needs presentation evidence for a shared DIN or ambiguous GTIN', async () => {
  const old = {
    id: 'old',
    lot: 'SAMPLE',
    tradename: 'VAQTA adult',
    gtin: '00067055042997',
    din: '02229702',
    dose_tracking: 'single_use'
  };
  const other = {
    ...old,
    id: 'other',
    gtin: '09504000059118',
    din: '02374485',
    tradename: 'GARDASIL'
  };
  const unverified = [
    old,
    { ...old, id: 'gtin', din: '' },
    { ...old, id: 'no-gtin', gtin: '', tradename: 'Priorix' },
    { ...old, id: 'din', gtin: other.gtin },
    { ...old, id: 'name', gtin: other.gtin, din: '', name: 'DIN: 02229702' },
    { ...old, id: 'alias', gtin: other.gtin, din: '', drug_code: '02243676' }
  ];
  const { change, get, context } = tray([...unverified, other]);
  context.lookupVaccineInfo = async () => ({
    nvc_product_status: 'unavailable',
    nvc_lot_status: 'unavailable'
  });
  for (const scan of unverified) {
    const blocked = await change(
      chart(1),
      'reserve_dose',
      scan.id,
      randomUUID()
    );
    assert.match(blocked.error, /verify the vaccine presentation/);
    assert.deepEqual(get(scan.id), scan);
  }
  assert.equal(
    (await change(chart(1), 'reserve_dose', other.id, randomUUID())).reserved,
    true
  );
});

test('an offline tray uses packaged presentation rules and preserves verified evidence', async () => {
  const scan = {
    id: 'scan',
    lot: 'SAMPLE',
    tradename: 'Sample vaccine',
    gtin: '09504000059118',
    din: '01234567',
    dose_tracking: 'single_use'
  };
  const resolved = {
    ...scan,
    id: 'resolved',
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'missing',
    nvc_concept_code: '123456789'
  };
  const overlay = loadTestCatalogueOverlay();
  const record = overlay.entry
    .find(({ resource }) => resource.id === 'vaxlink-gtin')
    .resource.concept.find(({ property }) =>
      property.some(
        ({ code, valueCode }) =>
          code === 'intent' && valueCode === 'disambiguation'
      )
    );
  record.property.find(
    ({ code }) => code === 'drugIdentificationNumber'
  ).valueCoding.code = scan.din;
  const invalid = loadTestCatalogueOverlay();
  invalid.entry[0].resource.concept[0].property = [];
  for (const catalogueOverlay of [overlay, invalid, null]) {
    const { change, context } = tray([scan, resolved], { catalogueOverlay });
    context.lookupVaccineInfo = async () => ({
      nvc_product_status: 'unavailable',
      nvc_lot_status: 'unavailable'
    });
    const blocked = await change(
      chart(1),
      'reserve_dose',
      scan.id,
      randomUUID()
    );
    assert.match(blocked.error, /verify the vaccine presentation/);
    assert.equal(
      (await change(chart(1), 'reserve_dose', resolved.id, randomUUID()))
        .reserved,
      true
    );
  }
});

test('use checks a newly listed conflicting batch without borrowing its expiry', async () => {
  const old = {
    id: 'old',
    lot: 'SAMPLE',
    gtin: '00067055042997',
    tradename: 'VAQTA Pediatric',
    scanned_at: '2026-11-30T12:00:00.000Z',
    barcode_expiry: '2099-12-31',
    dose_tracking: 'single_use',
    nvc_product_status: 'resolved',
    nvc_lot_status: 'missing',
    nvc_product_source: 'gtin',
    nvc_concept_code: '6891000087102',
    nvc_gtin_din: '02229702'
  };
  const { change, get, context } = tray([old]);
  context.lookupVaccineInfo = async (lot, { gtin }) => {
    assert.equal(lot, old.lot);
    assert.equal(gtin, old.gtin);
    return { ...old, nvc_lot_status: 'conflict', lot_expiry: '2001-01-01' };
  };
  const reply = await change(chart(1), 'reserve_dose', old.id, randomUUID());
  assert.match(reply.error, /disagree/);
  assert.equal(get(old.id).dose_reservations, undefined);
  assert.equal(get(old.id).nvc_lot_status, 'conflict');
  assert.equal(get(old.id).nvc_lot_expiry, '');
  assert.equal(get(old.id).gtin, old.gtin);
  assert.equal(get(old.id).scanned_at, old.scanned_at);
  assert.equal(get(old.id).barcode_expiry, old.barcode_expiry);
});

test('use retains an independent inventory expiry without marking it as a barcode date', async () => {
  const expiry = new Date();
  expiry.setDate(expiry.getDate() + 1);
  const old = {
    id: 'old',
    lot: 'SAMPLE',
    tradename: 'GARDASIL',
    dose_tracking: 'single_use',
    inventory_expiry: expiry.toLocaleDateString('en-US')
  };
  const { change, context } = tray([old]);
  context.lookupVaccineInfo = async () => ({
    tradename: 'GARDASIL',
    nvc_concept_code: 'fictional',
    nvc_product_status: 'resolved',
    nvc_product_source: 'lot',
    nvc_lot_status: 'matched',
    lot_expiry: '2099-12-31'
  });
  const reply = await change(chart(1), 'reserve_dose', old.id, randomUUID());
  assert.equal(reply.reserved, true, reply.error);
  assert.equal(reply.record.inventory_expiry, old.inventory_expiry);
  assert.equal(reply.record.barcode_expiry, '');
  assert.equal(reply.record.nvc_lot_expiry, '2099-12-31');
  assert.equal(reply.record.expiry_days_remaining, 1);
});

test('only one chart reserves the last dose and a possible write requires review', async () => {
  const row = { id: 'one', lot: 'LOT1', dose_tracking: 'single_use' };
  const { change, get } = tray([row]);
  const first = randomUUID();
  const second = randomUUID();
  const [accepted, blocked] = await Promise.all([
    change(chart(1), 'reserve_dose', 'one', first),
    change(chart(2), 'reserve_dose', 'one', second)
  ]);
  assert.equal(accepted.reserved, true);
  assert.match(blocked.error, /already in use in another chart/);
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'one', first)).reserved,
    true
  );
  assert.equal(get('one').dose_reservations.length, 1);

  // Silence from the chart cannot distinguish an untouched form from a write.
  assert.equal(
    (await change(chart(2), 'review_dose', 'one', first, { used: false }))
      .success,
    false
  );
  assert.equal(
    (await change(chart(1, 'replacement-form'), 'consume', 'one', first))
      .success,
    false
  );
  assert.equal((await change(popup, 'consume', 'one')).success, false);
  assert.equal((await change(popup, 'remove', 'one')).success, false);
  assert.equal(
    (
      await change(popup, 'setDoseCount', 'one', undefined, {
        expected: JSON.stringify(['single_use', null, null]),
        quantity: 2
      })
    ).success,
    false
  );

  assert.equal(
    (await change(chart(1), 'stop_dose', 'one', first, { written: false }))
      .success,
    true
  );
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'one', second)).reserved,
    true
  );
  await change(chart(2), 'stop_dose', 'one', second, { written: true });
  await change(chart(2), 'stop_dose', 'one', second, { written: false });
  assert.match(
    (await change(chart(1), 'reserve_dose', 'one', first)).error,
    /Check the immunization record/
  );
  assert.equal(
    (await change(chart(1), 'review_dose', 'one', second, { used: true }))
      .success,
    true
  );
  assert.equal(get('one'), undefined);
});

test('verified chart use consumes its reserved count once and preserves other owners', async () => {
  const { change, get } = tray([
    { id: 'two', lot: 'LOT2', remaining_doses: 2 }
  ]);
  const first = randomUUID();
  const second = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'two', first)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'two', second)).reserved,
    true
  );
  assert.equal((await change(chart(1), 'consume', 'two', first)).success, true);
  assert.equal(get('two').remaining_doses, 1);
  assert.equal(get('two').dose_reservations[0].token, second);
  assert.equal(
    (await change(chart(1), 'consume', 'two', first)).success,
    false
  );
  assert.equal(
    (await change(chart(2), 'consume', 'two', second)).success,
    true
  );
  assert.equal(get('two'), undefined);
});

test('disabling tray draining preserves quantities and releases only the verified reservation', async () => {
  const preference = 'vaxlink_drain_immunization_tray_v1';
  const { change, get, context } = tray(
    [
      { id: 'one', lot: 'LOT1', remaining_doses: 1 },
      { id: 'two', lot: 'LOT2', remaining_doses: 2 }
    ],
    { storage: { [preference]: false } }
  );
  const last = randomUUID();
  const first = randomUUID();
  const otherChart = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'one', last)).reserved,
    true
  );
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'two', first)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'two', otherChart)).reserved,
    true
  );

  const result = await change(chart(1), 'consume', 'one', last);
  assert.equal(result.success, true);
  assert.equal(result.deducted, false);
  assert.equal(result.consumed.id, 'one');
  assert.equal(get('one').remaining_doses, 1);
  assert.equal(get('one').dose_reservations, undefined);
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'one', last)).restored,
    false
  );
  assert.equal((await change(chart(1), 'consume', 'two', first)).success, true);
  assert.equal(get('two').remaining_doses, 2);
  assert.equal(get('two').dose_reservations.length, 1);
  assert.equal(get('two').dose_reservations[0].token, otherChart);
  assert.equal(
    (await change(chart(1), 'consume', 'two', first)).success,
    false
  );

  await context.setStorage({ [preference]: true });
  assert.equal(
    (await change(chart(2), 'consume', 'two', otherChart)).success,
    true
  );
  assert.equal(get('two').remaining_doses, 1);
  assert.equal(get('two').dose_reservations, undefined);
});

test('verified deductions restore exactly once, including while another chart holds a dose', async () => {
  const { change, get } = tray([
    { id: 'two', lot: 'LOT2', total_doses: 2, remaining_doses: 2 }
  ]);
  const first = randomUUID();
  const other = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'two', first)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'two', other)).reserved,
    true
  );
  assert.equal(
    (await change(chart(1), 'consume', 'two', first)).deducted,
    true
  );
  assert.equal(get('two').remaining_doses, 1);

  for (const [sender, id] of [
    [popup, 'two'],
    [chart(2), 'two'],
    [chart(1, 'replacement-form'), 'two'],
    [chart(1), 'another-dose']
  ])
    assert.equal(
      (await change(sender, 'restore_verified_dose', id, first)).success,
      false
    );

  const restored = await Promise.all([
    change(chart(1), 'restore_verified_dose', 'two', first),
    change(chart(1), 'restore_verified_dose', 'two', first)
  ]);
  assert.ok(restored.every((reply) => reply.restored));
  assert.equal(get('two').remaining_doses, 2);
  assert.equal(get('two').dose_reservations.length, 1);
  assert.equal(get('two').dose_reservations[0].token, other);

  const later = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'two', later)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'consume', 'two', other)).deducted,
    true
  );
  assert.equal(
    (await change(chart(1), 'consume', 'two', later)).deducted,
    true
  );
  assert.equal(get('two'), undefined);
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'two', first)).restored,
    false
  );

  assert.equal(
    (await change(chart(2), 'restore_verified_dose', 'two', other)).restored,
    true
  );
  assert.equal(get('two').remaining_doses, 1);
  assert.equal(get('two').total_doses, 2);
  assert.equal(get('two').dose_reservations, undefined);
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'two', later)).restored,
    true
  );
  assert.equal(get('two').remaining_doses, 2);
});

test('explicit tray changes supersede verified dose restoration', async () => {
  const { change, get, context } = tray([
    { id: 'one', lot: 'LOT1', dose_tracking: 'single_use' },
    { id: 'two', lot: 'LOT2', total_doses: 2, remaining_doses: 2 }
  ]);
  const first = randomUUID();
  const second = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'one', first)).reserved,
    true
  );
  assert.equal(
    (await change(chart(1), 'consume', 'one', first)).deducted,
    true
  );
  assert.equal(get('one'), undefined);
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'one', first)).restored,
    true
  );
  assert.equal(get('one').dose_tracking, 'single_use');
  assert.equal(get('one').dose_reservations, undefined);

  const rescan = randomUUID();
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'one', rescan)).reserved,
    true
  );
  assert.equal(
    (await change(chart(1), 'consume', 'one', rescan)).deducted,
    true
  );
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'one', first)).restored,
    false
  );

  assert.equal(
    (await change(chart(2), 'reserve_dose', 'two', second)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'consume', 'two', second)).deducted,
    true
  );
  assert.equal(
    (
      await change(popup, 'setDoseCount', 'two', undefined, {
        expected: JSON.stringify([null, 2, 1]),
        quantity: 3
      })
    ).success,
    true
  );
  assert.equal(
    (await change(chart(2), 'restore_verified_dose', 'two', second)).restored,
    false
  );
  assert.equal(get('two').remaining_doses, 3);

  assert.equal(
    (
      await change(popup, 'clear', undefined, undefined, {
        expectedRows: [context.VaxLinkTrayDoses.trayClearRow(get('two'))]
      })
    ).success,
    true
  );
  assert.equal(
    (await change(chart(1), 'restore_verified_dose', 'one', rescan)).restored,
    false
  );
  assert.equal(get('one'), undefined);
});

test('a failed tray write leaves both the dose and its recovery token available to retry', async () => {
  let refuseWrite = false;
  const { change, get } = tray(
    [{ id: 'one', lot: 'LOT1', dose_tracking: 'single_use' }],
    { failStorageSet: (values) => refuseWrite && key in values }
  );
  const original = chart(1);
  const token = randomUUID();
  await change(original, 'reserve_dose', 'one', token);
  refuseWrite = true;
  assert.equal(
    (await change(original, 'consume', 'one', token)).success,
    false
  );
  assert.equal(get('one').dose_reservations[0].token, token);
  assert.equal(
    (await change(original, 'restore_verified_dose', 'one', token)).restored,
    false
  );

  refuseWrite = false;
  assert.equal(
    (await change(original, 'consume', 'one', token)).deducted,
    true
  );
  refuseWrite = true;
  assert.equal(
    (await change(original, 'restore_verified_dose', 'one', token)).success,
    false
  );
  assert.equal(get('one'), undefined);

  refuseWrite = false;
  assert.equal(
    (await change(original, 'restore_verified_dose', 'one', token)).restored,
    true
  );
  assert.equal(get('one').dose_reservations, undefined);
});

test('an uncounted dose requires a reservation unless pinned', async () => {
  const { change, get } = tray([{ id: 'one', lot: 'LOT2' }]);
  const token = randomUUID();
  const reserved = await change(chart(1), 'reserve_dose', 'one', token);
  assert.equal(reserved.reserved, true);
  assert.equal(reserved.record.dose_tracking, 'single_use');
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'one', randomUUID())).success,
    false
  );
  assert.equal(
    (await change(chart(1), 'consume', 'one', token)).deducted,
    true
  );
  assert.equal(get('one'), undefined);
});

test('pinned rows bypass counting only when the lot is eligible', async () => {
  const rows = [
    { id: 'pinned', lot: 'LOT1', dose_tracking: 'retained' },
    { id: 'lotless', tradename: 'Priorix', dose_tracking: 'retained' },
    {
      id: 'expired',
      lot: 'LOT3',
      nvc_lot_expiry: '2020-01-01',
      dose_tracking: 'retained'
    },
    { id: 'reference', lot: 'LOT4', reference_only: true },
    { id: 'missing' }
  ];
  const { change, get } = tray(rows);
  for (const row of rows) {
    const result = await change(chart(1), 'reserve_dose', row.id, randomUUID());
    const usable = row.id === 'pinned';
    assert.equal(result.success, usable);
    if (usable) assert.equal(result.reserved, false);
    assert.deepEqual(get(row.id), row);
  }
  assert.equal(
    (await change(popup, 'reserve_dose', 'pinned', randomUUID())).success,
    false
  );
  assert.equal(
    (
      await change(
        { ...chart(1), documentId: undefined },
        'reserve_dose',
        'pinned',
        randomUUID()
      )
    ).success,
    false
  );
});

test('review of a silent reservation requires confirmation from the original browser document', async () => {
  let originalReply;
  const token = randomUUID();
  const { change, get } = tray(
    [{ id: 'held', lot: 'LOT1', dose_tracking: 'single_use' }],
    {
      tabsApi: {
        sendMessage(tabId, message, options, reply) {
          assert.equal(tabId, 1);
          assert.equal(message.action, 'isDoseReservationActive');
          assert.equal(message.token, token);
          assert.equal(options.documentId, 'document-1');
          reply(originalReply);
        }
      }
    }
  );
  assert.equal(
    (await change(chart(1), 'reserve_dose', 'held', token)).reserved,
    true
  );
  for (const response of [undefined, { active: true }, { active: false }]) {
    originalReply = response;
    const result = await change(chart(2), 'review_dose', 'held', token, {
      used: false
    });
    assert.equal(result.success, response?.active === false);
    assert.equal(!!get('held').dose_reservations, response?.active !== false);
  }
  assert.equal(
    (await change(chart(2), 'reserve_dose', 'held', randomUUID())).reserved,
    true
  );
});

test('popup may answer an explicit review exactly once and cannot release another chart reservation', async () => {
  const pending = randomUUID();
  const active = randomUUID();
  const id = 'held';
  const { change, get } = tray([
    { id, lot: 'SAMPLE', tradename: 'Sample vaccine', remaining_doses: 2 }
  ]);
  assert.equal(
    (await change(chart(1), 'reserve_dose', id, pending)).reserved,
    true
  );
  assert.equal(
    (await change(chart(2), 'reserve_dose', id, active)).reserved,
    true
  );
  await change(chart(1), 'stop_dose', id, pending, { written: true });
  assert.equal(
    (await change(popup, 'review_dose', id, active, { used: false })).success,
    false
  );
  assert.equal(
    (await change(popup, 'review_dose', id, pending, { used: 'true' })).success,
    false
  );
  const replies = await Promise.all([
    change(popup, 'review_dose', id, pending, { used: true }),
    change(popup, 'review_dose', id, pending, { used: true })
  ]);
  assert.equal(replies.filter((reply) => reply.success).length, 1);
  assert.equal(get(id).remaining_doses, 1);
  assert.deepEqual(
    [...get(id).dose_reservations].map((dose) => dose.token),
    [active]
  );
});

test('only the verified last tray use renews one bounded session history entry', async () => {
  const historyKey = 'vaxlink_recent_chart_lots_v1';
  const original = {
    id: 'two',
    tradename: 'Sample vaccine',
    lot: 'LOT',
    barcode_expiry: '2099-12-31',
    remaining_doses: 2
  };
  const earlier = Array.from({ length: 20 }, (_, i) => ({
    ...original,
    id: `recent-${i}`,
    lot: `PRIOR${i}`
  }));
  const sessionStorage = new Map([[historyKey, earlier]]);
  const { change, get } = tray([original], { sessionStorage });
  const first = randomUUID();
  const final = randomUUID();
  await change(chart(1), 'reserve_dose', 'two', first);
  await change(chart(1), 'consume', 'two', first);
  assert.equal(get('two').remaining_doses, 1);
  assert.equal(sessionStorage.get(historyKey), earlier);

  await change(chart(2), 'reserve_dose', 'two', final);
  await change(chart(2), 'consume', 'two', final);
  assert.equal(get('two'), undefined);
  const history = sessionStorage.get(historyKey);
  assert.equal(history.length, 20);
  assert.equal(history[0].lot, 'LOT');
  assert.equal('remaining_doses' in history[0], false);

  const added = await change(
    popup,
    'add_from_history',
    history[0].id,
    undefined,
    {
      confirmed: true
    }
  );
  assert.equal(added.rows.length, 1);
  assert.equal(added.record.lot, original.lot);
  assert.equal(
    (await change(chart(2), 'restore_verified_dose', 'two', final)).restored,
    false
  );
  assert.equal(get('two'), undefined);
});

test('recent lots preserve legacy expiry and lookup confirmation for named vaccines', async () => {
  const historyKey = 'vaxlink_recent_chart_lots_v1';
  const sessionStorage = new Map();
  const { change } = tray(
    [
      {
        id: 'lot-alias',
        name: 'Same',
        lot: ' SAME ',
        dose_tracking: 'single_use'
      },
      {
        id: 'gtin-alias',
        name: '1234',
        gtin: '1234',
        lot: 'Other',
        dose_tracking: 'single_use'
      },
      {
        id: 'named',
        name: 'Sample vaccine',
        lot: 'NAMED',
        expiry: '12/31/2099',
        nvc_lot_matched: true,
        nvc_catalogue_version: 'test-version',
        dose_tracking: 'single_use'
      }
    ],
    { sessionStorage }
  );
  for (const id of ['lot-alias', 'gtin-alias', 'named']) {
    const token = randomUUID();
    assert.equal(
      (await change(chart(1), 'reserve_dose', id, token)).reserved,
      true
    );
    assert.equal((await change(chart(1), 'consume', id, token)).success, true);
  }

  const history = sessionStorage.get(historyKey);
  assert.deepEqual(
    Array.from(history, (vaccine) => vaccine.lot),
    ['NAMED']
  );
  const { record } = await change(
    popup,
    'add_from_history',
    history[0].id,
    undefined,
    { confirmed: true }
  );
  assert.equal(record.inventory_expiry, '2099-12-31');
  assert.equal(record.expiry, '12/31/2099');
  assert.equal(record.nvc_lot_matched, true);
  assert.equal(record.nvc_catalogue_version, 'test-version');
});

test('a skipped scan is restored once by ID even with another scan of the same Lot', async () => {
  const removed = {
    id: 'skipped',
    name: 'Sample vaccine',
    lot: 'SAMPLE',
    barcode_expiry: '2099-01-01',
    dose_tracking: 'single_use',
    remaining_doses: 1,
    total_doses: 1
  };
  const other = { ...removed, id: 'other' };
  let failWrite = true;
  const { change, get, skippedHistory } = tray(
    [
      {
        ...removed,
        locked_resume_order: 1,
        lock_session_id: 'original-session',
        lock_session_tab_id: 33,
        captured_while_locked: true
      },
      other
    ],
    {
      failStorageSet: (values) => failWrite && skippedHistoryKey in values
    }
  );
  const release = async () => {
    const token = randomUUID();
    assert.equal(
      (await change(chart(1), 'reserve_dose', removed.id, token)).success,
      true
    );
    assert.equal(
      (
        await change(chart(1), 'stop_dose', removed.id, token, {
          written: false
        })
      ).success,
      true
    );
    return token;
  };
  const remove = (sender, releaseToken) =>
    change(sender, 'remove_skipped_dose', removed.id, undefined, {
      expectedSingleUseLot: removed.lot,
      releaseToken
    });
  const restore = (sender) =>
    change(sender, 'restore_skipped_dose', removed.id);
  const oldRelease = await release();
  const currentRelease = await release();
  assert.equal((await remove(popup, currentRelease)).success, false);
  assert.equal(
    (await remove(chart(1, 'replacement'), currentRelease)).success,
    false
  );
  assert.equal((await remove(chart(1), currentRelease)).success, false);
  assert.equal(get(removed.id).captured_while_locked, true);
  assert.equal(skippedHistory(), undefined);

  failWrite = false;
  assert.equal((await remove(chart(1), oldRelease)).success, false);
  assert.equal((await remove(chart(1), currentRelease)).success, true);
  assert.equal(get(removed.id), undefined);
  assert.equal(get(other.id).lot, other.lot);
  assert.deepEqual({ ...skippedHistory()[0] }, removed);

  failWrite = true;
  assert.equal((await restore(popup)).success, false);
  assert.equal(get(removed.id), undefined);
  assert.equal(skippedHistory().length, 1);
  failWrite = false;
  const restored = await Promise.all([restore(popup), restore(chart(1))]);
  assert.equal(restored.filter(({ success }) => success).length, 1);
  assert.deepEqual({ ...get(removed.id) }, removed);
  assert.deepEqual({ ...get(other.id) }, other);
  assert.equal(skippedHistory().length, 0);
});

test('skipped scan removal keeps ambiguous, changed, handled, and non-single rows', async () => {
  const token = randomUUID();
  const dose = {
    id: 'scan',
    lot: 'SAMPLE',
    dose_tracking: 'single_use',
    unused_dose_release: { token, tabId: 1, documentId: 'document-1' }
  };
  for (const rows of [
    [dose, { ...dose }],
    [{ ...dose, lot: 'CHANGED' }],
    [{ ...dose, dose_tracking: 'retained' }],
    [{ ...dose, remaining_doses: 2 }],
    [{ ...dose, total_doses: 2 }],
    [{ ...dose, unused_dose_release: undefined }],
    [{ ...dose, reference_only: true }],
    [{ ...dose, dose_reservations: [{ token: randomUUID(), review: true }] }]
  ]) {
    const { change, get, skippedHistory } = tray(rows);
    assert.equal(
      (
        await change(chart(1), 'remove_skipped_dose', dose.id, undefined, {
          expectedSingleUseLot: dose.lot,
          releaseToken: token
        })
      ).success,
      false
    );
    assert.equal(get(dose.id).lot, rows[0].lot);
    assert.equal(skippedHistory(), undefined);
  }
});

test('a restored scan whose Lot has expired stays blocked from chart entry', async () => {
  const expired = {
    id: 'expired',
    lot: 'SAMPLE',
    dose_tracking: 'single_use',
    barcode_expiry: '2000-01-01'
  };
  const { change, get } = tray([], {
    storage: { [skippedHistoryKey]: [expired] }
  });
  assert.equal(
    (await change(popup, 'restore_skipped_dose', expired.id)).success,
    true
  );
  assert.deepEqual({ ...get(expired.id) }, expired);
  const attempt = await change(
    chart(1),
    'reserve_dose',
    expired.id,
    randomUUID()
  );
  assert.equal(attempt.success, false);
  assert.match(attempt.error, /expired/);
});

test('the chart tray can review a reserved dose and use any remaining dose', async () => {
  function node() {
    return {
      children: [],
      classList: { toggle() {} },
      appendChild(child) {
        this.children.push(child);
      },
      setAttribute() {},
      addEventListener(type, callback) {
        this[type] = callback;
      }
    };
  }

  for (const remaining_doses of [1, 2]) {
    const form = { isConnected: true };
    const list = node();
    const dismiss = {};
    const catalogue = {
      innerHTML: '',
      querySelector: () => dismiss,
      replaceChildren() {
        this.innerHTML = '';
      }
    };
    const { context } = createContentHarness({
      document: { createElement: node, hasFocus: () => false }
    });
    const row = {
      id: 'chosen',
      lot: 'LOT',
      lookup_error_category: 'not_found',
      remaining_doses
    };
    const worker = createBackgroundHarness(makeTestNvcBundle(), {
      storage: { [key]: [row, { ...row, id: 'other', lot: 'OTHER' }] }
    });
    const original = chart(1);
    const first = randomUUID();
    const initial = await worker.sendMessage(
      {
        action: 'mutateQueue',
        storageKey: key,
        operation: 'reserve_dose',
        payload: { id: 'chosen', token: first }
      },
      original
    );
    assert.equal(initial.reserved, true);
    const second = chart(2);
    second.url = second.tab.url = context.location.href;
    context.chrome.runtime.sendMessage = (message, reply) =>
      void worker.sendMessage(message, second).then(reply);

    const useTrayVaccine = context.useTrayVaccine;
    let pending;
    let writes = 0;
    let reviewToken;
    Object.assign(context, {
      list,
      catalogue,
      ensureToastHost() {},
      escapeToastHtml: (text) => text,
      getPanoramaAutofillForm: () => form,
      getPanoramaFormContext: () => ({ kind: 'provider_single', ready: true }),
      getPanoramaMultiStepIndicatorKey: () => '',
      autoFillPanorama() {
        writes += 1;
        return { status: 'pending' };
      },
      useTrayVaccine(...args) {
        pending = useTrayVaccine(...args);
        return pending;
      },
      showDoseReview(row, token) {
        reviewToken = token;
      },
      warnPanoramaEntryBlocked() {}
    });
    vm.runInContext(
      'hudQueueListEl = list; toastCatalogueSlot = catalogue;',
      context
    );
    const [chosen] = worker.storageData.get(key);
    context.renderHudQueueList([chosen], true);
    const controls = list.children[0].children;
    assert.deepEqual(
      controls.map(({ textContent }) => textContent),
      [
        'Vaccine · LOT',
        ...(remaining_doses === 2 ? ['Use'] : []),
        'In progress'
      ]
    );
    assert.equal(catalogue.innerHTML, '');
    assert.equal(
      controls.find((control) => control.textContent === 'In progress')
        .disabled,
      true
    );
    const held = [structuredClone(chosen)];
    held[0].dose_reservations[0].review = true;
    context.renderHudQueueList(held, true);
    list.children
      .at(-1)
      .children.find((control) => control.textContent === 'Review dose')
      .click();
    assert.equal(reviewToken, first);
    assert.equal(
      list.children
        .at(-1)
        .children.some((control) => control.textContent === 'Use'),
      remaining_doses === 2
    );
    const use = controls.find((control) => control.textContent === 'Use');
    assert.equal(use?.disabled, remaining_doses === 2 ? false : undefined);
    if (remaining_doses === 2) {
      use.click({ isTrusted: true });
      assert.equal((await pending).status, 'pending');
      assert.equal(writes, 1);
      assert.equal(worker.storageData.get(key)[0].dose_reservations.length, 2);
      context.clearStaleChartCatalogueNotice();
      assert.match(catalogue.innerHTML, /Contact VaxLink support/);
      assert.match(decodeURIComponent(catalogue.innerHTML), /Lot number: LOT/);
      await context.dismissChartCatalogueNotice(row.id, dismiss);
      const [dismissed, other] = worker.storageData.get(key);
      assert.equal(dismissed.catalogue_notice_dismissed, true);
      assert.equal(other.catalogue_notice_dismissed, undefined);
      assert.equal(catalogue.innerHTML, '');
    } else {
      assert.equal(pending, undefined);
      assert.equal(writes, 0);
      assert.equal(worker.storageData.get(key)[0].dose_reservations.length, 1);
      assert.equal(catalogue.innerHTML, '');
    }
  }
});
