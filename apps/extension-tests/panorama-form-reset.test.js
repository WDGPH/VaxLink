import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, shown } from './helpers/panorama-lot-fixture.js';
import { multipleChart } from './helpers/panorama-multiple-fixture.js';

const prefix = 'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:';
const resetPanels = [
  'factoryArea',
  'factoryActionPanel',
  'factoryActionPanelBottom'
];

function resetControls({ context, state }) {
  const form = context.getPanoramaAutofillForm();
  const dialog = {
    id: prefix + 'confirmDialog',
    getAttribute: () => 'false',
    getBoundingClientRect: shown,
    querySelector: () => ({
      textContent: 'Confirm page reset - any data entered will not be saved.'
    })
  };
  const notices = [];
  let timer;
  let now = 0;
  Object.assign(context, {
    reportConfirmedFormReset: (...args) => notices.push(args),
    performance: { now: () => now },
    setTimeout(callback) {
      timer = callback;
    }
  });
  const query = context.document.querySelectorAll;
  context.document.querySelectorAll = (selector) =>
    selector.includes('ui-confirm-dialog') ? [dialog] : query(selector);

  function replace(...panels) {
    for (const panel of panels) {
      const id = prefix + panel;
      const previous = state.nodes.get(id);
      if (previous) previous.isConnected = false;
      state.nodes.set(id, { id, form, isConnected: true });
    }
  }
  function click(control, isTrusted = true) {
    context.handleMultipleFormClick({
      isTrusted,
      target: { closest: () => control }
    });
  }
  function dialogClick(accept, isTrusted = true) {
    click(
      {
        textContent: accept ? 'Confirm' : 'Cancel',
        classList: {
          contains: (name) => accept && name === 'ui-confirmdialog-yes'
        },
        closest: () => dialog
      },
      isTrusted
    );
  }

  replace(...resetPanels);
  return {
    notices,
    reset: (id = '_btnReset') =>
      click({ id: prefix + id, form, textContent: 'Reset' }),
    dialogClick,
    replace,
    check(elapsed = 120) {
      const pending = timer;
      timer = null;
      now += elapsed;
      pending?.();
    }
  };
}

function resetFixture(kind = 'multiple_detail') {
  const chart = fixture();
  const { context, state } = chart;
  const owner = { record: 'verified-dose' };
  const detail = { agent: 'HPV', date: '2026/12/03' };
  let stopped = 0;
  Object.assign(context, {
    getPanoramaFormContext: () => ({ kind }),
    readGridDetailIdentity: () => ({ ...detail }),
    currentDoseRecoveryOwner: () => owner,
    cancelPanoramaAutofill: () => stopped++,
    endMultipleSession() {}
  });
  state.step = '1-of-3';
  return {
    ...resetControls(chart),
    state,
    detail,
    owner,
    stopped: () => stopped
  };
}

test('the native detail Reset offers recovery only after confirmation replaces the factory', () => {
  const chart = resetFixture();
  chart.reset('Bottom_btnReset');
  assert.equal(chart.stopped(), 0);
  chart.dialogClick(true);
  assert.equal(chart.stopped(), 1);
  chart.replace('factoryArea');
  chart.check();
  assert.deepEqual(chart.notices, []);

  chart.replace('factoryActionPanel', 'factoryActionPanelBottom');
  chart.check();
  assert.equal(chart.notices.length, 1);
  const [[owner, stillCurrent]] = chart.notices;
  assert.equal(owner, chart.owner);
  assert.equal(stillCurrent(), true);
  chart.state.step = '2-of-3';
  assert.equal(stillCurrent(), false);
});

test('cancelling Reset or switching details prevents recovery', () => {
  const cancelled = resetFixture();
  cancelled.reset();
  cancelled.dialogClick(false);
  cancelled.replace(...resetPanels);
  cancelled.check();
  assert.equal(cancelled.stopped(), 0);
  assert.deepEqual(cancelled.notices, []);

  const different = resetFixture();
  different.reset();
  different.dialogClick(true);
  different.detail.agent = 'MMR';
  different.replace(...resetPanels);
  different.check();
  different.check(10000);
  assert.deepEqual(different.notices, []);
});

test('the grid and an untrusted Reset confirmation do not offer recovery', () => {
  const grid = resetFixture('multiple_grid');
  grid.reset();
  grid.dialogClick(true);
  grid.replace(...resetPanels);
  grid.check();
  assert.equal(grid.stopped(), 1);
  assert.deepEqual(grid.notices, []);

  const untrusted = resetFixture();
  untrusted.reset();
  untrusted.dialogClick(true, false);
  untrusted.replace(...resetPanels);
  untrusted.check();
  assert.equal(untrusted.stopped(), 0);
  assert.deepEqual(untrusted.notices, []);
});

test('an older Reset control releases Multiple work without offering recovery', () => {
  const chart = resetFixture();
  chart.reset('legacyReset');
  assert.equal(chart.stopped(), 1);
  chart.replace(...resetPanels);
  chart.check();
  assert.deepEqual(chart.notices, []);
});

test('a completed Reset releases other reservations if the replacement detail changed identity', async () => {
  const chart = await multipleChart({ agents: ['MMR', 'HPV'] });
  await chart.fillFirstDetail();
  assert.equal(chart.saved()[1].dose_reservations.length, 1);

  const reset = resetControls(chart);
  reset.reset();
  reset.dialogClick(true);
  await chart.context.observeMultipleSession();
  assert.equal(chart.saved()[1].dose_reservations.length, 1);

  chart.detail.agent = 'HPV';
  reset.replace(...resetPanels);
  reset.check();
  await new Promise(setImmediate);
  assert.equal(chart.saved()[1].dose_reservations, undefined);
  assert.equal(chart.saved()[1].remaining_doses, 2);
  assert.equal(chart.fills.length, 1);
  assert.deepEqual(reset.notices, []);
});

test('a Reset on a verified later detail keeps carry after staff handled an earlier detail', async () => {
  const chart = await multipleChart();
  const { context, detail, state } = chart;
  await chart.enterDetails();
  await context.takeOverMultipleDetail('staff_input');
  assert.equal(chart.clickAction('Next'), true);
  state.step = '2-of-3';
  detail.agent = chart.agents[1];
  detail.offeredLot = 'SAMPLE-1';
  chart.replaceDetailSelect();
  await context.observeMultipleSession();
  assert.deepEqual(
    chart.fills.map(({ lot }) => lot),
    ['SAMPLE-1']
  );
  await context.finalizeDeferredPanoramaAutofill(chart.fills[0]);

  const reservation = chart.saved()[2].dose_reservations[0].token;
  const reset = resetControls(chart);
  reset.reset();
  reset.dialogClick(true);
  reset.replace(...resetPanels);
  chart.replaceDetailSelect();
  reset.check();
  await context.observeMultipleSession();
  assert.equal(chart.saved()[2].dose_reservations[0].token, reservation);
  assert.equal(chart.fills.length, 1);
  assert.equal(chart.clickAction('Next'), true);
  state.step = '3-of-3';
  detail.agent = chart.agents[2];
  detail.offeredLot = 'SAMPLE-2';
  chart.replaceDetailSelect();
  await context.observeMultipleSession();
  assert.deepEqual(
    chart.fills.map(({ lot }) => lot),
    ['SAMPLE-1', 'SAMPLE-2']
  );
  await context.finalizeDeferredPanoramaAutofill(chart.fills[1]);
});
