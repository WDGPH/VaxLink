import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import {
  createBackgroundHarness,
  createContentHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';
import { fixture, id, shown } from './helpers/panorama-lot-fixture.js';

test('a final reordered assignment may use the Lot search, but a conflicting selection prevents carry', () => {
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
  const lot = {
    canSearchBlankLot: true,
    nativeOptions: [{ value: 'other', lot: 'OTHER', enabled: true }]
  };

  const blank = context.matchMultipleDetail(session, {
    agent: 'RSV',
    date,
    step: 2,
    total: 2,
    lot
  });
  assert.equal(blank.row, row);
  assert.equal(blank.lotEvidence, 'blank_final');
  const conflict = context.matchMultipleDetail(session, {
    agent: 'RSV',
    date,
    step: 2,
    total: 2,
    lot: { ...lot, selection: 'other' }
  });
  assert.equal(conflict.row, undefined);
  assert.equal(conflict.lotEvidence, 'conflicting_selection');
});

test('Multiple detail matching uses the grid order only when the remaining identity is supported', () => {
  const { context } = createContentHarness();
  const date = '2026/11/24';
  const first = {
    detailRow: 2,
    agent: 'hpv',
    date,
    entry: { lot: 'SAMPLE-1' },
    record: {}
  };
  const second = {
    detailRow: 3,
    agent: 'hpv',
    date,
    entry: { lot: 'SAMPLE-2' },
    record: {}
  };
  const mmr = { detailRow: 1, agent: 'mmr', date };
  const otherDate = { ...second, date: '2026/11/25' };
  const lot = {
    nativeOptions: [
      { value: 'first', lot: 'SAMPLE-1', enabled: true },
      { value: 'second', lot: 'SAMPLE-2', enabled: true }
    ]
  };
  const detail = { agent: 'HPV', date: '2026-11-24', step: 1, total: 2, lot };
  const afterDelete = { rows: [first, second], deletedRows: [mmr] };
  const cases = [
    ['order agrees after Delete', afterDelete, {}, first, undefined, true],
    [
      'a competing Lot is selected',
      afterDelete,
      { lot: { ...lot, selection: 'second' } },
      undefined,
      'detail_lot_unconfirmed'
    ],
    [
      'the remaining count differs',
      afterDelete,
      { total: 1 },
      undefined,
      'duplicate_agent'
    ],
    [
      'the other row has a different date',
      { ...afterDelete, rows: [first, otherDate] },
      {},
      first,
      undefined,
      false
    ],
    [
      'same-count reorder has an exact Lot',
      { rows: [mmr, first, otherDate] },
      { total: 3 },
      first,
      undefined,
      false
    ],
    [
      'same-count reorder has only a similar Lot',
      { rows: [mmr, first, otherDate] },
      {
        total: 3,
        lot: {
          nativeOptions: [{ value: 'similar', lot: 'SAMPLE1', enabled: true }]
        }
      },
      undefined,
      'detail_lot_unconfirmed'
    ],
    [
      'a manual repeat can compete',
      {
        rows: [mmr, first, { detailRow: 3, agent: 'hpv', date }],
        verifiedThrough: 0
      },
      { total: 3 },
      undefined,
      'duplicate_agent'
    ],
    [
      'the first reordered repeat can follow the original order',
      { rows: [mmr, first, second], verifiedThrough: 0 },
      { total: 3 },
      first,
      undefined,
      true
    ],
    [
      'a missed detail invalidates scan order',
      { rows: [mmr, first, second], detailReordered: true, verifiedThrough: 1 },
      { step: 3, total: 3 },
      undefined,
      'duplicate_agent'
    ]
  ];
  for (const [label, session, changes, row, reason, scanOrder] of cases) {
    const result = context.matchMultipleDetail(
      { deletedRows: [], verifiedThrough: 0, ...session },
      { ...detail, ...changes }
    );
    assert.equal(result.row, row, label);
    assert.equal(result.reason, reason, label);
    if (scanOrder !== undefined)
      assert.equal(result.scanOrder, scanOrder, label);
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
  const key = 'multiple_inject_queue_v1';
  const worker = createBackgroundHarness(makeTestNvcBundle(), {
    storage: {
      [key]: [{ id: 'old-trade', tradename: 'Priorix', remaining_doses: 1 }]
    }
  });
  const operations = [];
  const url = f.context.location.href;
  f.context.chrome.runtime.sendMessage = (message, reply) => {
    if (!reply) return;
    if (message.action === 'mutateQueue') operations.push(message);
    void worker
      .sendMessage(message, {
        id: 'vaxlink-test',
        frameId: 0,
        documentId: 'trade-chart',
        url,
        tab: { id: 45, url }
      })
      .then(reply);
  };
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
    assert.equal(worker.storageData.get(key)[0].dose_reservations.length, 1);
    assert.equal(finalizeOnResolved, true);
    assert.equal(f.context.hasPanoramaLotOrTradeSelection(data), true);
    verified = data;
  };
  const token = f.context.getScannerDeliveryContext('provider_single', true);
  assert.equal(
    (await f.context.useTrayVaccine('old-trade', token)).status,
    'pending'
  );
  assert.equal(worker.storageData.get(key).length, 1);
  await f.context.finalizeDeferredPanoramaAutofill(verified);
  assert.equal(trade.value, 'lot-option');
  assert.deepEqual(
    operations.map(({ operation }) => operation),
    ['reserve_dose', 'consume']
  );
  assert.equal(operations[0].payload.token, operations[1].payload.token);
  assert.equal(worker.storageData.get(key).length, 0);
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
  assert.equal(context.getClearableGridLot(form).field, field);
  field.matches = (selector) => selector === ':disabled';
  assert.equal(context.getClearableGridLot(form), null);
  field.matches = () => false;
  root.getBoundingClientRect = () => ({ width: 0, height: 0 });
  assert.equal(context.getClearableGridLot(form), null);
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

test('Entering or advancing Details clears a server-default wrong Lot only on a unique exact reordered detail', async () => {
  for (const scenario of [
    'default',
    'first detail',
    'first detail with takeover',
    'delayed label',
    'option replaced while waiting',
    'restored default',
    'counter only',
    'client choice',
    'visible mismatch',
    'duplicate identity',
    'target available',
    'staff takeover',
    'Lot replaced',
    'step changes before the clear route returns',
    'route changed'
  ]) {
    const { context, state, select, label, root } = fixture();
    const form = context.getPanoramaAutofillForm();
    const deleteButton = {
      id: 'form:Bottom_btnRemoveNext',
      form,
      isConnected: true,
      matches: () => false,
      getBoundingClientRect: shown
    };
    const queryForm = form.querySelectorAll;
    form.querySelectorAll = (selector) =>
      selector.includes('btnRemoveNext') ? [deleteButton] : queryForm(selector);
    const outgoing = select('PREVIOUS', 'lot-option');
    const field = select('WRONG', 'lot-option');
    const writes = [];
    const notices = [];
    const corrections = [];
    const deletes = [];
    const waits = [];
    const routeCheck = Promise.withResolvers();
    let routeChecks = 0;
    const first = scenario.startsWith('first detail');
    const delayed =
      first ||
      ['delayed label', 'option replaced while waiting'].includes(scenario);
    const shouldClear = [
      'default',
      'first detail',
      'delayed label',
      'restored default'
    ].includes(scenario);
    field.options[1].defaultSelected = scenario !== 'client choice';
    if (scenario === 'target available')
      field.options.push({ text: 'INTENDED', value: 'correct' });
    field.dispatchEvent = (event) => writes.push([event.type, field.value]);
    label.textContent = delayed
      ? 'Select'
      : scenario === 'visible mismatch'
        ? 'ANOTHER'
        : 'WRONG';
    label.isConnected = true;
    label.getBoundingClientRect = shown;
    root.getBoundingClientRect = shown;
    root.getAttribute = () => null;
    root.classList = { contains: () => false };
    state.controls = [root, field];
    state.step = first ? '1-of-3' : '2-of-3';
    const date = '2026/11/24';
    const entry = { lot: 'INTENDED', date, route: {} };
    const row = { agent: 'mmr', date, entry };
    const releaseReasons = [];
    Object.assign(entry, {
      log: (reason) => releaseReasons.push(reason),
      dose: { reserved: false }
    });
    const handoff = {
      form,
      url: context.location.href,
      step: first ? 0 : 1,
      position: first ? '' : '1-of-3',
      rows: [
        row,
        { agent: 'hpv', date },
        { agent: scenario === 'duplicate identity' ? 'mmr' : 'hb', date }
      ],
      deletedRows: [],
      initialDetail: first && {
        surface: outgoing,
        generation: vm.runInContext('panoramaContextGeneration', context)
      },
      navigation: first
        ? null
        : {
            form,
            before: '1-of-3',
            after: '2-of-3',
            surface: scenario === 'counter only' ? field : outgoing,
            until: Infinity,
            report() {}
          }
    };
    if (first) handoff.rows = [handoff.rows[1], row, handoff.rows[2]];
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
      checkPanoramaScannerRoute() {
        return ++routeChecks === 1 ? routeCheck.promise : true;
      },
      setTimeout(callback, delay) {
        if (delay === 700) waits.push(callback);
      },
      clearTimeout() {},
      showCarryProblem(message, clearLot, { deleteDetail, retryLot } = {}) {
        notices.push(message);
        if (clearLot) corrections.push({ retryLot });
        if (deleteDetail) deletes.push(deleteDetail);
      }
    });
    const session = context.beginMultipleSession(handoff);
    Object.assign(session, {
      position: handoff.position,
      initialDetail: handoff.initialDetail,
      navigation: handoff.navigation
    });

    if (delayed) {
      await context.observeMultipleSession();
      assert.equal(routeChecks, 0);
      assert.deepEqual(writes, [], 'wait for the visible label to agree');
      assert.equal(deletes.length, 0, 'no Delete tied to the changing Lot');
      if (scenario === 'option replaced while waiting')
        field.options[1] = { ...field.options[1] };
      if (scenario === 'first detail with takeover')
        context.cancelPanoramaAutofill();
      label.textContent = 'WRONG';
    }
    const advance = context.observeMultipleSession();
    await new Promise(setImmediate);
    if (scenario === 'step changes before the clear route returns') {
      assert.equal(routeChecks, 1);
      state.step = '3-of-3';
      await context.observeMultipleSession();
      assert.deepEqual(releaseReasons, ['detail_navigation_changed']);
      assert.match(notices[0], /could not confirm the next immunization/);
      routeCheck.resolve(true);
      await advance;
      assert.deepEqual(writes, []);
      assert.equal(deletes.length, 0);
      assert.equal(notices.length, 1);
      continue;
    }
    if (shouldClear) {
      await context.observeMultipleSession();
      assert.equal(deletes.length, 0, 'wait for the clear route');
    }
    if (scenario === 'staff takeover') context.cancelPanoramaAutofill();
    if (scenario === 'Lot replaced')
      state.controls = [root, select('WRONG', 'lot-option')];
    routeCheck.resolve(scenario !== 'route changed');
    await new Promise(setImmediate);
    if (shouldClear) {
      assert.deepEqual(writes, [
        ['input', ''],
        ['change', '']
      ]);
      assert.equal(label.textContent, 'Select');
      assert.equal(notices.length, 0, 'wait for Panorama to settle');
      await context.observeMultipleSession();
      assert.equal(deletes.length, 0, 'blank readback alone is not settled');
      if (scenario === 'restored default') {
        field.value = 'lot-option';
        label.textContent = 'WRONG';
      }
      waits.shift()();
    }
    await advance;
    if (shouldClear && scenario !== 'restored default') {
      assert.match(notices[0], /cleared the preselected Lot/);
      assert.equal(deletes.length, 1, 'offer Delete for the settled step');
    } else {
      if (!shouldClear) assert.deepEqual(writes, [], scenario);
      assert.equal(field.value, 'lot-option', scenario);
      assert.ok(notices.every((notice) => !notice.includes('cleared')));
    }
    assert.equal(outgoing.value, 'lot-option', scenario);
    assert.equal(row.entry, entry, 'keep the pending dose for Delete');
    assert.equal(handoff.attempted, undefined, 'no dose fill ran');
    if (scenario === 'target available' || scenario === 'client choice')
      assert.deepEqual(corrections, [
        { retryLot: scenario === 'target available' }
      ]);
  }
});

test('explicit grid Use assigns only the chosen dose and leaves it for Details', async () => {
  const storageKey = 'multiple_inject_queue_v1';
  for (const [tracking, remaining, replace] of [
    ['single_use', 1, false],
    ['counted', 2, false],
    ['pinned', null, false],
    ['single_use', 1, true]
  ]) {
    const f = fixture();
    const saved = {
      id: 'chosen',
      lot: 'SAMPLE',
      tradename: 'Priorix',
      dose_tracking: tracking,
      remaining_doses: remaining
    };
    const worker = createBackgroundHarness(makeTestNvcBundle(), {
      storage: { [storageKey]: [{ ...saved, id: 'other' }, saved] }
    });
    const form = f.context.getPanoramaAutofillForm();
    const row = {
      form,
      isConnected: true,
      getAttribute: (key) => ({ 'data-ri': '1', 'data-rk': 'row-1' })[key],
      getBoundingClientRect: shown
    };
    let agent = '';
    const url = f.context.location.href;
    f.context.chrome.runtime.sendMessage = (message, reply) => {
      if (!reply) return;
      void worker
        .sendMessage(message, {
          id: 'vaxlink-test',
          frameId: 0,
          documentId: 'grid-chart',
          url,
          tab: { id: 42, url }
        })
        .then(reply);
    };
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
    const token = f.context.getScannerDeliveryContext('multiple_grid', true);
    const result = await f.context.useTrayVaccine('chosen', token);
    assert.equal(result.status, replace ? 'failed' : 'grid_added');
    const rows = worker.storageData.get(storageKey);
    assert.equal(rows.length, 2);
    assert.equal(rows[1].remaining_doses, remaining);
    assert.equal(
      rows[1].dose_reservations?.some((item) => item.review) || false,
      replace
    );
  }
});

test('Enter Details carries only the exact grid row and foreground route', async () => {
  const storageKey = 'multiple_inject_queue_v1';
  const lot = 'SAMPLE';
  const date = '2026/11/24';
  for (const scenario of [
    'normal',
    'manual_use',
    'different_date',
    'replace_before',
    'replace_during',
    'duplicate_agent',
    'duplicate_during_transition',
    'different_lot',
    'sole_lot',
    'navigate_during_cleanup',
    'manual_takeover_while_waiting',
    'lock_cycle',
    'toolbar_blur',
    'hidden_before_click',
    'blur_after_click',
    'carry_off'
  ]) {
    const f = fixture();
    const { context, state } = f;
    const url = context.location.href;
    const tab = { id: 42, url, active: true };
    const worker = createBackgroundHarness(makeTestNvcBundle(), {
      tabs: [tab],
      storage: {
        [storageKey]: [
          { id: 'chosen', lot, tradename: 'Priorix', remaining_doses: 2 }
        ]
      }
    });
    const sender = {
      id: 'vaxlink-test',
      frameId: 0,
      documentId: 'grid-chart',
      url,
      tab
    };
    context.chrome.runtime.sendMessage = (message, reply) => {
      const result = worker.sendMessage(message, sender);
      if (reply) void result.then(reply);
      return result;
    };
    const form = context.getPanoramaAutofillForm();
    const makeRow = (index) => ({
      form,
      isConnected: true,
      getAttribute: (key) =>
        ({ 'data-ri': String(index), 'data-rk': `row-${index}` })[key],
      getBoundingClientRect: shown
    });
    let rows = [makeRow(0)];
    let kind = 'multiple_grid';
    let agent = '';
    let productFill;
    const warnings = [];
    const readLot = context.getPanoramaDisplayedLot;
    const soleLot = f.select('DIFFERENT', 'lot-option');
    Object.assign(context, {
      getPanoramaFormContext: () => ({ kind, ready: true }),
      getPanoramaMultipleGridRows: () => rows,
      getPanoramaMultipleGridRowState: () => ({
        agentText: agent,
        dateText: date
      }),
      fillPanoramaMultipleGridAgent() {
        context.assertPanoramaAutofillWrite();
        agent = 'MMR';
        return true;
      },
      getPanoramaCurrentAgentSelectionText: () => agent,
      getPanoramaAdministeredDateTimeFields: () => ({
        dateField: {
          value: scenario === 'different_date' ? '2026/11/23' : date
        }
      }),
      getPanoramaDisplayedLot: (widget) =>
        ['different_lot', 'manual_takeover_while_waiting'].includes(scenario)
          ? 'DIFFERENT'
          : readLot(widget),

      autoFillPanorama(data) {
        productFill = data;
        return { status: 'pending' };
      },
      showVaxlinkToast(data) {
        if (data._entryWarning) warnings.push(data._entryWarning);
      },
      setTimeout(callback, delay) {
        if (delay === 700) {
          if (scenario === 'navigate_during_cleanup') state.step = '2-of-2';
          queueMicrotask(callback);
        }
        return 1;
      },
      clearTimeout() {},
      MutationObserver: class {
        observe() {}
        disconnect() {}
      }
    });
    if (scenario === 'carry_off')
      context.applyAutofillSettings({ vaxlink_grid_detail_autofill_v1: false });
    const choose = await context.useTrayVaccine(
      'chosen',
      context.getScannerDeliveryContext(kind, true)
    );
    assert.equal(choose.status, 'grid_added', scenario);
    assert.equal(choose.carryToDetails, scenario !== 'carry_off', scenario);
    const saved = () => worker.storageData.get(storageKey)[0];
    assert.equal(saved().remaining_doses, 2, scenario);
    const token = saved().dose_reservations?.[0]?.token;

    if (scenario === 'replace_before') rows = [makeRow(0)];
    if (scenario === 'duplicate_agent') rows.push(makeRow(1));
    if (scenario === 'toolbar_blur') {
      f.windowListeners.get('blur')[0]();
      assert.equal(saved().dose_reservations?.[0]?.token, token);
      assert.equal(productFill, undefined);
    }
    if (scenario === 'hidden_before_click') {
      context.document.visibilityState = 'hidden';
      f.documentListeners.get('visibilitychange')[0]();
      context.document.visibilityState = 'visible';
    }
    context.handleMultipleFormClick({
      isTrusted: true,
      target: { closest: () => ({ textContent: 'Enter Details', form }) }
    });
    if (scenario === 'blur_after_click') f.windowListeners.get('blur')[0]();
    if (scenario === 'replace_during') {
      rows = [makeRow(0)];
      await context.observeMultipleSession();
    }
    if (scenario === 'lock_cycle') {
      worker.setIdleState('locked');
      worker.setIdleState('active');
    }
    if (scenario === 'duplicate_during_transition') {
      rows.push(makeRow(1));
      await context.observeMultipleSession();
    }
    kind = 'multiple_detail';
    if (['sole_lot', 'navigate_during_cleanup'].includes(scenario))
      state.controls = [f.root, soleLot];
    state.step = scenario === 'duplicate_agent' ? '1-of-2' : '1-of-1';
    rows = [];
    if (scenario === 'manual_use') {
      const manualToken = context.getScannerDeliveryContext(kind, true);
      assert.equal(
        (await context.useTrayVaccine('chosen', manualToken)).status,
        'pending'
      );
    }
    const advancement = context.observeMultipleSession();
    if (scenario === 'manual_takeover_while_waiting') {
      const lotControl = { form };
      context.handlePanoramaAutofillUserInteraction({
        isTrusted: true,
        type: 'pointerdown',
        target: {
          closest: (selector) =>
            selector.startsWith('input') ? lotControl : null
        }
      });
    }
    await advancement;
    await new Promise(setImmediate);
    assert.equal(
      warnings.some((warning) => warning.includes('selected a different lot')),
      ['different_lot', 'sole_lot'].includes(scenario),
      scenario
    );
    if (
      !['different_lot', 'sole_lot', 'navigate_during_cleanup'].includes(
        scenario
      )
    ) {
      const expected = {
        replace_before:
          'VaxLink could not match the saved doses to the grid. Check the Immunization tray.',
        lock_cycle:
          'VaxLink could not confirm the original chart. Check the chart and the Immunization tray.'
      }[scenario];
      assert.deepEqual(warnings, expected ? [expected] : [], scenario);
    }
    if (
      ['normal', 'manual_use', 'toolbar_blur', 'duplicate_agent'].includes(
        scenario
      )
    ) {
      assert.ok(productFill, scenario);
      assert.equal(
        saved().dose_reservations[0].token === token,
        scenario !== 'manual_use',
        scenario
      );
      await context.finalizeDeferredPanoramaAutofill(productFill);
      assert.equal(saved().remaining_doses, 1, scenario);
    } else {
      assert.equal(productFill, undefined, scenario);
      assert.equal(saved().remaining_doses, 2, scenario);
    }
    if (scenario === 'different_date') {
      assert.equal(saved().dose_reservations[0].token, token);
      context.endMultipleSession();
      await new Promise(setImmediate);
    }
    if (['sole_lot', 'navigate_during_cleanup'].includes(scenario)) {
      assert.equal(soleLot.value, '');
      if (scenario === 'sole_lot') {
        assert.match(warnings.at(-1), /cleared/);
        assert.equal(saved().dose_reservations, undefined);
      } else assert.equal(saved().dose_reservations[0].review, true);
    } else assert.equal(saved().dose_reservations, undefined, scenario);
  }
});

test('manual repeated Agents warn and guard both native Enter Details buttons', () => {
  const { context, documentListeners } = fixture();
  const form = context.getPanoramaAutofillForm();
  let dismiss;
  const warning = {
    innerHTML: '',
    get firstElementChild() {
      return this.innerHTML || null;
    },
    querySelector(selector) {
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
