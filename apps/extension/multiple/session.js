let activeMultipleSession = null;

function endMultipleSession(reason = 'context_changed') {
  const session = activeMultipleSession;
  activeMultipleSession = null;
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

function failGridDetailNavigation(session, reason) {
  const navigation = session.navigation;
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
    step,
    verifiedThrough: 0,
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

async function takeOverMultipleDetail(trigger, recordId) {
  const session = activeMultipleSession;
  if (!session) return true;
  const { step, total } = currentGridDetailStep();
  if (!(step > 0 && step <= total && total <= session.rows.length)) return true;
  const position = `${step}-of-${total}`;
  const form = getPanoramaAutofillForm();
  const detail = readMultipleDetailSurface(form, session.navigation);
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

  const alreadyAttempted = session.attempted === position;
  session.attempted = position;
  const match = matchMultipleDetail(
    session,
    readMultipleDetailEvidence(form, step, total)
  );
  // Give an explicit tray choice its own unused reservation back, even
  // when the current detail could not be matched automatically.
  const matched = match.row || match.candidate;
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

function observeMultipleSession() {
  const session = activeMultipleSession;
  if (!session) return;
  const navigation = session.navigation;
  if (!isPanoramaChartActive()) return endMultipleSession('chart_inactive');
  const form = getPanoramaAutofillForm();
  const detail = readMultipleDetailSurface(form, navigation);
  const { step, total, position, surface } = detail;
  // Process context changes even while a route check or Lot clear is pending.
  retireStaleMultipleWork(session, detail);
  if (!checkGridDetailChartUrl(session, form, position)) return;
  if (
    navigation &&
    !navigation.resolved &&
    performance.now() >= navigation.until
  )
    return failGridDetailNavigation(session, 'detail_navigation_changed');
  const overview =
    !navigation?.resolved && confirmedGridDeleteOverview(navigation, position);
  if (overview) {
    clearPreviousDetailLotNotice();
    navigation.report('overview_returned', { step: 0, total: 0 });
    confirmGridDetailDelete(session, navigation, 0, overview);
    return endMultipleSession('detail_finished');
  }
  if (
    navigation?.anchorUrl === session.url &&
    (!navigation.form.isConnected || form !== navigation.form)
  )
    return failGridDetailNavigation(session, 'detail_form_changed');
  const context = getPanoramaFormContext();
  if (context.kind === 'multiple_grid' && session.step)
    return failGridDetailNavigation(session, 'grid_returned');
  if (['provider_single', 'non_provider_single'].includes(context.kind))
    return failGridDetailNavigation(session, 'single_form_opened');
  if (context.kind === 'multiple_grid') {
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
  if (context.kind !== 'multiple_detail') {
    stopMultipleDetailWork(session);
    return;
  }
  repeatedGridConfirmation = null;

  if (!(step > 0 && step <= total)) return;
  if (form !== session.form && (!form?.id || form.id !== session.form.id))
    return failGridDetailNavigation(session, 'detail_form_changed');
  const expected = navigation && position === navigation.after;
  if (navigation && !matchesGridDetailNavigation(navigation, form, position))
    return failGridDetailNavigation(session, 'detail_navigation_changed');
  recordGridDetailValidation(session, form, step, total);
  // An unchanged step does not tell us whether Panorama rejected the
  // submission or is still processing it. Keep writes off that step.
  if (navigation && !expected) return;
  if (step < session.step && !(expected && navigation.deleting))
    return failGridDetailNavigation(session, 'detail_step_reversed');
  if (total > session.rows.length)
    return failGridDetailNavigation(session, 'unexpected_step_total');
  const arrived = expected && !navigation.resolved;
  if (arrived) {
    // PrimeFaces can retain the outer form. A new counter alone could
    // leave the previous immunization's Lot control on screen.
    if (
      !context.ready ||
      (form === navigation.form &&
        (!surface || !navigation.surface || surface === navigation.surface))
    )
      return;
    navigation.resolved = true;
    navigation.confirmedForm = form;
    if (!navigation.anchorUrl || navigation.history === 'anchor_hashchange')
      clearTimeout(navigation.timer);
    navigation.report('step_changed', { step, total });
  }
  if (
    expected &&
    context.ready &&
    (navigation.deletedRow || navigation.unusedDose)
  )
    confirmGridDetailDelete(session, navigation, step);
  if (position !== session.position) {
    session.position = position;
    session.defaultLot = null;
    chartActivity?.record(session.trace, 'detail_position', { step, total });
    clearCarryProblem();
    session.retryUntil = performance.now() + 10000;
  }
  session.step = step;
  clearTimeout(session.opening);
  if (session.attempted === position || session.work?.stage === 'clear') return;
  const initial = session.initialDetail;
  const firstArrival =
    context.ready &&
    initial &&
    !navigation &&
    step === 1 &&
    form === session.form &&
    initial.generation === panoramaContextGeneration &&
    gridDetailLotSurface(form) &&
    gridDetailLotSurface(form) !== initial.surface;
  if (context.ready) session.initialDetail = null;
  const match = context.ready
    ? matchMultipleDetail(
        session,
        readMultipleDetailEvidence(form, step, total)
      )
    : { reason: 'detail_not_ready' };
  if (
    session.work?.stage === 'check' &&
    session.work.entry !== match.row?.entry
  )
    stopMultipleDetailWork(session);
  const review = reportMultipleDetail(
    session,
    detail,
    match,
    arrived || firstArrival
  );
  if (!match.row) return review;
  return fillMultipleDetail(session, detail, match.row);
}
