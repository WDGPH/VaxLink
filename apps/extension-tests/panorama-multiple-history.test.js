import assert from 'node:assert/strict';
import test from 'node:test';
import { multipleChart } from './helpers/panorama-multiple-fixture.js';

for (const [name, { beforeDetail, silentAnchor, backAfterAnchor = false }] of [
  [
    'a native Next anchor can arrive before the replacement Detail',
    { beforeDetail: true }
  ],
  [
    'a native Next anchor can arrive after the writer sees the replacement Detail',
    {}
  ],
  [
    'a URL change without a native anchor witness leaves the Detail untouched',
    { silentAnchor: true }
  ],
  [
    'Back after a Next anchor revokes a held route reply',
    { backAfterAnchor: true }
  ]
]) {
  test(name, async () => {
    const {
      context,
      detail,
      holds,
      agents,
      state,
      records,
      url,
      fills,
      saved,
      form,
      windowListeners,
      newReservations,
      navigationListeners,
      clickAction,
      observeForm,
      replaceDetailSelect,
      fillFirstDetail,
      exportDebug
    } = await multipleChart({ watchHistory: true });
    await fillFirstDetail();
    const settled = () => new Promise(setImmediate);
    const reservations = () =>
      saved()
        .slice(1)
        .map((row) => row.dose_reservations?.[0]?.token);
    const held = reservations();
    assert.ok(held.every(Boolean));
    const outgoing = detail.select;
    const event = (type, urls) => {
      for (const listener of windowListeners.get(type))
        listener({ type, isTrusted: true, ...urls });
    };
    const navigate = (
      destinationUrl,
      navigationType = 'push',
      hashChange = true
    ) => {
      for (const listener of navigationListeners.get('navigate'))
        listener({
          isTrusted: true,
          hashChange,
          navigationType,
          destination: { sameDocument: true, url: destinationUrl }
        });
      context.location.href = destinationUrl;
      for (const listener of navigationListeners.get('currententrychange') ??
        [])
        listener();
    };
    const anchorUrl = new URL('#topPageAnchor', url).href;
    const anchorEvents = () => {
      event('popstate');
      event('hashchange', { oldURL: url, newURL: context.location.href });
    };
    const installIncoming = () => {
      detail.offeredLot = records[1].lot;
      replaceDetailSelect();
      observeForm();
    };

    assert.equal(clickAction('', 'Bottom_btnApplyAddNext'), true);
    state.step = '2-of-3';
    detail.agent = agents[1];
    observeForm();
    await settled();
    assert.equal(fills.length, 1, 'the outgoing Lot still belongs to step 1');
    assert.equal(outgoing.isConnected, true);
    assert.equal(form.contains(outgoing), true);

    if (beforeDetail) {
      navigate(anchorUrl);
      anchorEvents();
      await settled();
      assert.deepEqual(reservations(), held, 'wait for the replacement Lot');
      assert.equal(fills.length, 1);
    }
    if (backAfterAnchor) {
      holds.route = Promise.withResolvers();
    }
    if (backAfterAnchor || silentAnchor) {
      navigate(anchorUrl, 'push', !silentAnchor);
    }
    installIncoming();
    await settled();
    if (silentAnchor) {
      assert.equal(
        fills.length,
        1,
        'a silent URL change cannot authorize a fill'
      );
      event('popstate');
      await settled();
      assert.equal(
        fills.length,
        1,
        'history without a native anchor witness cannot authorize a fill'
      );
      assert.deepEqual(reservations(), [undefined, undefined]);
      assert.deepEqual(
        newReservations,
        records.map(({ id }) => id)
      );
      return;
    }
    if (!beforeDetail) {
      if (!backAfterAnchor) {
        assert.equal(fills[1]?.lot, records[1].lot);
        navigate(anchorUrl);
      }
      anchorEvents();
      await settled();
    }

    if (backAfterAnchor) {
      assert.equal(holds.blockedRoutes, 1);
      assert.deepEqual(reservations(), held);
      const oldURL = context.location.href;
      navigate(url, 'traverse');
      event('popstate');
      event('hashchange', { oldURL, newURL: url });
      await settled();
      assert.deepEqual(reservations(), [undefined, undefined]);
      holds.route.resolve();
      holds.route = null;
      await settled();
      assert.equal(fills.length, 1, 'Back revokes the pending route reply');
      assert.deepEqual(reservations(), [undefined, undefined]);
    } else {
      assert.deepEqual(
        fills.map(({ lot }) => lot),
        [records[0].lot, records[1].lot]
      );
      assert.deepEqual(reservations(), held);
      assert.equal(context.isPanoramaAutofillCurrent(fills[1]), true);
      await context.finalizeDeferredPanoramaAutofill(fills[1]);
      assert.deepEqual(reservations(), [undefined, held[1]]);
    }
    assert.equal(outgoing.isConnected, false);
    assert.deepEqual(
      saved().map(({ remaining_doses }) => remaining_doses),
      backAfterAnchor ? [1, 2, 2] : [1, 1, 2]
    );
    assert.deepEqual(
      newReservations,
      records.map(({ id }) => id)
    );
    const rows = await exportDebug();
    const results = rows
      .filter(({ action }) => action === 'next')
      .map(({ result }) => result);
    assert.deepEqual(
      results.filter((result) => result.startsWith('anchor_')),
      ['anchor_popstate', 'anchor_hashchange']
    );
    assert.equal(
      results.filter((result) => result === 'step_changed').length,
      1
    );
    assert.equal(results.includes('marker_armed'), true);
    assert.equal(results.includes('history_rejected'), backAfterAnchor);
    assert.equal(
      rows.filter(
        ({ event, result }) =>
          event === 'grid_handoff' && result === 'reservation_released'
      ).length,
      backAfterAnchor ? 2 : 0
    );
  });
}

