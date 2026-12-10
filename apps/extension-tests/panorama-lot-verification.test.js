import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { createContentHarness } from './helpers/clinic-sim.js';
import { fixture, id, shown } from './helpers/panorama-lot-fixture.js';
import {
  connectMultipleTray,
  multipleChart,
  storageKey
} from './helpers/panorama-multiple-fixture.js';

test('a final reordered assignment may search an empty Lot but preserves a conflicting selection', () => {
  const { context } = createContentHarness();
  const date = '2026/11/24';
  const row = { detailRow: 1, agent: 'rsv', date, entry: { lot: 'TARGET' } };
  const session = {
    rows: [
      row,
      { detailRow: 2, agent: 'other' },
      { detailRow: 3, agent: 'third' }
    ],
    deletedRows: [],
    verifiedThrough: 0
  };
  for (const [selection, action, lotEvidence] of [
    ['', 'fill', 'blank_final'],
    ['other', 'wait', 'conflicting_selection']
  ]) {
    const match = context.matchMultipleDetail(session, {
      agent: 'RSV',
      date,
      step: 2,
      total: 2,
      lot: {
        selection,
        canSearchBlankLot: true,
        nativeOptions: [{ value: 'other', lot: 'OTHER', enabled: true }]
      }
    });
    assert.equal(match.row, row);
    assert.equal(match.decision.action, action);
    assert.equal(match.decision.lotEvidence, lotEvidence);
  }
});

test('Multiple Detail uses grid order when Agent, date and Lot identify the assignment', () => {
  const { context } = createContentHarness();
  const date = '2026/11/24';
  const scanned = (detailRow, lot) => ({
    detailRow,
    agent: 'hpv',
    date,
    entry: { lot },
    record: {}
  });
  const first = scanned(2, 'SAMPLE-1');
  const second = scanned(3, 'SAMPLE-2');
  const mmr = { detailRow: 1, agent: 'mmr', date };
  const otherDate = { ...second, date: '2026/11/25' };
  const manual = { detailRow: 3, agent: 'hpv', date };
  const lot = {
    nativeOptions: [
      { value: 'first', lot: 'SAMPLE-1', enabled: true },
      { value: 'second', lot: 'SAMPLE-2', enabled: true }
    ]
  };
  const detail = { agent: 'HPV', date: '2026-11-24', step: 1, lot };
  const match = (rows, observed = {}, session = {}) =>
    context.matchMultipleDetail(
      { rows, deletedRows: [], verifiedThrough: 0, ...session },
      { ...detail, total: rows.length, ...observed }
    );
  const afterDelete = (rows, observed) =>
    match(rows, observed, { deletedRows: [mmr] });
  for (const [result, scanOrder] of [
    [afterDelete([first, second]), true],
    [afterDelete([first, otherDate]), false],
    [match([mmr, first, otherDate]), false],
    [match([mmr, first, second]), true]
  ]) {
    assert.equal(result.row, first);
    assert.equal(result.decision.action, 'fill');
    assert.equal(result.decision.scanOrder, scanOrder);
  }

  const similar = {
    nativeOptions: [{ value: 'similar', lot: 'SAMPLE1', enabled: true }]
  };
  for (const [result, reason] of [
    [
      afterDelete([first, second], { lot: { ...lot, selection: 'second' } }),
      'detail_lot_unconfirmed'
    ],
    [
      match([mmr, first, otherDate], { lot: similar }),
      'detail_lot_unconfirmed'
    ],
    [afterDelete([first, second], { total: 1 }), 'duplicate_agent'],
    [match([mmr, first, manual]), 'duplicate_agent'],
    [
      match(
        [mmr, first, second],
        { step: 3 },
        { detailReordered: true, verifiedThrough: 1 }
      ),
      'duplicate_agent'
    ]
  ]) {
    assert.notEqual(result.decision.action, 'fill');
    assert.equal(result.decision.matchReason, reason);
  }
});

test('grid carry uses exact enabled Lot evidence on the current widget', () => {
  const { context, state, root, select, panel, label } = fixture();
  const lot = 'SAMPLE-1';
  const field = select(lot, 'lot-option');
  state.controls = [root, field];
  const evidence = () =>
    context.classifyMultipleLot(
      context.readMultipleLot(context.getPanoramaAutofillForm()),
      lot
    );

  assert.equal(evidence(), 'selected');
  label.textContent = 'DIFFERENT';
  assert.equal(evidence(), 'conflicting_selection');
  label.textContent = 'Select';
  field.options[1].text = 'SAMPLE1';
  assert.equal(evidence(), 'conflicting_selection');
  field.options[1].text = lot;
  field.options[1].disabled = true;
  assert.equal(evidence(), 'disabled');

  field.value = '';
  const item = panel(`${id}_panel`, lot);
  root.contains = (node) =>
    node === field || node === state.nodes.get(`${id}_panel`);
  assert.equal(evidence(), 'disabled', 'the native choices take precedence');
  field.options.pop();
  assert.equal(evidence(), 'panel_option');
  context.getPanoramaFundedRadioValue = () => 'NON_PUBLICLY_FUNDED';
  assert.equal(evidence(), 'panel_no_match');
  item.textContent = `N-${lot}`;
  assert.equal(evidence(), 'panel_option');
  item.getAttribute = (name) => (name === 'aria-disabled' ? 'true' : null);
  assert.equal(evidence(), 'panel_unavailable');

  state.controls = [{ ...root, contains: (node) => node === field }, field];
  assert.equal(evidence(), 'panel_unlinked', 'the old panel still has its ID');
});

test('a terminal miss clears the owned filter and closes only the same open Lot menu', () => {
  for (const replaced of [false, true]) {
    const f = fixture();
    const data = f.context.beginPanoramaAutofill({ lot: 'TRAIN' });
    const events = [];
    const filter = {
      value: 'TRAIN',
      dispatchEvent(event) {
        events.push(event.type);
        if (replaced) current = null;
      }
    };
    const panel = {
      contains: (node) => node === filter,
      getBoundingClientRect: shown
    };
    const widget = {
      panel,
      root: { querySelector: () => ({ click: () => events.push('close') }) }
    };
    let current = widget;
    f.context.getPanoramaLotWidget = () => current;
    f.context.KeyboardEvent = f.context.Event;
    data._vaxlinkOwner.lotSearchFilter = filter;
    f.context.closePanoramaLotSearch(data);
    assert.equal(filter.value, '');
    assert.deepEqual(
      events,
      replaced ? ['input'] : ['input', 'keyup', 'close']
    );
  }
});

test('Lot labels distinguish prefix lots and preserve expiry, funding, and punctuation formats', () => {
  const { context } = fixture();
  for (const text of [
    'ABC1',
    'ABC-1 - Exp. 2028-03-31',
    'N-AB/C.1 (Non-Publicly Funded)',
    'N-ABC1 — NPF',
    'ABC1 | Publicly Funded'
  ]) {
    assert.equal(context.panoramaLotLabelMatches(text, 'ABC1'), true, text);
  }
  for (const text of [
    'ABC12',
    'ABC-12 - Exp. 2028-03-31',
    'AB9 (PF)',
    'ABC1 (NPF)',
    'N-ABC1 (Publicly Funded)'
  ]) {
    assert.equal(context.panoramaLotLabelMatches(text, 'ABC1'), false, text);
  }
  const hyphenated = 'ABC1-PF-2 - Exp. 2028-03-31';
  assert.equal(context.panoramaLotLabelMatches(hyphenated, 'ABC1-PF-2'), true);
  assert.equal(context.panoramaLotLabelMatches(hyphenated, 'ABC1'), false);
});

