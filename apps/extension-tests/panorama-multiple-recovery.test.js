import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import '../extension/multiple/detail-decision.js';
import {
  multipleChart,
  storageKey
} from './helpers/panorama-multiple-fixture.js';

function startLotWatcher({ context, detail, realFill }) {
  const timers = new Set();
  let now = performance.now();
  Object.assign(context, {
    autoFillPanorama: realFill,
    getPanoramaSelectedAgentTexts: () => [detail.agent],
    getPanoramaAdministeredDateTimeFields: () => ({
      dateField: { value: detail.date },
      timeField: { value: '09:30' }
    }),
    performance: { now: () => now },
    setTimeout(callback, delay) {
      const timer = { callback, at: now + delay };
      timers.add(timer);
      return timer;
    },
    clearTimeout: (timer) => timers.delete(timer)
  });
  async function tick() {
    const timer = [...timers].sort((a, b) => a.at - b.at)[0];
    assert.ok(timer, 'the Lot watcher should still be running');
    timers.delete(timer);
    now = timer.at;
    await timer.callback();
    await new Promise(setImmediate);
  }
  return {
    tick,
    async finish() {
      for (let attempt = 0; attempt < 40 && timers.size; attempt++)
        await tick();
    }
  };
}

test('a selected Lot cannot resolve two remaining rows for the same Agent after Delete', () => {
  const { chooseNextDetailAction } = globalThis.VaxLinkDetailDecision;
  const repeat = {
    agent: 'exact',
    date: true,
    active: true,
    scanned: true
  };
  const { action, reason } = chooseNextDetailAction({
    stage: 'detail',
    step: 1,
    total: 3,
    ready: true,
    identityReady: true,
    deleting: true,
    rows: [
      { row: 2, agent: 'different', active: true },
      { ...repeat, row: 3, lotEvidence: 'selected' },
      { ...repeat, row: 4, lotEvidence: 'conflicting_selection' }
    ],
    removed: [{ agent: 'exact', date: true, uncertain: true }],
    review: {}
  });
  assert.equal(action, 'wait');
  assert.equal(reason, 'duplicate_agent');
});

test('Delete recovery confirms an exact Lot, then releases a counted miss without spending it', async () => {
  const agents = ['MMR', 'HPV', 'MMR', 'HPV'];
  const chart = await multipleChart({ agents });
  const {
    context,
    detail,
    fills,
    saved,
    select,
    state,
    clickAction,
    windowListeners,
    skippedNotices
  } = chart;
  await chart.enterDetails();
  const reservations = saved().map((row) => row.dose_reservations[0].token);
  const history = () => windowListeners.get('popstate')[0]();
  let lot = select('OTHER-LOT', 'lot-option');
  context.getPanoramaLotWidget = () => ({ select: lot });
  context.document.querySelector = (selector) =>
    selector.includes('LotInfo:lotNumberSelect:selectOneMenu_input')
      ? lot
      : null;
  await context.observeMultipleSession();
  assert.deepEqual(fills, []);
  assert.equal(lot.value, 'lot-option', 'the current Lot stays selected');
  assert.equal(clickAction('', 'Bottom_btnRemoveNext'), true);
  state.step = `1-of-${agents.length - 1}`;
  await context.observeMultipleSession();
  assert.deepEqual(fills, [], 'the counter alone does not confirm Delete');
  lot = select('SAMPLE-2');
  lot.options.push({ text: 'SAMPLE-0', value: 'deleted-lot' });
  await context.observeMultipleSession();
  assert.deepEqual(fills, [], 'both offered Lots leave the row ambiguous');
  lot.value = 'lot-option';
  await context.observeMultipleSession();
  await new Promise(setImmediate);
  assert.equal(skippedNotices[0]?.canRemove, false);
  assert.ok(saved().some(({ id }) => id === '0'));
  assert.equal(fills[0]?.lot, 'SAMPLE-2');
  await context.finalizeDeferredPanoramaAutofill(fills[0]);

  assert.equal(clickAction('', 'Bottom_btnApplyAddNext'), true);
  await new Promise(setImmediate);
  history();
  assert.equal(saved()[1].dose_reservations?.length, 1);
  detail.agent = 'HPV';
  state.step = '2-of-3';
  lot = select('OTHER-1');
  for (const index of [2, 3, 4, 5, 6])
    lot.options.push({ text: `OTHER-${index}`, value: `other-${index}` });
  lot.dispatchEvent = () =>
    assert.fail('missing Lot must leave the chart blank');
  const watcher = startLotWatcher(chart);
  const settle = async () => {
    await context.observeMultipleSession();
    await watcher.finish();
  };
  await settle();
  assert.equal(saved()[1].dose_reservations, undefined);
  assert.equal(saved()[1].remaining_doses, 2);
  assert.equal(lot.value, '');
  const unused = vm.runInContext('panoramaAutofillOwner.unusedDose', context);
  assert.equal((await unused)?.id, '1');
  assert.equal(clickAction('', '_btnRemoveNext'), true);
  lot = select('SAMPLE-3', 'lot-option');
  state.step = '2-of-2';
  await context.observeMultipleSession();
  await new Promise(setImmediate);
  history();
  await settle();
  assert.deepEqual(
    skippedNotices.map(({ id, canRemove, token }) => [id, canRemove, token]),
    [
      ['0', false, reservations[0]],
      ['1', false, reservations[1]]
    ]
  );
  assert.deepEqual(
    saved().map(({ remaining_doses }) => remaining_doses),
    [2, 2, 1, 1]
  );
  assert.ok(saved().every(({ dose_reservations }) => !dose_reservations));
});

