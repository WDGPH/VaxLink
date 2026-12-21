let activeMultipleSession = null;

function endMultipleSession(reason = 'context_changed') {
  const session = activeMultipleSession;
  activeMultipleSession = null;
  updateHudTrayAvailability?.([]);
  if (session) {
    stopMultipleDetailWork(session);
    session.observer.disconnect();
    clearTimeout(session.opening);
    clearTimeout(session.retry);
    clearTimeout(session.navigation?.timer);
    for (const row of session.rows)
      if (row.entry) void releaseGridAssignment(row.entry, reason);
  }
  if (reason !== 'row_missing') repeatedGridConfirmation = null;
  // The second event of a rejected fragment traversal can arrive after the
  // first event stopped carry. Leave its notice on that same chart.
  if (
    (reason !== 'popstate' && reason !== 'hashchange') ||
    !pausedGridDetailChart ||
    pausedGridDetailChart.url !== location.href ||
    pausedGridDetailChart.form !== getPanoramaAutofillForm() ||
    !isPanoramaChartActive()
  )
    clearCarryProblem();
  toastSkippedDoseSlot?.replaceChildren();
  failedGridCarry = null;
  for (const entry of gridAssignments.values())
    void releaseGridAssignment(entry, reason);
  gridAssignments.clear();
  updateRepeatedGridNotice?.();
}

function recordMultipleNavigationInterruption(session, reason) {
  const { navigation } = session;
  const active = isPanoramaChartActive();
  const form = active ? getPanoramaAutofillForm() : null;
  const detail = readMultipleDetailSurface(form, navigation);
  const chart = active
    ? readMultipleChartState(session, form, detail.position)
    : 'inactive';
  const input = readMultipleNavigationInput(
    session,
    detail,
    {},
    null,
    reason === 'detail_navigation_changed' ? reason : 'history_rejected',
    chart
  );
  recordMultipleDetailAction(session, input, chooseNextDetailAction(input));
}

function failGridDetailNavigation(session, reason, recorded = false) {
  const navigation = session.navigation;
  if (!recorded) recordMultipleNavigationInterruption(session, reason);
  const sameChart =
    navigation &&
    [session.url, navigation.url, navigation.anchorUrl].includes(
      location.href
    ) &&
    getPanoramaAutofillForm() === navigation.form &&
    isPanoramaChartActive();
  if (navigation && !navigation.resolved) navigation.report('step_unconfirmed');
  endMultipleSession(reason);
  if (sameChart) {
    showCarryProblem(
      'VaxLink could not confirm the next immunization. Check the open chart and the Immunization tray.'
    );
    pausedGridDetailChart = { form: navigation.form, url: location.href };
  }
}

function handleMultipleChartHistory(type, event) {
  const session = activeMultipleSession;
  if (type !== 'pagehide' && session?.navigation) {
    if (keepGridCarryForDetailHistory(session, type, event)) return;
    session.navigation.report('history_rejected');
    cancelPanoramaAutofill();
    failGridDetailNavigation(session, type);
  } else {
    if (session) recordMultipleNavigationInterruption(session, type);
    endMultipleSession(type);
    cancelPanoramaAutofill();
  }
}

function blurMultipleSession(reason) {
  // Toolbar use can blur a visible grid. Revalidate its rows and route
  // when staff enter details.
  if (
    reason === 'window_blur' &&
    document.visibilityState === 'visible' &&
    !activeMultipleSession
  ) {
    for (const entry of gridAssignments.values()) entry.log('grid_blurred');
  } else endMultipleSession(reason);
}

function beginMultipleSession({ rows, form, trace, step = 0 }) {
  for (const [index, row] of rows.entries()) row.detailRow = index + 1;
  const observer = new MutationObserver(() => {
    if (activeMultipleSession === session) void observeMultipleSession();
  });
  const session = {
    rows,
    deletedRows: [],
    form,
    url: location.href,
    observer,
    trace,
    detailTrace: chartActivity?.begin('multiple', 'detail'),
    step,
    verifiedThrough: 0,
    reviewThrough: 0,
    attempted: '',
    initialDetail: {
      surface: gridDetailLotSurface(form),
      generation: panoramaContextGeneration
    }
  };
  activeMultipleSession = session;
  session.opening = setTimeout(() => {
    if (activeMultipleSession === session && !session.step) {
      endMultipleSession('detail_timeout');
      if (isPanoramaChartActive())
        showCarryProblem(
          'VaxLink could not find the detail form. Check the open chart and the Immunization tray.'
        );
    }
  }, 16000);
  observer.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'disabled',
      'class',
      'style',
      'value',
      'data-ri',
      'data-rk'
    ]
  });
  return session;
}