test('only the current widget’s panel can select a Lot, and the click must change its selection', () => {
  const f = fixture();
  const stale = f.panel(`${id}_panel`, 'ABC1');
  assert.equal(f.run('ABC1'), false);
  assert.equal(stale.clicks, 0);

  f.state.nodes.delete(`${id}_panel`);
  const unrelated = f.panel('otherLot_panel', 'ABC1');
  f.state.controls = [f.root];
  assert.equal(f.run('ABC1'), false);
  assert.equal(unrelated.clicks, 0);

  const current = f.panel(`${id}_panel`, 'ABC1');
  f.state.extraPanels.push({ ...f.state.nodes.get(`${id}_panel`) });
  assert.equal(f.run('ABC1'), false);
  assert.equal(current.clicks, 0);
  f.state.extraPanels.length = 0;
  f.state.nodes.set(`${id}_label`, { ...f.label, textContent: 'ABC1' });
  f.label.textContent = 'ABC12';
  assert.equal(f.run('ABC1'), false);
  assert.equal(current.clicks, 1);
  current.click = () => {
    f.label.textContent = 'ABC1 - Exp. 2028-03-31';
  };
  assert.equal(f.run('ABC1'), true);
  assert.equal(unrelated.clicks, 0);
});

test('native confirmation ignores a stale label and re-reads a replaced Lot select', () => {
  const f = fixture();
  f.label.textContent = 'ABC1';
  const incorrect = f.select('ABC12', 'lot-option');
  f.state.controls = [f.root, incorrect];
  assert.equal(f.run('ABC1'), false);
  assert.equal(f.context.hasPanoramaLotSelection('ABC1'), false);

  const original = f.select('ABC1');
  const replacement = f.select('ABC1');
  original.dispatchEvent = ({ type }) => {
    if (type === 'change') {
      original.isConnected = false;
      f.state.controls = [f.root, replacement];
    }
  };
  f.state.controls = [f.root, original];
  assert.equal(f.run('ABC1'), false);
  assert.equal(replacement.value, '');
  assert.equal(f.run('ABC1'), true);
  assert.equal(replacement.value, 'lot-option');
});

test('an exact Lot wins over another spelling and ambiguous fallbacks are refused', () => {
  const f = fixture();
  const select = f.select('AB-123 - Exp. 2028-03-31', 'lot-option');
  select.options.push({ text: 'AB123 - Exp. 2028-03-31', value: 'exact' });
  f.state.controls = [f.root, select];

  assert.equal(f.context.hasPanoramaLotSelection('AB123'), false);
  assert.equal(f.run('AB123'), true);
  assert.equal(select.value, 'exact');
  assert.equal(f.run('AB/123'), false);
  assert.equal(f.context.hasPanoramaLotSelection('AB/123'), false);

  select.options.pop();
  assert.equal(f.run('AB/123'), true);
  assert.equal(select.value, 'lot-option');
});

test('only a unique enabled exact Lot is selectable and verified on the refreshed control', () => {
  const f = fixture();
  const target = '94-SAMPLE';
  const select = f.select(target);
  select.options.unshift({ text: target, value: 'disabled', disabled: true });
  f.state.controls = [f.root, select];
  assert.equal(f.run(target), true);
  assert.equal(select.value, 'lot-option');
  const replacement = f.select(target, 'lot-option');
  f.state.controls = [f.root, replacement];
  f.label.textContent = 'OTHER';
  assert.equal(f.context.hasPanoramaLotSelection(target), false);
  f.label.textContent = target;
  assert.equal(f.context.hasPanoramaLotSelection(target), true);
  replacement.options.push({ text: target, value: 'second' });
  assert.equal(f.context.hasPanoramaLotSelection(target), false);
  replacement.options.pop();
  replacement.options[1].disabled = true;
  assert.equal(f.context.hasPanoramaLotSelection(target), false);
});

function duplicateNativeLot() {
  const f = fixture();
  const lot = '94-SAMPLE';
  const label = lot + ' - Exp. 2099 Aug 31';
  const field = f.select('FIRST-UNRELATED');
  field.options.push(
    { text: label, value: 'first-stock' },
    { text: label, value: 'second-stock' },
    ...Array.from({ length: 20 }, (_, i) => ({
      text: 'OTHER-' + i,
      value: 'other-' + i
    }))
  );
  f.state.controls = [f.root, field];
  const data = f.context.beginPanoramaAutofill({ lot });
  const run = (action) => f.context.runPanoramaAutofill(data, action);
  const fill = (options) =>
    run(() => f.context.tryFillPanoramaLot(lot, options));
  return { ...f, field, lot, fullLabel: label, data, run, fill };
}

test('equivalent native Lot duplicates use the first matching position and require painted readback', () => {
  for (const choice of ['distinct values', 'shared value']) {
    const f = duplicateNativeLot();
    if (choice === 'shared value') f.field.options[3].value = 'first-stock';
    assert.equal(f.fill(), false, 'native selection alone is pending');
    assert.equal(f.field.selectedIndex, 2);
    assert.equal(f.label.textContent, 'Select', 'Panorama owns the label');
    f.label.textContent = f.fullLabel.replace('2099', '2098');
    assert.equal(f.fill(), false, 'a different visible expiry is pending');
    const getLabels = f.root.querySelectorAll;
    f.root.querySelectorAll = () => [];
    assert.equal(f.fill(), false, 'a missing PrimeFaces label is pending');
    f.root.querySelectorAll = getLabels;
    f.label.textContent = f.fullLabel;
    assert.equal(f.fill(), true);
    const owner = f.data._vaxlinkOwner;
    assert.equal(owner.duplicateLotSelection.count, 2);
    assert.equal(f.context.isConfirmedDuplicateLotSelection(owner), true);
    let current = f.field;
    if (choice === 'distinct values') {
      current = f.select('replacement');
      current.options.splice(
        0,
        current.options.length,
        ...f.field.options.map((option) => ({ ...option }))
      );
      current.selectedIndex = 2;
      f.state.controls = [f.root, current];
      assert.equal(
        f.fill(),
        true,
        'the refreshed control kept the chosen value'
      );
    }
    current.selectedIndex = 3;
    assert.equal(f.fill(), false, 'a different selected row may not verify');
    assert.equal(current.selectedIndex, 3, 'do not write over the changed row');
    assert.equal(f.context.isConfirmedDuplicateLotSelection(owner), false);
  }
});

test('an equivalent Lot the form already selected is preserved and identified for warning', () => {
  const f = duplicateNativeLot();
  f.field.selectedIndex = 3;
  f.label.textContent = f.fullLabel;
  f.field.dispatchEvent = () => assert.fail('rewrote an existing selection');
  const warnings = [];
  f.context.showDuplicateLotSelectionWarning = (data) =>
    warnings.push(data._vaxlinkOwner.duplicateLotSelection);
  assert.equal(f.fill(), true);
  assert.equal(warnings.length, 0, 'readback has no warning side effects');
  f.run(() => f.context.showConfirmedDuplicateLotWarning(f.data));
  assert.equal(warnings[0].alreadySelected, true);
  assert.equal(warnings[0].count, 2);
  assert.equal(f.field.selectedIndex, 3);
});