test('a skipped repeat remains a competing Lot after the intervening Detail verifies', async () => {
  const chart = await multipleChart({ agents: ['MMR', 'HPV', 'MMR'] });
  const { context, detail, fills, saved, state, clickAction } = chart;
  await chart.enterDetails();
  const pending = saved()[2].dose_reservations[0].token;
  assert.equal(clickAction('Delete'), true);
  state.step = '1-of-2';
  detail.agent = 'HPV';
  detail.selectedLot = 'SAMPLE-1';
  chart.replaceDetailSelect();
  await context.observeMultipleSession();
  assert.equal(fills[0]?.lot, 'SAMPLE-1');
  await context.finalizeDeferredPanoramaAutofill(fills[0]);

  assert.equal(clickAction('Next'), true);
  state.step = '2-of-2';
  detail.agent = 'MMR';
  chart.replaceDetailSelect();
  const lot = chart.select('SAMPLE-2');
  lot.options.push({ text: 'SAMPLE-0', value: 'deleted-lot' });
  context.getPanoramaLotWidget = () => ({ select: lot });
  await context.observeMultipleSession();
  assert.equal(fills.length, 1);
  assert.equal(lot.value, '');
  assert.equal(saved()[2].dose_reservations[0].token, pending);
  context.endMultipleSession();
});

async function deleteFirstDetail(chart, { staffTookOver = true } = {}) {
  const {
    context,
    agents,
    detail,
    state,
    enterDetails,
    clickAction,
    skippedNotices,
    windowListeners,
    replaceDetailSelect
  } = chart;
  await enterDetails();
  if (staffTookOver) await context.takeOverMultipleDetail('staff_input');
  assert.equal(clickAction('Delete'), true);
  assert.equal(skippedNotices.length, 0);
  windowListeners.get('popstate')[0]();
  state.step = '1-of-2';
  detail.agent = agents[2];
  replaceDetailSelect();
}