async function showSecondDetail(chart, { next = true, expired = false } = {}) {
  const {
    context,
    state,
    agents,
    detail,
    clickAction,
    windowListeners,
    replaceDetailSelect,
    fillFirstDetail
  } = chart;
  await fillFirstDetail();
  if (next) assert.equal(clickAction('', 'Bottom_btnApplyAddNext'), true);
  windowListeners.get('popstate')[0]();
  if (expired) context.performance = { now: () => Number.MAX_SAFE_INTEGER };
  state.step = '2-of-3';
  detail.agent = agents[1];
  replaceDetailSelect();
}

for (const [name, expiredNext] of [
  ['browser history without Next releases all remaining reservations', false],
  ['an expired Next marker leaves the incoming Detail untouched', true]
]) {
  test(name, async () => {
    const chart = await multipleChart();
    const { context, fills, saved } = chart;
    await showSecondDetail(chart, { next: expiredNext, expired: expiredNext });
    await context.observeMultipleSession();
    assert.equal(fills.length, 1);
    await new Promise(setImmediate);
    assert.ok(saved().every(({ dose_reservations }) => !dose_reservations));
  });
}

test('only a fresh Site error keeps doses reserved and only on the rejected detail', async () => {
  for (const replacedSite of [false, true]) {
    const chart = await multipleChart();
    const { context, saved } = chart;
    await chart.fillFirstDetail();
    const submitted = {
      isConnected: true,
      classList: { contains: (name) => name === 'ui-state-error' }
    };
    let site = submitted;
    context.gridDetailSiteControl = () => site;
    chart.clickAction('Next');
    chart.replaceDetailSelect();
    if (replacedSite) {
      submitted.isConnected = false;
      site = { ...submitted, isConnected: true };
    }
    await context.observeMultipleSession();
    context.performance = { now: () => Number.MAX_SAFE_INTEGER };
    await context.observeMultipleSession();
    await new Promise(setImmediate);
    assert.equal(!!saved()[1].dose_reservations?.length, replacedSite);

    if (replacedSite) {
      // The rejected Next cannot authorize a write on a later screen.
      context.getPanoramaAutofillForm = () => null;
      context.getPanoramaFormContext = () => ({ kind: 'unknown' });
      await context.observeMultipleSession();
      await new Promise(setImmediate);
      assert.ok(saved().every((row) => !row.dose_reservations));
    }
    assert.equal(chart.fills.length, 1);
  }
});