test('different expiry, label, group, or no displayed expiry keeps duplicates ambiguous', () => {
  const changes = [
    ([, , , second]) => {
      second.text = second.text.replace('2099', '2098');
    },
    ([, , , second]) => {
      second.label = 'Different label';
    },
    ([, , , second]) => {
      second.parentElement = {};
    },
    ([, , first, second], lot) => {
      first.text = second.text = lot;
    }
  ];
  for (const change of changes) {
    const f = duplicateNativeLot();
    change(f.field.options, f.lot);
    assert.equal(f.fill(), false);
    assert.equal(f.field.value, '');
  }
});

test('a duplicate panel rescue clicks only once and verifies only its intended native value', () => {
  for (const alternate of [false, true]) {
    const f = duplicateNativeLot();
    assert.equal(f.fill(), false);
    const panelId = `${id}_panel`;
    const items = f.field.options.map((option) =>
      f.panel(panelId, option.text)
    );
    const panel = f.state.nodes.get(panelId);
    panel.querySelectorAll = () => items;
    items[2].click = () => {
      items[2].clicks++;
      f.field.selectedIndex = alternate ? 3 : 2;
      f.label.textContent = f.fullLabel;
    };
    assert.equal(f.fill({ panelRescue: true }), !alternate);
    assert.equal(items[2].clicks, 1);
    assert.equal(items[3].clicks, 0);
    assert.equal(f.fill({ panelRescue: true }), !alternate);
    assert.equal(items[2].clicks, 1, 'never retry the duplicate panel click');
    assert.equal(f.field.selectedIndex, alternate ? 3 : 2);
  }
});

test('a temporary duplicate Lot value during Ajax does not latch a conflict', () => {
  const f = duplicateNativeLot();
  assert.equal(f.fill(), false);
  const readConflict = () =>
    f.run(() => f.context.confirmDuplicateLotConflict(f.data));
  let busy = true;
  f.context.isPrimeFacesAjaxBusy = () => busy;
  f.field.selectedIndex = 3;
  assert.equal(readConflict(), false);
  assert.equal(f.fill(), false);
  assert.equal(f.field.selectedIndex, 3);
  f.field.selectedIndex = 2;
  f.label.textContent = f.fullLabel;
  busy = false;
  assert.equal(readConflict(), false);
  assert.equal(f.fill(), true);
  f.field.selectedIndex = 3;
  assert.equal(readConflict(), true, 'an idle change is a conflict');
  f.field.selectedIndex = 2;
  assert.equal(f.fill(), false, 'a latched conflict cannot restart the fill');
});

test('an attempted duplicate selection cannot restart under a different widget ID', () => {
  const f = duplicateNativeLot();
  assert.equal(f.fill(), false);
  f.root.id = 'replacement:' + id;
  f.field.id = f.root.id + '_input';
  f.label.id = f.root.id + '_label';
  f.field.value = '';
  assert.equal(f.fill(), false);
  assert.equal(f.field.value, '');
  assert.equal(
    f.run(() => f.context.confirmDuplicateLotConflict(f.data)),
    true
  );
});

test('a duplicate native input handler that chooses another row stops the change event', () => {
  const f = duplicateNativeLot();
  const events = [];
  f.field.dispatchEvent = ({ type }) => {
    events.push(type);
    if (type === 'input') f.field.selectedIndex = 3;
  };
  assert.equal(f.fill(), false);
  assert.deepEqual(events, ['input']);
  assert.equal(f.field.selectedIndex, 3);
});

test('Single and Multiple Details keep a listed, unverified Lot for staff review', () => {
  for (const kind of ['provider_single', 'multiple_detail']) {
    const f = fixture();
    f.context.getPanoramaFormContext = () => ({ kind });
    f.context.getPanoramaCurrentAgentSelectionText = () => 'Sample Agent';
    const target = '94-SAMPLE';
    const select = f.select('DIFFERENT');
    select.options.push({ text: target, value: 'disabled', disabled: true });
    f.state.controls = [f.root, select];
    const data = f.context.beginPanoramaAutofill({ lot: target });
    let notice;
    f.context.showVaxlinkToast = (feedback) => (notice = feedback);
    let stopped;
    f.context.runPanoramaAutofill(data, () =>
      f.context.finishLotMiss(
        data,
        () => assert.fail('Already stopped'),
        (reason) => (stopped = reason)
      )
    );
    assert.equal(stopped, 'lot_listed');
    assert.equal(notice._fillFeedback, 'lot_listed');
    assert.equal(select.value, '');
  }
});

test('a changed duplicate stays for staff review even if the refreshed list drops the scanned Lot', () => {
  const f = fixture();
  const field = f.select('OTHER', 'lot-option');
  f.label.textContent = 'OTHER';
  f.state.controls = [f.root, field];
  const data = f.context.beginPanoramaAutofill({ lot: 'SCANNED' });
  Object.assign(data._vaxlinkOwner, {
    duplicateLotSelection: { conflict: true },
    trayDose: { reserved: true },
    writeAttempted: true
  });
  let notice;
  f.context.showVaxlinkToast = (feedback) => (notice = feedback);
  f.context.cleanUpPanoramaLotMiss = () =>
    assert.fail('Cleared the new selection');
  let reason;
  f.context.runPanoramaAutofill(data, () =>
    f.context.finishLotMiss(
      data,
      () => assert.fail('Retried funding or cleanup'),
      (value) => (reason = value)
    )
  );
  assert.equal(reason, 'different_lot_selected');
  assert.equal(notice._fillFeedback, reason);
  assert.equal(notice._doseNeedsReview, true);
  assert.equal(field.value, 'lot-option');
});

test('a retained Lot list is not current evidence while awaiting Agent refresh', () => {
  const f = fixture();
  const target = '94-SAMPLE';
  f.state.controls = [f.root, f.select(target)];
  const data = f.context.beginPanoramaAutofill({ lot: target });
  data._vaxlinkOwner.lotListBeforeRefresh = f.context.readPanoramaLotList();
  assert.equal(f.context.isMatchingPanoramaLotListed(data), false);
  f.state.controls = [f.root, f.select(target)];
  assert.equal(f.context.isMatchingPanoramaLotListed(data), true);
});

test('Multiple Details names a listed Lot when a different Lot is selected', async () => {
  const f = fixture();
  const target = '94-SAMPLE';
  const select = f.select('DIFFERENT', 'lot-option');
  select.options.push({ text: target, value: 'disabled', disabled: true });
  f.state.controls = [f.root, select];
  f.context.createDetailLotDelete = () => null;
  let notice;
  f.context.showCarryProblem = (message) => (notice = message);
  const session = {};
  const detail = { position: 1 };
  const match = {
    row: { entry: { lot: target } },
    input: { review: { expired: true } },
    decision: {
      action: 'review',
      matchReason: 'detail_lot_unconfirmed',
      uniqueExactIdentity: true,
      clearAvailable: true
    }
  };
  await f.context.reviewMultipleDetail(session, detail, match, {
    selection: { field: select, text: 'DIFFERENT' }
  });
  assert.match(
    notice,
    /Panorama shows DIFFERENT\. The scan needs lot 94-SAMPLE\./
  );
  assert.match(
    notice,
    /Lot is listed\. Select it in Panorama and check the selection\./
  );
  assert.equal(select.value, 'lot-option');
});