test('Delete leaves the skipped single-use dose until confirmation and keeps scan order for the remaining repeat', async () => {
  const chart = await multipleChart({
    agents: ['HB', 'MMR', 'MMR'],
    singleUse: [0],
    debug: true
  });
  const {
    context,
    detail,
    state,
    fills,
    saved,
    skippedNotices,
    clickAction,
    replaceDetailSelect,
    scanOrderNotices,
    exportDebug
  } = chart;
  await deleteFirstDetail(chart, { staffTookOver: false });
  detail.ready = false;
  await context.observeMultipleSession();
  assert.equal(skippedNotices.length, 0);
  await assert.rejects(
    context.mutateQueueViaBackground(storageKey, 'remove', {
      id: '0',
      expectedSingleUseLot: 'SAMPLE-0'
    }),
    /dose in progress/
  );
  detail.ready = true;
  await context.observeMultipleSession();
  await new Promise(setImmediate);
  assert.deepEqual(
    skippedNotices.map(({ id, canRemove }) => [id, canRemove]),
    [['0', true]]
  );
  assert.ok(saved().some(({ id }) => id === '0'));
  assert.equal(fills[0]?.lot, 'SAMPLE-1');
  await context.finalizeDeferredPanoramaAutofill(fills[0]);
  assert.equal(clickAction('Next'), true);
  state.step = '2-of-2';
  replaceDetailSelect();
  await context.observeMultipleSession();
  assert.equal(fills[1]?.lot, 'SAMPLE-2');
  await context.finalizeDeferredPanoramaAutofill(fills[1]);
  assert.deepEqual(scanOrderNotices, ['1-of-2', '2-of-2']);
  const remove = (lot) =>
    context.mutateQueueViaBackground(storageKey, 'remove', {
      id: '0',
      expectedSingleUseLot: lot
    });
  await assert.rejects(remove('DIFFERENT'), /dose changed/);
  await assert.rejects(
    context.mutateQueueViaBackground(storageKey, 'remove', {
      id: '1',
      expectedSingleUseLot: 'SAMPLE-1'
    }),
    /dose changed/
  );
  await remove('SAMPLE-0');
  assert.deepEqual(
    saved().map((dose) => [dose.id, dose.remaining_doses]),
    [
      ['1', 1],
      ['2', 1]
    ]
  );
  const rows = await exportDebug();
  assert.deepEqual(
    rows
      .filter(
        ({ action, result }) =>
          action === 'delete' && ['selected', 'step_changed'].includes(result)
      )
      .map(({ result, total }) => [result, total]),
    [
      ['selected', 3],
      ['step_changed', 2]
    ]
  );
  assert.ok(
    rows.some(
      ({ event, scanOrder }) => event === 'grid_detail_decision' && scanOrder
    )
  );
});

test('a second Delete cannot resolve two still-competing repeat reservations', async () => {
  const chart = await multipleChart({
    agents: ['HB', 'MMR', 'MMR'],
    debug: true
  });
  const {
    context,
    detail,
    state,
    fills,
    saved,
    clickAction,
    replaceDetailSelect
  } = chart;
  await deleteFirstDetail(chart);
  detail.selectedLot = 'SAMPLE-2';
  await context.observeMultipleSession();
  assert.equal(fills.length, 0);
  assert.equal(saved()[0].dose_reservations, undefined);
  assert.equal(clickAction('Delete'), true);
  state.step = '1-of-1';
  replaceDetailSelect();
  detail.selectedLot = '';
  await context.observeMultipleSession();
  assert.equal(fills.length, 0);
  for (const dose of saved().slice(1)) {
    assert.equal(dose.remaining_doses, 2);
    assert.equal(dose.dose_reservations.length, 1);
  }
  context.endMultipleSession();
  await new Promise(setImmediate);
});