function readMultipleDetailSurface(form, navigation) {
  const { step, total } = currentGridDetailStep();
  return {
    form,
    navigation,
    step,
    total,
    position: step ? `${step}-of-${total}` : '',
    surface: form && gridDetailLotSurface(form)
  };
}

function sameMultipleDetail(left, right) {
  return (
    left.form === right.form &&
    left.position === right.position &&
    left.navigation === right.navigation
  );
}

function isMultipleDetailStillOpen(session, detail) {
  return (
    activeMultipleSession === session &&
    session.navigation === detail.navigation &&
    session.url === location.href &&
    isPanoramaChartActive() &&
    detail.form?.isConnected &&
    detail.form === getPanoramaAutofillForm() &&
    detail.position ===
      getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) &&
    getPanoramaFormContext({ checkReadiness: false }).kind === 'multiple_detail'
  );
}

function claimMultipleDetailWork(session, detail, entry, stage) {
  const work = { detail, entry, stage, generation: panoramaContextGeneration };
  session.work = work;
  return work;
}

function assignMultipleDetailOwner(session, work, owner) {
  work.owner = owner;
  work.generation = panoramaContextGeneration;
  owner.isCarryCurrent = () => isMultipleDetailWorkCurrent(session, work);
}

function permitsMultipleDetailRefresh(work) {
  // Panorama can refresh the Lot control after a clear or after the fill
  // watcher starts. The watcher checks the replacement before writing.
  return work.clearSubmitted || work.owner?.carryDetailStarted;
}

function isMultipleDetailWorkCurrent(session, work) {
  return (
    session.work === work &&
    (!work.entry?.clientCurrent || work.entry.clientCurrent()) &&
    work.generation === panoramaContextGeneration &&
    (!work.owner || work.owner === panoramaAutofillOwner) &&
    isMultipleDetailStillOpen(session, work.detail) &&
    (permitsMultipleDetailRefresh(work) ||
      gridDetailLotSurface(work.detail.form) === work.detail.surface)
  );
}

function stopMultipleDetailWork(session) {
  const owner = session.work?.owner;
  session.work = null;
  if (owner && owner === panoramaAutofillOwner && !owner.cancelled)
    cancelPanoramaAutofill();
}

function retireStaleMultipleWork(session, detail) {
  const work = session.work;
  if (
    work &&
    (work.generation !== panoramaContextGeneration ||
      !sameMultipleDetail(work.detail, detail) ||
      (!permitsMultipleDetailRefresh(work) &&
        work.detail.surface !== detail.surface))
  )
    stopMultipleDetailWork(session);
}

function commitMultipleNavigation(session, navigation) {
  session.navigation = navigation;
  stopMultipleDetailWork(session);
}

function pauseMultipleDetailForReset(reset) {
  const { form, position } = reset;
  const session = activeMultipleSession;
  if (!session) return null;
  const detail = readMultipleDetailSurface(form, session.navigation);
  if (
    detail.position !== position ||
    session.position !== position ||
    session.attempted !== position ||
    session.verifiedDetail?.position !== position ||
    !samePanoramaResetDetail(reset.detail, session.verifiedDetail) ||
    (session.navigation &&
      (!session.navigation.resolved ||
        !matchesGridDetailNavigation(session.navigation, form, position))) ||
    !isMultipleDetailStillOpen(session, detail)
  )
    return null;

  // This detail was previously filled. Keep only the existing assignments
  // for later details and require staff to handle the reset detail.
  stopMultipleDetailWork(session);
  session.verifiedThrough = Math.min(session.verifiedThrough, detail.step - 1);
  session.resetPending = true;
  return session;
}

function detailsTrayReservations(kind) {
  const session = activeMultipleSession;
  if (kind !== 'multiple_detail' || !session || session.resetPending) return [];
  return [...session.rows.map((row) => row.entry), session.release?.entry]
    .map((entry) => entry?.dose)
    .filter((dose) => dose?.reserved && activeTrayReservations.has(dose.token));
}