test('an older Trade-only row waits for the current select to retain its choice', () => {
  const f = fixture();
  const field = f.select('Priorix');
  const replacement = f.select('Priorix');
  field.id = replacement.id =
    'recordImmsForm:immsDetailssection_createImms_tradenameinput:selectOneMenu_input';
  field.dispatchEvent = ({ type }) => {
    if (type !== 'change') return;
    field.isConnected = false;
    f.state.trade = [replacement];
  };
  f.state.trade = [field];
  const data = f.context.beginPanoramaAutofill({ tradename: 'Priorix' });
  const fill = () =>
    f.context.runPanoramaAutofill(data, () =>
      f.context.tryFillPanoramaLotOrTrade(data)
    );
  assert.equal(fill(), false);
  assert.equal(replacement.value, '');
  assert.equal(fill(), true);
  assert.equal(f.context.hasPanoramaLotOrTradeSelection(data), true);
});

test('an older finite Trade-only row reserves before entry and consumes only after Trade readback', async () => {
  const f = fixture();
  const operations = [];
  const { worker } = connectMultipleTray(
    f.context,
    [{ id: 'old-trade', tradename: 'Priorix', remaining_doses: 1 }],
    (message, send) => {
      if (message.action === 'mutateQueue') operations.push(message);
      return send(message);
    }
  );
  f.context.getPanoramaFormContext = () => ({
    kind: 'provider_single',
    ready: true
  });
  f.context.showVaxlinkToast = () => {};
  const trade = f.select('Priorix');
  trade.id =
    'recordImmsForm:immsDetailssection_createImms_tradenameinput:selectOneMenu_input';
  f.state.trade = [trade];
  f.context.isPanoramaImmunizationPage = () => true;
  f.context.hasPanoramaAgentSelection = () => true;
  let verified;
  f.context.schedulePanoramaLotOrTradeSelection = (
    data,
    _delay,
    { finalizeOnResolved }
  ) => {
    assert.equal(
      worker.storageData.get(storageKey)[0].dose_reservations.length,
      1
    );
    assert.equal(finalizeOnResolved, true);
    assert.equal(f.context.hasPanoramaLotOrTradeSelection(data), true);
    verified = data;
  };
  const token = f.context.getScannerDeliveryContext('provider_single', true);
  assert.equal(
    (await f.context.useTrayVaccine('old-trade', token)).status,
    'pending'
  );
  assert.equal(worker.storageData.get(storageKey).length, 1);
  await f.context.finalizeDeferredPanoramaAutofill(verified);
  assert.equal(trade.value, 'lot-option');
  assert.deepEqual(
    operations.map(({ operation }) => operation),
    ['reserve_dose', 'consume']
  );
  assert.equal(operations[0].payload.token, operations[1].payload.token);
  assert.equal(worker.storageData.get(storageKey).length, 0);
});

test('only current product readback permits Date and another refresh stops Time', () => {
  const f = fixture();
  const date = { value: '' };
  const time = { value: '' };
  let agentMatches = false;
  const lot = f.select('ABC1');
  f.state.controls = [f.root, lot];
  const writes = [];
  Object.assign(f.context, {
    isPanoramaImmunizationPage: () => true,
    hasPanoramaAgentSelection: () => agentMatches,
    tryFillPanoramaAgent: () => true,
    getPanoramaFundedRadioValue: () => 'SHOW_ALL',
    schedulePanoramaLotOrTradeSelection() {},
    getPanoramaAdministeredDateTimeFields: () => ({
      dateField: date,
      timeField: time
    }),
    fillPanoramaMaskedTextInput(field, value) {
      writes.push(field);
      field.value = value;
      if (field === date) lot.value = '';
      return true;
    }
  });
  const owned = f.context.beginPanoramaAutofill({ lot: 'ABC1', name: 'MMR' });
  assert.equal(f.context.autoFillPanorama(owned).status, 'pending');
  assert.deepEqual(writes, []);
  assert.equal(lot.value, '');
  agentMatches = true;
  f.context.runPanoramaAutofill(owned, () => {
    assert.equal(f.context.tryFillPanoramaLot(owned.lot), true);
    f.context.fillPanoramaDeferredDetailFields(owned);
  });
  assert.deepEqual(writes, [date]);
  assert.equal(time.value, '');
});

test('an observed refresh can change option text in place on the same Lot widget', () => {
  const f = fixture();
  const select = f.select('ABC1', 'lot-option');
  f.state.controls = [f.root, select];
  const data = f.context.beginPanoramaAutofill({ lot: 'ABC1' });
  data._vaxlinkOwner.lotListBeforeRefresh = f.context.readPanoramaLotList();
  assert.equal(f.context.panoramaDetailProductMatches(data), false);
  select.options[1].text = 'ABC1 - Exp. 2028-03-31';
  assert.equal(f.context.panoramaDetailProductMatches(data), true);
});

test('the current Lot widget distinguishes two funding matches from a sole N- entry', () => {
  const f = fixture();
  let funding = 'SHOW_ALL';
  f.context.getPanoramaFundedRadioValue = () => funding;
  const prefixed = f.select('N-ABC1 - Exp. 2028-03-31');
  f.state.controls = [f.root, prefixed];
  assert.equal(f.run('ABC1'), true);
  assert.equal(prefixed.value, 'lot-option');
  prefixed.value = '';
  funding = 'PUBLICLY_FUNDED';
  assert.equal(f.run('ABC1'), false);
  assert.equal(prefixed.value, '');

  funding = 'SHOW_ALL';
  const publicPanelOption = f.panel(`${id}_panel`, 'ABC1 | Publicly Funded');
  assert.equal(f.run('ABC1'), false);
  assert.equal(prefixed.value, '');
  assert.equal(publicPanelOption.clicks, 0);
  funding = 'NON_PUBLICLY_FUNDED';
  assert.equal(f.run('ABC1'), true);
  assert.equal(prefixed.value, 'lot-option');
});

test('an options change during focus cannot turn a sole funding match into a silent choice', () => {
  const f = fixture();
  const select = f.select('ABC1');
  f.state.controls = [f.root, select];
  select.focus = () => {
    select.options.push({ text: 'N-ABC1', value: 'other-bucket' });
  };
  assert.equal(f.run('ABC1'), false);
  assert.equal(select.value, '');
});

