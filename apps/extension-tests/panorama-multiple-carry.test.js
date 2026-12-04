import assert from 'node:assert/strict';
import test from 'node:test';
import { popupSender } from './helpers/clinic-sim.js';
import {
  date,
  multipleChart,
  storageKey
} from './helpers/panorama-multiple-fixture.js';

test('Reset releases grid reservations so staff can clear the tray', async () => {
  const { context, form, saved, fills, worker, exportDebug } =
    await multipleChart({
      debug: true
    });
  const clear = () =>
    worker.sendMessage(
      {
        action: 'mutateQueue',
        storageKey,
        operation: 'clear',
        payload: {
          expectedRows: saved().map(context.VaxLinkTrayDoses.trayClearRow)
        }
      },
      popupSender
    );
  const reset = (isTrusted, ownerForm) =>
    context.handleMultipleFormClick({
      isTrusted,
      target: { closest: () => ({ value: 'Reset', form: ownerForm }) }
    });
  reset(false, form);
  reset(true, {});
  assert.ok(saved().every((row) => row.dose_reservations?.length === 1));
  assert.match((await clear()).error, /reserved doses.*original chart/);
  reset(true, form);
  await new Promise(setImmediate);
  assert.ok(saved().every((row) => !row.dose_reservations));
  assert.equal(saved().length, 3);
  assert.equal(fills.length, 0);
  const rows = await exportDebug();
  const actions = rows.filter(({ event }) => event === 'multiple_form_action');
  assert.equal(actions.length, 1);
  assert.equal(actions[0].action, 'reset');
  assert.equal(actions[0].result, 'selected');
  assert.equal((await clear()).clearedCount, 3);
  assert.equal(saved().length, 0);
});

test('Finish reports selection without starting another Detail or handling Save', async () => {
  const {
    context,
    form,
    saved,
    state,
    fills,
    enterDetails,
    clickAction,
    exportDebug
  } = await multipleChart({ agents: ['MMR'], debug: true });
  const top = 'recordImmsForm:_btnApplyAddNext';
  const bottom = 'recordImmsForm:Bottom_btnApplyAddNext';
  const click = (isTrusted, id, textContent, ownerForm = form) =>
    context.handleMultipleFormClick({
      isTrusted,
      target: { closest: () => ({ id, textContent, form: ownerForm }) }
    });
  click(true, top, 'Finish');
  await enterDetails();
  assert.equal(state.step, '1-of-1');
  const reservations = saved()[0].dose_reservations;
  click(false, top, 'Finish');
  click(true, bottom, 'Finish', {});
  click(true, 'recordImmsForm:btnSave', 'Save');
  click(true, 'recordImmsForm:unrelatedAction', 'Finish');
  assert.equal(clickAction('Finish', top), true);
  assert.equal(clickAction('  Finish\n', bottom), true);
  const actions = (await exportDebug())
    .filter(({ event }) => event === 'multiple_form_action')
    .map(({ action, result, step, total }) => ({
      action,
      result,
      step,
      total
    }));
  const finish = { action: 'finish', result: 'selected', step: 1, total: 1 };
  assert.deepEqual(actions, [finish, finish]);
  assert.deepEqual(saved()[0].dose_reservations, reservations);
  assert.deepEqual(fills, []);
});

test('repeated Agents use scan order only after the displayed Agent and Lot agree', async () => {
  const {
    context,
    detail,
    fills,
    records,
    agents,
    saved,
    state,
    scanOrderNotices,
    orderedToken,
    orderedRoute,
    enterDetails
  } = await multipleChart({ agents: ['MMR', 'MMR', 'HB'], orderedScans: true });
  context.cancelPanoramaAutofill();
  await assert.rejects(
    context.useTrayVaccine(records[0].id, orderedToken, orderedRoute),
    /ready for entry/
  );
  await enterDetails();
  // A different Agent and a conflicting Lot cannot select a reservation.
  detail.agent = agents[2];
  detail.selectedLot = 'SAMPLE-0';
  await context.observeMultipleSession();
  assert.equal(fills.length, 0);
  detail.agent = agents[0];
  detail.selectedLot = '';
  for (const [index, { lot }] of records.entries()) {
    state.step = `${index + 1}-of-3`;
    detail.agent = agents[index];
    if (index === 1) {
      detail.selectedLot = 'SAMPLE-0';
      await context.observeMultipleSession();
      assert.equal(fills.length, 1);
      assert.equal(saved()[1].remaining_doses, 2);
      assert.equal(detail.selectedLot, 'SAMPLE-0');
      detail.selectedLot = '';
    }
    await context.observeMultipleSession();
    await context.observeMultipleSession();
    assert.equal(fills.length, index + 1);
    assert.equal(fills[index].lot, lot);
    await context.finalizeDeferredPanoramaAutofill(fills[index]);
  }
  assert.deepEqual(
    saved().map(({ remaining_doses }) => remaining_doses),
    [1, 1, 1]
  );
  assert.deepEqual(scanOrderNotices, ['1-of-3', '2-of-3']);
});