async function takeOverMultipleDetail(trigger, recordId) {
  const session = activeMultipleSession;
  if (!session) return true;
  const detail = readMultipleDetailSurface(
    getPanoramaAutofillForm(),
    session.navigation
  );
  const { form, step, total, position } = detail;
  if (!(step > 0 && step <= total && total <= session.rows.length)) return true;
  stopMultipleDetailWork(session);
  clearCarryProblem();

  const report = (entry, reservation) => {
    chartActivity?.record(entry?.trace ?? session.trace, 'grid_takeover', {
      row: entry ? Number(entry.index) + 1 : 0,
      step,
      total,
      trigger,
      reservation
    });
    return reservation !== 'unconfirmed';
  };
  const latestRelease = session.release;
  if (latestRelease?.position === position) {
    // A form action and a tray click can overlap. Wait for the worker to
    // confirm the old reservation stopped before taking a new one.
    if (trigger === 'staff_input') return true;
    const outcome = await latestRelease.outcome;
    if (!isMultipleDetailStillOpen(session, detail)) return false;
    if (
      outcome === 'unconfirmed' ||
      !recordId ||
      latestRelease.entry.dose.recordId === recordId
    )
      return report(latestRelease.entry, outcome);
  }

  if (trigger === 'staff_input' && step <= session.reviewThrough) return true;
  const alreadyAttempted = session.attempted === position;
  session.attempted = position;
  const { row: matched } = matchMultipleDetail(
    session,
    readMultipleDetailEvidence(form, step, total)
  );
  // Give an explicit tray choice its own unused reservation back, even
  // when the current detail could not be matched automatically.
  const chosen =
    recordId && matched?.entry?.dose.recordId !== recordId
      ? session.rows.find((row) => row.entry?.dose.recordId === recordId)
      : null;
  const row = chosen || matched;
  const entry = row?.entry;
  if (!entry)
    return alreadyAttempted && trigger === 'staff_input'
      ? true
      : report(null, 'no_matching_assignment');

  row.entry = null;
  const outcome = entry.dose.reserved
    ? stopTrayDose(entry.dose.owner, true, entry.dose).then((released) =>
        released ? 'released' : 'unconfirmed'
      )
    : Promise.resolve('not_reserved');
  session.release = { position, entry, outcome };
  return report(entry, await outcome);
}

function readMultipleChartState(session, form, position) {
  const { navigation } = session;
  return session.url === location.href
    ? navigation?.history === 'anchor_popstate'
      ? 'anchoring'
      : 'current'
    : canFollowGridDetailAnchor(navigation, form, position)
      ? 'anchoring'
      : 'changed';
}

function readMultipleNavigationInput(
  session,
  detail,
  context,
  overview,
  interruption,
  chart
) {
  const { form, navigation, step, total, position, surface } = detail;
  const expected = navigation && position === navigation.after;
  return {
    stage: 'navigation',
    step: step || 0,
    total: total || 0,
    navigation: navigation?.action ?? 'none',
    chart,
    surface: overview
      ? 'overview'
      : context.kind === 'multiple_grid'
        ? 'grid'
        : context.kind === 'multiple_detail'
          ? 'detail'
          : ['provider_single', 'non_provider_single'].includes(context.kind)
            ? 'single'
            : 'unknown',
    expired: !!(
      navigation &&
      !navigation.resolved &&
      !navigation.siteRejected &&
      performance.now() >= navigation.until
    ),
    formChanged:
      (navigation?.siteRejected &&
        (form !== navigation.form ||
          position !== navigation.before ||
          context.kind !== 'multiple_detail')) ||
      (navigation?.anchorUrl === session.url &&
        (!navigation.form.isConnected || form !== navigation.form)) ||
      (context.kind === 'multiple_detail' &&
        step > 0 &&
        step <= total &&
        form !== session.form &&
        (!form?.id || form.id !== session.form.id)),
    position: !navigation
      ? 'current'
      : !matchesGridDetailNavigation(navigation, form, position)
        ? 'invalid'
        : !expected
          ? 'outgoing'
          : navigation.resolved
            ? 'current'
            : 'incoming',
    started: !!session.step,
    ready: !!context.ready,
    reversed:
      step < session.step &&
      !(expected && (navigation.deleting || navigation.action === 'previous')),
    rowCount: session.rows.length,
    replacement: !!(
      navigation &&
      (form !== navigation.form ||
        (surface && navigation.surface && surface !== navigation.surface))
    ),
    interruption
  };
}