test('Lot cleanup clears a newly selected wrong entry and preserves a staff selection', () => {
  const f = fixture();
  const field = f.select('WRONG', 'lot-option');
  f.state.controls = [f.root, field];
  const data = f.context.beginPanoramaAutofill({ lot: 'INTENDED' });
  const owner = data._vaxlinkOwner;
  const events = [];
  field.dispatchEvent = (event) => events.push(event.type);
  const cleanup = (options) =>
    f.context.runPanoramaAutofill(data, () =>
      f.context.clearPanoramaNonMatchingLot(data, options)
    );

  owner.initialLot = 'WRONG';
  owner.lotSelectionWidgetId = id;
  assert.equal(cleanup({ resetAgent: false }), 'review');
  assert.equal(field.value, 'lot-option');
  owner.initialLot = '';
  owner.lotSelectionWidgetId = undefined;
  assert.equal(cleanup(), 'review');
  assert.equal(field.value, 'lot-option');
  owner.lotSelectionWidgetId = id;
  assert.equal(cleanup(), 'changed');
  assert.equal(field.value, '');
  assert.deepEqual(events, ['input', 'change']);

  const agent = f.select('Owned Agent', 'lot-option');
  agent.dispatchEvent = ({ type }) => {
    if (type === 'change') field.value = '';
  };
  f.context.getPanoramaDetailAgentFields = () => [agent];
  f.context.getPanoramaCurrentAgentSelectionText = () =>
    agent.value ? 'owned agent' : '';
  owner.initialAgent = '';
  owner.filledAgent = 'owned agent';
  owner.lotSelectionWidgetId = undefined;
  field.value = 'lot-option';
  assert.equal(cleanup({ resetAgent: false }), 'changed');
  assert.equal(field.value, '');
  assert.equal(
    agent.value,
    'lot-option',
    'the Agent stays for the alternate search'
  );
  assert.equal(cleanup(), 'changed');
  assert.equal(
    agent.value,
    '',
    'a terminal miss clears an owned Agent even with an empty Lot'
  );
  agent.value = 'lot-option';
  f.label.textContent = 'STALE OTHER LOT';
  assert.equal(cleanup(), 'changed');
  assert.equal(
    agent.value,
    '',
    'a stale Lot label does not keep an owned Agent'
  );
  assert.equal(field.value, '', 'the blank native Lot was left alone');
  f.label.textContent = 'Select';
  owner.initialAgent = 'owned agent';
  agent.value = 'lot-option';
  assert.equal(cleanup(), 'empty');
  assert.equal(
    agent.value,
    'lot-option',
    'a pre-existing Agent stays selected'
  );
});

test('Non-Provider Lot cleanup confirms an absent widget only on the original form', async () => {
  for (const scenario of ['empty', 'ambiguous', 'route revoked', 'new chart']) {
    const f = fixture();
    const field = f.select('MA7115', 'lot-option');
    const agent = f.select('Owned Agent', 'lot-option');
    const [blank] = agent.options.splice(0, 1);
    f.label.textContent = 'MA7115';
    f.state.controls = [f.root, field];
    field.dispatchEvent = ({ type }) => {
      if (type === 'change') agent.options.unshift(blank);
    };
    agent.dispatchEvent = ({ type }) => {
      if (type === 'change')
        f.state.controls =
          scenario === 'ambiguous' ? [f.root, field, field] : [];
    };
    f.context.getPanoramaFormContext = () => ({ kind: 'non_provider_single' });
    f.context.getPanoramaDetailAgentFields = () => [agent];
    f.context.getPanoramaCurrentAgentSelectionText = () =>
      agent.value ? 'Owned Agent' : '';
    f.context.checkPanoramaScannerRoute = async () =>
      scenario !== 'route revoked';
    const data = f.context.beginPanoramaAutofill({ lot: 'RC2256' });
    Object.assign(data._vaxlinkOwner, {
      initialAgent: '',
      initialLot: null,
      filledAgent: 'Owned Agent',
      scannerRoute: {}
    });
    const ticks = [];
    f.context.setTimeout = (callback) => ticks.push(callback);
    const cleanup = f.context.cleanUpPanoramaLotMiss(data, true);
    assert.equal(field.value, '');
    assert.equal(agent.value, 'lot-option');

    if (scenario === 'new chart') {
      const replacement = { ...f.context.getPanoramaAutofillForm() };
      f.context.getPanoramaAutofillForm = () => replacement;
    }
    ticks.shift()();
    await new Promise(setImmediate);
    if (scenario === 'route revoked' || scenario === 'new chart') {
      assert.equal(await cleanup, 'review');
      assert.equal(agent.value, 'lot-option');
      continue;
    }
    assert.equal(agent.value, '');
    ticks.shift()();
    assert.equal(await cleanup, scenario === 'empty' ? 'cleared' : 'review');
  }
});

test('a failed search can leave a pre-existing nonmatching lot unchanged', () => {
  const { context, state, select, label, root } = fixture();
  const field = select('OTHER');
  field.value = 'lot-option';
  label.textContent = 'OTHER';
  state.controls = [root, field];
  context.getPanoramaCurrentAgentSelectionText = () => 'MMR';
  const owner = {
    form: context.getPanoramaAutofillForm(),
    initialLot: 'OTHER',
    initialAgreedLot: 'OTHER',
    initialAgent: 'MMR'
  };
  assert.equal(
    context.lotMissLeftSelectionAlone(owner, 'review', 'TARGET'),
    true
  );
  label.textContent = 'MISMATCH';
  assert.equal(
    context.lotMissLeftSelectionAlone(owner, 'review', 'TARGET'),
    false
  );
  label.textContent = '';
  assert.equal(
    context.lotMissLeftSelectionAlone(owner, 'review', 'TARGET'),
    false
  );
  label.textContent = 'OTHER';
  assert.equal(
    context.lotMissLeftSelectionAlone(owner, 'review', 'OTHER'),
    false
  );
  assert.equal(
    context.lotMissLeftSelectionAlone(
      { ...owner, sawMatchingLot: true },
      'review',
      'TARGET'
    ),
    false
  );
});

test('the clear action requires a visible and editable Lot control', () => {
  const { context, state, select, label, root } = fixture();
  const field = select('OTHER', 'lot-option');
  label.textContent = 'OTHER';
  state.controls = [root, field];
  root.getBoundingClientRect = shown;
  root.getAttribute = () => null;
  root.classList = { contains: () => false };
  const form = context.getPanoramaAutofillForm();
  const clearable = () =>
    context.getClearableGridLot(context.getPanoramaLotWidget(form));
  assert.equal(clearable().field, field);
  field.matches = (selector) => selector === ':disabled';
  assert.equal(clearable(), null);
  field.matches = () => false;
  root.getBoundingClientRect = () => ({ width: 0, height: 0 });
  assert.equal(clearable(), null);
});