for (const [name, verified] of [
  ['reordered repeats follow scan order after a verified dose', true],
  ['a reordered repeat waits when the preceding dose was unverified', false]
]) {
  test(name, async () => {
    const {
      context,
      detail,
      fills,
      holds,
      state,
      saved,
      scanOrderNotices,
      clickAction,
      replaceDetailSelect,
      enterDetails,
      records,
      agents
    } = await multipleChart({ agents: ['MMR', 'HPV', 'MMR'] });
    await enterDetails({ agent: agents[1], offeredLot: records[1].lot });
    if (verified) {
      // A valid route reply cannot authorize stale Lot evidence.
      const pendingRoute = Promise.withResolvers();
      holds.route = pendingRoute;
      const pendingFill = context.observeMultipleSession();
      await new Promise(setImmediate);
      assert.ok(holds.blockedRoutes);
      detail.offeredLot = records[0].lot;
      holds.route = null;
      pendingRoute.resolve();
      await pendingFill;
      assert.deepEqual(fills, []);
    }

    for (const [index, recordIndex] of [1, 0, 2].entries()) {
      if (index) {
        assert.equal(clickAction('Next'), true);
        replaceDetailSelect();
      }
      state.step = `${index + 1}-of-3`;
      detail.agent = agents[recordIndex];
      detail.offeredLot = records[recordIndex].lot;
      await context.observeMultipleSession();
      if (!verified && index === 2) {
        assert.equal(fills.length, 2, 'the previous dose did not verify');
        continue;
      }
      assert.equal(fills.length, index + 1);
      assert.equal(fills[index].lot, detail.offeredLot);
      if (verified || index !== 1)
        await context.finalizeDeferredPanoramaAutofill(fills[index]);
    }
    if (!verified) {
      context.endMultipleSession();
      await new Promise(setImmediate);
    }
    assert.deepEqual(
      saved().map(({ remaining_doses }) => remaining_doses),
      verified ? [1, 1, 1] : [2, 1, 2]
    );
    assert.ok(saved().every(({ dose_reservations }) => !dose_reservations));
    assert.deepEqual(
      scanOrderNotices,
      verified ? ['2-of-3', '3-of-3'] : ['2-of-3']
    );
  });
}

async function verifyLaterDetail(
  chart,
  { step = '2-of-2', reordered = false, ambiguous = false } = {}
) {
  const { agents, context, detail, fills, saved, state } = chart;
  state.step = step;
  detail.agent = agents[reordered ? 0 : 2];
  detail.selectedLot = reordered ? 'SAMPLE-0' : '';
  detail.date = '';
  detail.ready = false;
  await context.observeMultipleSession();
  detail.ready = true;
  await context.observeMultipleSession();
  assert.equal(fills.length, 1);

  detail.date = date;
  const routeCheck = context.observeMultipleSession();
  detail.date = '';
  await routeCheck;
  assert.equal(fills.length, 1);

  detail.date = date;
  await context.observeMultipleSession();
  if (ambiguous) {
    assert.equal(fills.length, 1);
    context.endMultipleSession();
  } else {
    assert.deepEqual(
      fills.map(({ lot }) => lot),
      reordered ? ['SAMPLE-2', 'SAMPLE-0'] : ['SAMPLE-0', 'SAMPLE-2']
    );
    await context.finalizeDeferredPanoramaAutofill(fills[1]);
  }
  await new Promise(setImmediate);
  assert.deepEqual(
    saved().map(({ remaining_doses }) => remaining_doses),
    [1, 2, ambiguous ? 2 : 1]
  );
  assert.ok(saved().every(({ dose_reservations }) => !dose_reservations));
}

for (const [name, { agents, visible, step, ambiguous }] of [
  [
    'a skipped Detail keeps its tray dose and a later exact Detail can fill',
    { step: '3-of-3' }
  ],
  [
    'a shorter grid keeps the excluded dose and a remaining exact Detail can fill',
    { visible: [0, 2] }
  ],
  [
    'an ambiguous later Agent keeps both reservations out of the chart',
    { agents: ['MMR', 'HPV', 'HPV'], ambiguous: true }
  ]
]) {
  test(name, async () => {
    const chart = await multipleChart({ agents });
    await chart.enterDetails({ visible });
    await chart.context.observeMultipleSession();
    assert.deepEqual(
      chart.fills.map(({ lot }) => lot),
      ['SAMPLE-0']
    );
    await chart.context.finalizeDeferredPanoramaAutofill(chart.fills[0]);
    await verifyLaterDetail(chart, { step, ambiguous });
  });
}