function observeMultipleSession() {
  const session = activeMultipleSession;
  if (!session || session.resetPending) return;
  if (
    session.rows.some(
      ({ entry }) => entry?.clientCurrent && !entry.clientCurrent()
    ) ||
    (session.work?.entry?.clientCurrent && !session.work.entry.clientCurrent())
  )
    return endMultipleSession('context_changed');
  const navigation = session.navigation;
  const active = isPanoramaChartActive();
  const form = active ? getPanoramaAutofillForm() : null;
  const detail = active
    ? readMultipleDetailSurface(form, navigation)
    : { navigation };
  const { step, total, position, surface } = detail;
  // Process context changes even while a route check or Lot clear is pending.
  if (active) retireStaleMultipleWork(session, detail);
  const chart = active
    ? readMultipleChartState(session, form, position)
    : 'inactive';
  const overview =
    chart === 'current' &&
    !navigation?.resolved &&
    confirmedGridDeleteOverview(navigation, position);
  const context = chart === 'current' ? getPanoramaFormContext() : {};
  updateHudTrayAvailability?.(detailsTrayReservations(context.kind));
  const input = readMultipleNavigationInput(
    session,
    detail,
    context,
    overview,
    'none',
    chart
  );
  const transition = chooseNextDetailAction(input);
  recordMultipleDetailAction(session, input, transition);
  if (transition.action === 'stop') {
    return transition.reason === 'chart_inactive'
      ? endMultipleSession(transition.reason)
      : failGridDetailNavigation(session, transition.reason, true);
  }
  if (transition.reason === 'overview_returned') {
    clearPreviousDetailLotNotice();
    navigation.report('overview_returned', { step: 0, total: 0 });
    confirmGridDetailDelete(session, navigation, 0, 0, overview);
    return endMultipleSession('detail_finished');
  }
  if (transition.reason === 'opening_grid') {
    // Panorama can remove grid rows while building the detail form. Any
    // remaining rows must still appear in their original order.
    let originalIndex = 0;
    for (const row of visiblePopulatedGridRows()) {
      while (
        originalIndex < session.rows.length &&
        !sameGridAssignment(row, session.rows[originalIndex])
      )
        originalIndex += 1;
      if (originalIndex === session.rows.length) {
        endMultipleSession('row_changed');
        return;
      }
      originalIndex += 1;
    }
    return;
  }
  if (transition.reason === 'no_detail_form')
    return stopMultipleDetailWork(session);
  if (input.surface === 'detail') {
    repeatedGridConfirmation = null;
    if (
      step > 0 &&
      step <= total &&
      input.position !== 'invalid' &&
      input.chart === 'current'
    )
      recordGridDetailValidation(session, form, step, total);
  }
  // A refreshed detail with a Site error is Panorama's answer to Next.
  // Keep the other doses reserved while staff correct it. Only a fresh
  // action on this same form can authorize another step.
  if (
    transition.reason === 'outgoing_detail' &&
    !navigation.deleting &&
    !navigation.siteRejected &&
    !navigation.history &&
    form === navigation.form &&
    input.replacement &&
    navigation.submittedSite?.isConnected === false &&
    gridDetailSiteControl(form)?.classList.contains('ui-state-error')
  ) {
    clearTimeout(navigation.timer);
    navigation.siteRejected = true;
    navigation.anchorUrl = null;
  }
  if (transition.action !== 'advance') return;

  const arrived = transition.reason === 'step_changed';
  if (arrived) {
    // Staff may have corrected any field on a visited page. Do not fill
    // or clear it again, even if Panorama shows an empty Lot on return.
    if (navigation.action === 'previous') {
      session.reviewThrough = Math.max(session.reviewThrough, session.step);
      session.verifiedThrough = Math.min(session.verifiedThrough, step - 1);
    }
    navigation.resolved = true;
    navigation.confirmedForm = form;
    if (!navigation.anchorUrl || navigation.history === 'anchor_hashchange')
      clearTimeout(navigation.timer);
    navigation.report('step_changed', { step, total });
  }
  if (
    navigation &&
    position === navigation.after &&
    context.ready &&
    (navigation.deletedRow || navigation.unusedDose)
  )
    confirmGridDetailDelete(session, navigation, step, total);
  if (position !== session.position) {
    session.position = position;
    session.verifiedDetail = null;
    session.defaultLot = null;
    session.clearedLotEntry = null;
    chartActivity?.record(session.trace, 'detail_position', { step, total });
    clearCarryProblem();
    session.retryUntil = performance.now() + 10000;
  }
  session.step = step;
  clearTimeout(session.opening);
  if (step <= session.reviewThrough) return;
  if (session.attempted === position || session.work?.stage === 'clear') return;
  const initial = session.initialDetail;
  const firstArrival =
    context.ready &&
    initial &&
    !navigation &&
    step === 1 &&
    form === session.form &&
    initial.generation === panoramaContextGeneration &&
    surface &&
    surface !== initial.surface;
  if (context.ready) session.initialDetail = null;
  const evidence = context.ready
    ? readMultipleDetailEvidence(form, step, total)
    : { step, total, ready: false };
  const controls = readMultipleReviewControls(
    session,
    detail,
    evidence,
    arrived || firstArrival
  );
  const match = matchMultipleDetail(session, evidence, controls);
  const { decision, row } = match;
  if (
    session.work?.stage === 'check' &&
    (decision.action !== 'fill' || session.work.entry !== row?.entry)
  )
    stopMultipleDetailWork(session);
  recordMultipleDetailAction(session, match.input, decision);
  reportMultipleDetail(session, detail, match);
  return decision.action === 'fill'
    ? fillMultipleDetail(session, detail, row)
    : reviewMultipleDetail(session, detail, match, controls);
}