test('a carried sole Lot is cleared after a refresh unless staff take over', async () => {
  for (const scenario of ['sole', 'takeover', 'ambiguous', 'repeated']) {
    const f = fixture();
    const field = f.select('WRONG', 'lot-option');
    f.state.controls = [f.root, field];
    const data = f.context.beginPanoramaAutofill({ lot: 'INTENDED' });
    data._vaxlinkOwner.initialLot = 'WRONG';
    const replay = [];
    data._vaxlinkOwner.gridDetail = {
      detailRow: 2,
      onLotCleanup(input, decision, outcome) {
        assert.equal(input.stage, 'lot_cleanup');
        assert.equal(input.row, 2);
        assert.equal(
          f.context.VaxLinkDetailFields.validDetailInput(input),
          true
        );
        assert.doesNotMatch(JSON.stringify(input), /WRONG|INTENDED/);
        replay.push([decision.action, decision.reason, outcome]);
      }
    };
    f.context.matchesGridDetail = () => true;
    if (scenario === 'ambiguous')
      field.options.push({ value: 'other', text: 'ANOTHER' });
    const ticks = [];
    f.context.setTimeout = (cb) => ticks.push(cb);
    const confirmation = f.context.cleanUpPanoramaLotMiss(data, false);
    if (scenario === 'ambiguous') {
      assert.equal(await confirmation, 'review');
      assert.equal(field.value, 'lot-option');
      assert.deepEqual(replay, [['review', 'cleanup_initial_lot', undefined]]);
      continue;
    }
    assert.deepEqual(replay, [
      ['clear', 'cleanup_conflicting_lot', undefined],
      ['clear', 'cleanup_conflicting_lot', 'submitted']
    ]);
    assert.equal(field.value, '');
    const refreshed = f.select('WRONG', 'lot-option');
    f.state.controls = [f.root, refreshed];
    if (scenario === 'takeover') f.context.cancelPanoramaAutofill();
    ticks.shift()();
    await new Promise(setImmediate);
    if (scenario === 'takeover') {
      assert.equal(await confirmation, 'review');
      assert.equal(refreshed.value, 'lot-option');
      assert.equal(replay.at(-1)[2], 'unavailable');
      continue;
    }
    assert.equal(refreshed.value, '');
    if (scenario === 'repeated') refreshed.value = 'lot-option';
    ticks.shift()();
    assert.equal(
      await confirmation,
      scenario === 'repeated' ? 'review' : 'cleared'
    );
    assert.equal(
      replay.at(-1)[2],
      scenario === 'repeated' ? 'unavailable' : 'verified'
    );
  }
});

function wrongDefaultDetail(first = false) {
  const f = fixture();
  const { context, state, select, label, root } = f;
  const form = context.getPanoramaAutofillForm();
  const deleteButton = {
    id: 'form:Bottom_btnRemoveNext',
    form,
    isConnected: true,
    matches: () => false,
    getBoundingClientRect: shown
  };
  const query = form.querySelectorAll;
  form.querySelectorAll = (selector) =>
    selector.includes('btnRemoveNext') ? [deleteButton] : query(selector);
  const outgoing = select('PREVIOUS', 'lot-option');
  const field = select('WRONG', 'lot-option');
  const writes = [];
  const notices = [];
  const releases = [];
  const settle = [];
  const date = '2026/11/24';
  const entry = {
    lot: 'INTENDED',
    date,
    route: {},
    dose: { reserved: false },
    log: (reason) => releases.push(reason)
  };
  const row = { agent: 'mmr', date, entry };
  const other = { agent: 'hpv', date };
  field.options[1].defaultSelected = true;
  field.dispatchEvent = ({ type }) => writes.push([type, field.value]);
  label.textContent = 'WRONG';
  label.isConnected = true;
  label.getBoundingClientRect = root.getBoundingClientRect = shown;
  Object.assign(context, {
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    getPanoramaFormContext: () => ({ kind: 'multiple_detail', ready: true }),
    getPanoramaCurrentAgentSelectionText: () => 'MMR',
    getPanoramaAdministeredDateTimeFields: () => ({
      dateField: { value: date }
    }),
    checkPanoramaScannerRoute: () => true,
    setTimeout(callback, delay) {
      if (delay === 700) settle.push(callback);
    },
    clearTimeout() {},
    showCarryProblem(message, clear, { deleteDetail, retryLot } = {}) {
      notices.push({ message, clear, deleteDetail, retryLot });
    }
  });
  state.controls = [root, outgoing];
  const session = context.beginMultipleSession({
    form,
    rows: [...(first ? [other, row] : [row, other]), { agent: 'hb', date }],
    step: first ? 0 : 1
  });
  if (!first) {
    session.position = '1-of-3';
    session.navigation = {
      form,
      before: '1-of-3',
      after: '2-of-3',
      surface: outgoing,
      until: Infinity,
      report() {}
    };
  }
  state.controls = [root, field];
  state.step = first ? '1-of-3' : '2-of-3';
  return {
    ...f,
    session,
    row,
    entry,
    outgoing,
    field,
    writes,
    notices,
    releases,
    settle,
    observe: () => context.observeMultipleSession()
  };
}

test('first and subsequent Details clear the wrong server default after the label agrees', async () => {
  for (const [first, delayed, restored] of [
    [true, true],
    [false, true],
    [false, false],
    [false, false, 'native'],
    [false, false, 'label']
  ]) {
    const f = wrongDefaultDetail(first);
    if (delayed) {
      f.label.textContent = 'Select';
      await f.observe();
      assert.deepEqual(f.writes, []);
      assert.deepEqual(f.notices, []);
      f.label.textContent = 'WRONG';
    }

    const completing = f.observe();
    await new Promise(setImmediate);
    assert.deepEqual(f.writes, [
      ['input', ''],
      ['change', '']
    ]);
    assert.equal(f.label.textContent, 'Select');
    await f.observe();
    assert.deepEqual(f.notices, [], 'Delete waits for settled readback');
    if (restored === 'native') f.field.value = 'lot-option';
    if (restored === 'label') f.label.textContent = 'WRONG';
    f.settle.shift()();
    await completing;

    const cleared = f.notices.find(({ message }) =>
      /cleared the preselected Lot/.test(message)
    );
    assert.equal(f.field.value, restored === 'native' ? 'lot-option' : '');
    assert.equal(
      typeof cleared?.deleteDetail,
      restored ? 'undefined' : 'function'
    );
    assert.equal(f.outgoing.value, 'lot-option');
    assert.equal(f.row.entry, f.entry, 'keep the dose for Delete');
    assert.equal(f.session.attempted, '', 'no dose fill ran');
  }
});

test('only an incoming sole server default with a unique identity and agreeing label can clear', async () => {
  for (const [cause, change, retryLot] of [
    ['same widget', (f) => (f.session.navigation.surface = f.field)],
    [
      'client choice',
      (f) => (f.field.options[1].defaultSelected = false),
      false
    ],
    ['conflicting label', (f) => (f.label.textContent = 'ANOTHER')],
    ['duplicate identity', (f) => (f.session.rows[2].agent = 'mmr')],
    [
      'scanned Lot offered',
      (f) => f.field.options.push({ text: 'INTENDED', value: 'correct' }),
      true
    ]
  ]) {
    const f = wrongDefaultDetail();
    change(f);
    let routeChecked = false;
    f.context.checkPanoramaScannerRoute = () => {
      routeChecked = true;
      return false;
    };
    await f.observe();
    assert.equal(routeChecked, false, cause);
    assert.deepEqual(f.writes, [], cause);
    assert.equal(f.field.value, 'lot-option', cause);
    if (retryLot !== undefined) {
      assert.equal(typeof f.notices[0].clear, 'function', cause);
      assert.equal(f.notices[0].retryLot, retryLot, cause);
    }
  }
});

test('a delayed label cannot authorize a replaced option or revive ownership', async () => {
  for (const first of [false, true]) {
    const f = wrongDefaultDetail(first);
    f.label.textContent = 'Select';
    await f.observe();
    assert.deepEqual(f.writes, []);
    assert.deepEqual(f.notices, []);
    if (first) f.context.cancelPanoramaAutofill();
    else f.field.options[1] = { ...f.field.options[1] };
    f.label.textContent = 'WRONG';
    const completing = f.observe();
    await new Promise(setImmediate);
    assert.deepEqual(f.writes, []);
    await completing;
  }
});