async function enterReorderedDetail(chart, offeredLot) {
  const { context, detail, agents, fills, enterDetails } = chart;
  await enterDetails({
    count: 2,
    agent: agents[2],
    administrationDate: '2026-11-24',
    offeredLot
  });
  detail.selectedLot = 'SAMPLE-0';
  await context.observeMultipleSession();
  assert.equal(
    fills.length,
    0,
    'a different Lot cannot authorize a reordered detail'
  );
  detail.selectedLot = '';
}

test('a reordered shorter list accepts the exact offered Lot after waiting', async () => {
  const chart = await multipleChart();
  const { context, fills, retry } = chart;
  await enterReorderedDetail(chart, 'SAMPLE-2');
  // Both funding categories offer the target, neither is selected.
  retry();
  await new Promise(setImmediate);
  assert.deepEqual(
    fills.map(({ lot }) => lot),
    ['SAMPLE-2']
  );
  await context.finalizeDeferredPanoramaAutofill(fills[0]);
  await verifyLaterDetail(chart, { reordered: true });
});

for (const [name, confirmRelease] of [
  ['staff Use waits for carry to release the same tray dose', true],
  ['staff Use cannot claim the dose when carry cannot confirm release', false]
]) {
  test(name, async () => {
    const chart = await multipleChart({ debug: true });
    const { context, saved, fills, holds, exportDebug, worker } = chart;
    await enterReorderedDetail(chart, 'OTHER');
    await context.observeMultipleSession();
    const pendingToken = saved()[2].dose_reservations[0].token;
    assert.equal(fills.length, 0);
    if (confirmRelease) {
      const other = {
        id: 'other-chart',
        lot: 'OTHER-SCAN',
        generic_name: 'HB',
        dose_tracking: 'single_use',
        dose_reservations: [{ token: 'foreign' }]
      };
      worker.storageData.set('multiple_inject_queue_v1', [...saved(), other]);
      const token = context.getScannerDeliveryContext('multiple_detail', true);
      const prior = saved();
      await assert.rejects(
        context.useTrayVaccine(other.id, token),
        /reserved on a chart/
      );
      assert.equal(saved(), prior);
      assert.equal(fills.length, 0);
    }
    holds.release = Promise.withResolvers();
    holds.confirmRelease = confirmRelease;
    void context.takeOverMultipleDetail('staff_input');
    const token = context.getScannerDeliveryContext('multiple_detail', true);
    const using = context.useTrayVaccine('2', token);
    await new Promise(setImmediate);
    assert.equal(saved()[2].dose_reservations.length, 1);
    assert.equal(saved()[2].dose_reservations[0].token, pendingToken);
    holds.release.resolve();
    if (!confirmRelease) {
      await assert.rejects(
        using,
        /Immunization tray, select .*Check original chart/
      );
      assert.equal(fills.length, 0);
      assert.equal(saved()[2].dose_reservations[0].token, pendingToken);
      return;
    }
    assert.equal((await using).status, 'pending');
    assert.notEqual(saved()[2].dose_reservations[0].token, pendingToken);
    assert.deepEqual(
      fills.map(({ lot }) => lot),
      ['SAMPLE-2']
    );
    await context.finalizeDeferredPanoramaAutofill(fills[0]);
    assert.equal(saved()[2].remaining_doses, 1);

    const rows = await exportDebug();
    const assigned = rows.find(
      (row) =>
        row.event === 'grid_handoff' &&
        row.row === 3 &&
        row.result === 'assigned'
    );
    const wait = rows.find(
      (row) =>
        row.event === 'grid_detail_decision' &&
        row.lotEvidence === 'native_no_match'
    );
    assert.equal(wait.operation, assigned.operation);
    assert.equal(wait.row, 3);
    assert.equal(wait.step, 1);
    assert.equal(wait.total, 2);
    assert.equal(wait.reordered, true);
    const takeover = rows.find(
      (row) => row.event === 'grid_takeover' && row.trigger === 'tray_use'
    );
    assert.equal(takeover.operation, assigned.operation);
    assert.equal(takeover.trigger, 'tray_use');
    assert.equal(takeover.reservation, 'released');
  });
}