test('a delayed Next route cannot write to the outgoing Detail or revive an expired carry', async () => {
  const chart = await multipleChart();
  const {
    context,
    state,
    agents,
    detail,
    fills,
    saved,
    holds,
    clickAction,
    navigationTimeout
  } = chart;
  await showSecondDetail(chart);
  let now = performance.now();
  context.performance = { now: () => now };
  const pendingRoute = Promise.withResolvers();
  holds.route = pendingRoute;
  const pendingFill = context.observeMultipleSession();
  await new Promise(setImmediate);
  const pending = saved()[1].dose_reservations[0].token;
  assert.equal(clickAction('', 'Bottom_btnApplyAddNext'), true);
  // The route reply arrives while Panorama still shows the form we submitted.
  holds.route = null;
  pendingRoute.resolve();
  await pendingFill;
  assert.equal(saved()[1].dose_reservations[0].token, pending);
  assert.equal(saved()[1].remaining_doses, 2);
  assert.equal(fills.length, 1);
  now += 10001;
  navigationTimeout();
  await context.observeMultipleSession();
  assert.equal(fills.length, 1, 'a timeout does not authorize an old write');
  await new Promise(setImmediate);
  assert.equal(saved()[1].dose_reservations, undefined);

  state.step = '3-of-3';
  detail.agent = agents[2];
  await context.observeMultipleSession();
  assert.equal(fills.length, 1, 'a late replacement cannot resume carry');
  await new Promise(setImmediate);
  assert.equal(saved()[1].remaining_doses, 2);
  assert.equal(saved()[1].dose_reservations, undefined);
  assert.equal(saved()[2].remaining_doses, 2);
});

test('a verified Next requires a new action again before a later Detail fills', async () => {
  const chart = await multipleChart();
  const { context, state, agents, detail, fills, saved } = chart;
  await showSecondDetail(chart);
  await context.observeMultipleSession();
  assert.equal(fills[1]?.lot, 'SAMPLE-1');
  await context.finalizeDeferredPanoramaAutofill(fills[1]);
  context.performance = { now: () => performance.now() + 10001 };
  state.step = '3-of-3';
  detail.agent = agents[2];
  await context.observeMultipleSession();
  await new Promise(setImmediate);
  assert.equal(fills.length, 2, 'another step needs a new action');
  assert.equal(saved()[2].dose_reservations, undefined);
});

test('Next then Delete keeps the skipped dose when its Lot conflicts with the incoming Detail', async () => {
  const chart = await multipleChart({ agents: ['MMR', 'HPV', 'HPV'] });
  const {
    context,
    state,
    agents,
    detail,
    fills,
    saved,
    clickAction,
    windowListeners,
    replaceDetailSelect
  } = chart;
  await showSecondDetail(chart);
  const history = () => windowListeners.get('popstate')[0]();
  await context.observeMultipleSession();
  assert.equal(fills[1].lot, 'SAMPLE-1');
  assert.equal(clickAction('', '_btnRemoveNext'), true);
  // A Delete may leave the old detail on screen until Panorama responds.
  await context.observeMultipleSession();
  assert.equal(fills.length, 2);
  state.step = '2-of-2';
  detail.agent = agents[2];
  replaceDetailSelect();
  detail.selectedLot = 'SAMPLE-1';
  await context.observeMultipleSession();
  assert.equal(
    fills.length,
    2,
    'a deleted dose still makes a conflicting lot unsafe'
  );
  detail.selectedLot = '';
  await context.observeMultipleSession();
  history();
  assert.equal(fills[2].lot, 'SAMPLE-2');
  await context.finalizeDeferredPanoramaAutofill(fills[2]);
  assert.deepEqual(
    saved().map(({ remaining_doses }) => remaining_doses),
    [1, 2, 1]
  );
});