test('a pending default Lot clear stops if ownership, widget, route or step changes', async () => {
  for (const cause of ['staff', 'widget', 'route', 'step']) {
    const f = wrongDefaultDetail();
    const route = Promise.withResolvers();
    const checking = Promise.withResolvers();
    f.context.checkPanoramaScannerRoute = () => {
      checking.resolve();
      return route.promise;
    };
    const completing = f.observe();
    await Promise.race([checking.promise, completing]);
    assert.deepEqual(f.writes, []);
    await f.observe();
    assert.deepEqual(
      f.notices,
      [],
      'wait for the route before offering Delete'
    );
    if (cause === 'staff') f.context.cancelPanoramaAutofill();
    if (cause === 'widget')
      f.state.controls = [f.root, f.select('WRONG', 'lot-option')];
    if (cause === 'step') {
      f.state.step = '3-of-3';
      await f.observe();
      assert.deepEqual(f.releases, ['detail_navigation_changed']);
      assert.match(
        f.notices[0].message,
        /could not confirm the next immunization/
      );
    }
    route.resolve(cause !== 'route');
    await new Promise(setImmediate);
    assert.deepEqual(f.writes, [], cause);
    await completing;
    assert.equal(f.field.value, 'lot-option', cause);
    if (cause === 'step') assert.equal(f.notices.length, 1);
  }
});

test('explicit grid Use assigns only the chosen dose and leaves it for Details', async () => {
  for (const [tracking, remaining, replace, carryOff] of [
    ['single_use', 1, false],
    ['counted', 2, false],
    ['pinned', null, false],
    ['single_use', 1, true],
    ['counted', 2, false, true]
  ]) {
    const f = fixture();
    const saved = {
      id: 'chosen',
      lot: 'SAMPLE',
      tradename: 'Priorix',
      dose_tracking: tracking,
      remaining_doses: remaining
    };
    const { worker } = connectMultipleTray(f.context, [
      { ...saved, id: 'other' },
      saved
    ]);
    const form = f.context.getPanoramaAutofillForm();
    const row = {
      form,
      isConnected: true,
      getAttribute: (key) => ({ 'data-ri': '1', 'data-rk': 'row-1' })[key],
      getBoundingClientRect: shown
    };
    let agent = '';
    Object.assign(f.context, {
      getPanoramaFormContext: () => ({ kind: 'multiple_grid', ready: true }),
      getPanoramaMultipleGridRows: () => [row],
      getPanoramaMultipleGridRowState: () => ({
        agentText: agent,
        dateText: '2026/11/24'
      }),
      fillPanoramaMultipleGridAgent() {
        assert.equal(
          worker.storageData.get(storageKey)[0].dose_reservations,
          undefined
        );
        if (tracking !== 'pinned')
          assert.equal(
            worker.storageData.get(storageKey)[1].dose_reservations.length,
            1
          );
        f.context.assertPanoramaAutofillWrite();
        agent = 'MMR';
        if (replace) row.isConnected = false;
        return true;
      },
      showVaxlinkToast() {}
    });
    if (carryOff)
      f.context.applyAutofillSettings({
        vaxlink_grid_detail_autofill_v1: false
      });
    const token = f.context.getScannerDeliveryContext('multiple_grid', true);
    const result = await f.context.useTrayVaccine('chosen', token);
    assert.equal(result.status, replace ? 'failed' : 'grid_added');
    if (carryOff) {
      assert.equal(result.carryToDetails, false);
      f.context.handleMultipleFormClick({
        isTrusted: true,
        target: { closest: () => ({ textContent: 'Enter Details', form }) }
      });
      assert.equal(vm.runInContext('activeMultipleSession', f.context), null);
    }
    const rows = worker.storageData.get(storageKey);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].remaining_doses, remaining);
    assert.equal(
      rows[1].dose_reservations?.some((item) => item.review) || false,
      replace
    );
  }
});

test('a different grid row or an added repeat interrupts Enter Details carry', async () => {
  for (const scenario of [
    'before click',
    'during transition',
    'added repeat'
  ]) {
    const chart = await multipleChart({ agents: ['MMR'] });
    const { context } = chart;
    const [row] = context.getPanoramaMultipleGridRows();
    const replacement = { ...row };
    const changeGrid = () => {
      if (scenario === 'added repeat') {
        const anotherRow = {
          ...row,
          getAttribute: (key) => ({ 'data-ri': '1', 'data-rk': 'row-1' })[key]
        };
        const repeated = context.getPanoramaMultipleGridRowState(0);
        context.getPanoramaMultipleGridRowState = () => repeated;
        context.getPanoramaMultipleGridRows = () => [row, anotherRow];
      } else context.getPanoramaMultipleGridRows = () => [replacement];
    };
    const warnings = [];
    context.showVaxlinkToast = (data) => {
      if (data._entryWarning) warnings.push(data._entryWarning);
    };

    if (scenario === 'before click') {
      changeGrid();
      await chart.enterDetails();
    } else {
      assert.equal(chart.clickAction('Enter Details'), true);
      changeGrid();
      await context.observeMultipleSession();
      chart.state.step = '1-of-1';
      context.getPanoramaFormContext = () => ({
        kind: 'multiple_detail',
        ready: true
      });
    }
    await context.observeMultipleSession();
    await new Promise(setImmediate);
    assert.deepEqual(chart.fills, [], scenario);
    assert.equal(chart.saved()[0].remaining_doses, 2, scenario);
    assert.equal(chart.saved()[0].dose_reservations, undefined, scenario);
    if (scenario === 'before click')
      assert.match(warnings[0], /could not match the saved doses to the grid/);
    else assert.deepEqual(warnings, []);
  }
});

test('Enter Details follows the foreground chart and the assigned date', async () => {
  for (const scenario of [
    'toolbar blur',
    'backgrounded',
    'blur after Enter',
    'lock cycle',
    'different date'
  ]) {
    const chart = await multipleChart({ agents: ['MMR'] });
    const { context, windowListeners, documentListeners, worker } = chart;
    const token = chart.saved()[0].dose_reservations[0].token;
    const blur = windowListeners.get('blur')[0];
    const warnings = [];
    context.showVaxlinkToast = (data) => {
      if (data._entryWarning) warnings.push(data._entryWarning);
    };

    if (scenario === 'toolbar blur') {
      blur();
      assert.equal(chart.saved()[0].dose_reservations[0].token, token);
      assert.deepEqual(chart.fills, []);
    }
    if (scenario === 'backgrounded') {
      context.document.visibilityState = 'hidden';
      documentListeners.get('visibilitychange')[0]();
      context.document.visibilityState = 'visible';
    }
    await chart.enterDetails();
    if (scenario === 'blur after Enter') blur();
    if (scenario === 'lock cycle') {
      worker.setIdleState('locked');
      worker.setIdleState('active');
    }
    if (scenario === 'different date') chart.detail.date = '2026/11/23';
    await context.observeMultipleSession();
    await new Promise(setImmediate);

    if (scenario === 'toolbar blur') {
      assert.equal(chart.fills.length, 1);
      assert.equal(chart.saved()[0].dose_reservations[0].token, token);
      await context.finalizeDeferredPanoramaAutofill(chart.fills[0]);
      assert.equal(chart.saved()[0].remaining_doses, 1);
    } else {
      assert.deepEqual(chart.fills, [], scenario);
      assert.equal(chart.saved()[0].remaining_doses, 2, scenario);
    }
    if (scenario === 'different date') {
      assert.equal(chart.saved()[0].dose_reservations[0].token, token);
      context.endMultipleSession();
      await new Promise(setImmediate);
    }
    assert.equal(chart.saved()[0].dose_reservations, undefined, scenario);
    if (scenario === 'lock cycle')
      assert.match(warnings[0], /could not confirm the original chart/);
    else assert.deepEqual(warnings, []);
  }
});