for (const [name, missingLot] of [
  [
    'an exact final Detail can fill the replacement Lot widget after the refresh',
    false
  ],
  [
    'an absent final Lot keeps the chart blank and releases its tray reservation',
    true
  ]
]) {
  test(name, async () => {
    const chart = await multipleChart({
      agents: ['HPV', 'MMR', 'HB'],
      debug: true
    });
    const {
      context,
      detail,
      agents,
      state,
      fills,
      saved,
      clickAction,
      replaceDetailSelect,
      realLotWidget,
      root,
      select,
      exportDebug
    } = chart;
    await deleteFirstDetail(chart);
    await context.observeMultipleSession();
    assert.deepEqual(
      fills.map(({ lot }) => lot),
      ['SAMPLE-2']
    );
    await context.finalizeDeferredPanoramaAutofill(fills[0]);
    assert.equal(clickAction('Next'), true);
    state.step = '2-of-2';
    detail.agent = agents[1];
    replaceDetailSelect();

    // Panorama returned an enabled, blank Lot select containing other lots.
    // The grid can match this detail without proving the dose can be filled.
    const lot = select('OTHER-1 - Exp. 2099-01-31');
    for (const index of [2, 3, 4, 5, 6]) {
      lot.options.push({
        text: `${index === 6 ? 'N-' : ''}OTHER-${index} - Exp. 2099-01-31`,
        value: `other-${index}`
      });
    }
    const writes = [];
    lot.dispatchEvent = (event) => writes.push([event.type, lot.value]);
    let currentLot = lot;
    let ajaxBusy = false;
    state.controls = [root, lot];
    context.document.querySelector = (selector) =>
      selector.includes('LotInfo:lotNumberSelect:selectOneMenu_input')
        ? currentLot
        : null;
    const fundingClicks = [];
    state.funding = ['SHOW_ALL', 'PUBLICLY_FUNDED', 'NON_PUBLICLY_FUNDED'].map(
      (value) => ({
        value,
        checked: false,
        closest: () => ({
          querySelector: () => ({ click: () => fundingClicks.push(value) })
        })
      })
    );
    const feedback = [];
    Object.assign(context, {
      getPanoramaLotWidget: realLotWidget,
      isPrimeFacesAjaxBusy: () => ajaxBusy,
      showVaxlinkToast: (data) => feedback.push(data)
    });
    const { tick, finish } = startLotWatcher(chart);
    assert.equal(context.getPanoramaLotWidget()?.select, lot);
    assert.equal(
      context.classifyMultipleLot(
        context.readMultipleLot(chart.form),
        'SAMPLE-1',
        true
      ),
      'blank_final'
    );
    await context.observeMultipleSession();
    await tick();
    assert.deepEqual(writes, []);
    assert.equal(saved()[1].remaining_doses, 2);
    assert.equal(saved()[1].dose_reservations.length, 1);

    if (!missingLot) {
      // Panorama's partial response can replace the whole detail widget.
      ajaxBusy = true;
      lot.isConnected = false;
      currentLot = select('SAMPLE-1 - Exp. 2099-01-31');
      currentLot.options[1].value = 'requested-lot';
      currentLot.dispatchEvent = (event) =>
        writes.push([event.type, currentLot.value]);
      state.controls = [root, currentLot];
      await tick();
      assert.deepEqual(writes, []);
      assert.equal(saved()[1].remaining_doses, 2);
      ajaxBusy = false;
    }
    await finish();
    assert.deepEqual(fundingClicks, []);
    assert.deepEqual(
      writes,
      missingLot
        ? []
        : [
            ['input', 'requested-lot'],
            ['change', 'requested-lot']
          ]
    );
    assert.deepEqual(
      saved().map(({ remaining_doses }) => remaining_doses),
      [2, missingLot ? 2 : 1, 1]
    );
    assert.equal(saved()[1].dose_reservations, undefined);
    assert.equal(lot.value, '', 'the original Lot select stays untouched');
    if (missingLot) {
      const notice = feedback.find(
        ({ _fillFeedback }) => _fillFeedback === 'lot_not_matched'
      );
      assert.equal(notice?._doseKept, true);
    }

    const rows = await exportDebug();
    const decision = rows.find(
      ({ event, step, reordered }) =>
        event === 'grid_detail_decision' && step === 2 && reordered
    );
    assert.equal(decision?.row, 2);
    assert.equal(decision.lotEvidence, 'blank_final');
    const operation = rows.filter(
      ({ operation }) => operation === decision.operation
    );
    const end = operation.find(({ event }) => event === 'lot_search_end');
    const release = operation.find(({ event }) => event === 'lot_tray_release');
    if (missingLot) {
      const { result, control, count, funding, site } = end;
      assert.deepEqual(
        [result, control, count, funding, site],
        ['target_absent', 'select', 6, '', 'training']
      );
      assert.equal(release?.result, 'released');
      assert.doesNotMatch(JSON.stringify([end, release]), /SAMPLE-1|OTHER-/);
    } else {
      assert.equal(end, undefined);
      assert.equal(release, undefined);
      assert.ok(
        operation.some(
          ({ event, reason }) => event === 'stop' && reason === 'settled'
        )
      );
    }
  });
}