test('a wrong Lot stops the carry and cleanup preserves an interrupted dose for review', async () => {
  for (const scenario of [
    'warn',
    'sole Lot',
    'leave after clear',
    'staff takeover'
  ]) {
    const chart = await multipleChart({ agents: ['MMR'] });
    const { context, state, form, holds } = chart;
    const warnings = [];
    context.showVaxlinkToast = (data) => {
      if (data._entryWarning) warnings.push(data._entryWarning);
    };
    await chart.enterDetails();
    chart.detail.selectedLot = 'DIFFERENT';
    const sole = scenario === 'sole Lot' || scenario === 'leave after clear';
    const field = chart.select('DIFFERENT', 'lot-option');
    if (sole) {
      context.getPanoramaLotWidget = chart.realLotWidget;
      state.controls = [chart.root, field];
      context.setTimeout = (callback, delay) => {
        if (delay === 700) {
          if (scenario === 'leave after clear') state.step = '2-of-2';
          queueMicrotask(callback);
        }
      };
    }

    const staffTakesOver = scenario === 'staff takeover';
    if (staffTakesOver) holds.route = Promise.withResolvers();
    const advancing = context.observeMultipleSession();
    if (staffTakesOver) {
      await new Promise(setImmediate);
      assert.equal(holds.blockedRoutes, 1);
      context.handlePanoramaAutofillUserInteraction({
        isTrusted: true,
        type: 'pointerdown',
        target: {
          closest: (selector) =>
            selector.startsWith('input') ? { form } : null
        }
      });
      holds.route.resolve();
    }
    await advancing;
    await new Promise(setImmediate);
    assert.deepEqual(chart.fills, [], scenario);
    assert.equal(chart.saved()[0].remaining_doses, 2, scenario);
    assert.equal(
      warnings.some((warning) => warning.includes('selected a different lot')),
      ['warn', 'sole Lot'].includes(scenario),
      scenario
    );
    if (sole) assert.equal(field.value, '');
    if (scenario === 'sole Lot') assert.match(warnings.at(-1), /cleared/);
    if (scenario === 'leave after clear')
      assert.equal(chart.saved()[0].dose_reservations[0].review, true);
    else assert.equal(chart.saved()[0].dose_reservations, undefined, scenario);
  }
});

test('manual repeated Agents warn and guard both native Enter Details buttons', () => {
  const { context, documentListeners } = fixture();
  const form = context.getPanoramaAutofillForm();
  let dismiss;
  const closeButton = {};
  const warning = {
    innerHTML: '',
    get firstElementChild() {
      return this.innerHTML || null;
    },
    querySelector(selector) {
      if (selector === '[data-vl-toast-close]') return closeButton;
      assert.equal(selector, '[data-dismiss-repeated-grid]');
      return {
        addEventListener(type, callback) {
          assert.equal(type, 'click');
          dismiss = callback;
        }
      };
    },
    replaceChildren() {
      this.innerHTML = '';
    }
  };
  const agents = ['MMR', 'MMR'];
  const dates = ['2026/11/24', '2026/11/25'];
  const extraDate = { value: '' };
  let inGrid = true;
  let update;
  context.document.body = {};
  context.document.querySelectorAll = (selector) =>
    selector.includes('dataTable_data') ? [extraDate] : [];
  context.document.createElement = () =>
    assert.fail('the warning uses the VaxLink notification area');
  Object.assign(context, {
    repeatedAgentNotice: warning,
    ensureToastHost: () => {},
    isPanoramaMultipleImmunizationGridPage: () => inGrid,
    getPanoramaFormContext: () => ({ kind: 'multiple_grid' }),
    getPanoramaMultipleGridRows: () => rows,
    getPanoramaMultipleGridRowState: (index) => ({
      agentText: agents[index],
      dateText: dates[index]
    }),
    MutationObserver: class {
      constructor(callback) {
        update = callback;
      }
      observe() {}
    }
  });
  vm.runInContext('toastRepeatedAgentSlot = repeatedAgentNotice', context);
  const rows = agents.map((_, index) => ({
    getAttribute: () => String(index),
    getBoundingClientRect: shown
  }));
  const enter = (id) => {
    let blocked = false;
    for (const click of documentListeners.get('click')) {
      click({
        isTrusted: true,
        target: { closest: () => ({ id, form }) },
        preventDefault: () => (blocked = true),
        stopImmediatePropagation() {}
      });
    }
    return !blocked;
  };
  context.watchRepeatedGridAgents();
  const notice = warning.innerHTML;
  assert.match(notice, /class="vl-toast info persistent show" role="status"/);
  assert.match(notice, /same Agent/);
  assert.match(notice, />Keep all rows</);
  assert.doesNotMatch(notice, /Remove row/);
  let confirmations = 0;
  context.window.confirm = (message) => {
    confirmations++;
    assert.match(message, /Continue with repeated agents.*review rows/);
    return false;
  };
  assert.equal(enter('_btnNextPage'), false);
  assert.equal(warning.innerHTML, notice);
  assert.equal(confirmations, 1);
  context.window.confirm = () => {
    dates[1] = '2026/11/26';
    return true;
  };
  assert.equal(
    enter('Bottom_btnNextPage'),
    false,
    'a changed grid needs review'
  );
  context.window.confirm = () => true;
  assert.equal(enter('Bottom_btnNextPage'), true);
  context.window.confirm = () =>
    assert.fail('the unchanged grid was just confirmed');
  assert.equal(enter('_btnNextPage'), true);
  dates[1] = '2026/11/28';
  update();
  context.window.confirm = () => false;
  assert.equal(
    enter('_btnNextPage'),
    false,
    'changing a date needs a new confirmation'
  );
  dismiss({ isTrusted: false });
  assert.equal(warning.innerHTML, notice);
  dismiss({ isTrusted: true });
  assert.equal(warning.innerHTML, '');
  context.window.confirm = () =>
    assert.fail('Keep all rows acknowledged this grid');
  assert.equal(enter('_btnNextPage'), true);
  assert.equal(enter('Bottom_btnNextPage'), true);
  extraDate.value = '2026/11/29';
  update();
  assert.equal(warning.innerHTML, notice);
  context.window.confirm = () => false;
  assert.equal(enter('Bottom_btnNextPage'), false);
  inGrid = false;
  update();
  assert.equal(warning.innerHTML, '');
  inGrid = true;
  update();
  assert.equal(warning.innerHTML, notice);
  agents[1] = 'HPV';
  update();
  assert.equal(warning.innerHTML, '');
  context.window.confirm = () => assert.fail('a unique grid needs no prompt');
  assert.equal(enter('_btnNextPage'), true);
});
