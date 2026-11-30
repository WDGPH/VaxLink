let lockedScanChart = null;
let resumeOffer = null;
let resumeRead = 0;
let resumeRunning = false;
let automaticResumeSessionId;
let declinedResume;
let scannerLockedForResume = false;
let lastResumeProbe;
let lastResumeCapacity;
let lockedScanChartBlur;

function clearLockedScanResumeNotices() {
  resumeRead += 1;
  resumeOffer = null;
  lastResumeCapacity = undefined;
  toastResumeOfferSlot?.replaceChildren();
  toastResumeInterruptedSlot?.replaceChildren();
}

function watchForLockedScanResume() {
  let resumeRefreshScheduled = false;
  const refreshResume = () => {
    if (resumeRefreshScheduled || !isPanoramaChartActive()) return;
    resumeRefreshScheduled = true;
    requestAnimationFrame(() => {
      resumeRefreshScheduled = false;
      updateLockedScanResume();
    });
  };
  new MutationObserver(refreshResume).observe(document.body, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'style']
  });
  document.addEventListener('change', (event) => {
    if (
      lockedScanChart?.kind === 'multiple_grid' &&
      lockedScanChart.form.contains(event.target)
    )
      refreshResume();
  });
  window.addEventListener('focus', (event) => {
    if (event?.isTrusted) lockedScanChartBlur = null;
  });
  window.navigation?.addEventListener('navigate', clearLockedScanResumeNotices);
  for (const type of ['pagehide', 'popstate', 'hashchange']) {
    window.addEventListener(type, clearLockedScanResumeNotices);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') clearLockedScanResumeNotices();
  });
  window.addEventListener('blur', (event) => {
    if (!document.hasFocus()) clearLockedScanResumeNotices();
    if (!event?.isTrusted || !lastResumeProbe || document.hasFocus()) return;
    const chart = getLockedScanChart();
    if (chart !== lastResumeProbe) return;
    lockedScanChartBlur = {
      chart,
      at: Date.now() - (performance.now() - event.timeStamp)
    };
  });
}

function availablePanoramaGridRows() {
  return getPanoramaMultipleGridRows().filter((row) => {
    const index = row.getAttribute('data-ri');
    return (
      /^\d+$/.test(index) &&
      isVisible(row) &&
      !getPanoramaMultipleGridRowState(index).agentText
    );
  });
}

function getLockedScanChart() {
  if (
    !panoramaSettingsInitialized ||
    activeWorkflowMode !== 'immunization' ||
    panoramaEntryBlockReason()
  )
    return null;
  const { kind, ready } = getPanoramaFormContext();
  const grid = kind === 'multiple_grid';
  const form = getPanoramaAutofillForm();
  const control =
    form &&
    (grid
      ? getPanoramaMultipleGridAgentField(0)
      : getPanoramaDetailAgentFields(form)[0]);
  const url = location.href;
  if (
    lockedScanChart &&
    (lockedScanChart.form !== form ||
      lockedScanChart.control !== control ||
      lockedScanChart.url !== url ||
      lockedScanChart.kind !== kind)
  )
    lockedScanChart = null;
  if (
    !control ||
    !ready ||
    (grid
      ? autofillSettings[GRID_SCAN_AUTOFILL_KEY] === false ||
        autofillSettings[GRID_DETAIL_AUTOFILL_KEY] === false
      : !['provider_single', 'non_provider_single'].includes(kind) ||
        autofillSettings[SINGLE_SCAN_AUTOFILL_KEY] === false)
  )
    return null;
  lockedScanChart ??= { form, control, url, kind, anchor: crypto.randomUUID() };
  return lockedScanChart;
}

function lockedScanCapacity(chart) {
  return chart.kind === 'multiple_grid'
    ? availablePanoramaGridRows().length
    : 1;
}

function getLockedResumeGridTarget() {
  const [row] = availablePanoramaGridRows();
  if (!row?.isConnected) return null;
  const index = row.getAttribute('data-ri');
  const { agentField, dateField, dateText } =
    getPanoramaMultipleGridRowState(index);
  if (
    !agentField?.isConnected ||
    !dateField?.isConnected ||
    !row.contains(agentField) ||
    !row.contains(dateField) ||
    panoramaDateTimeHasValue(dateText) ||
    [
      ...row.querySelectorAll('input[id*="dateIn"][id$="dateInput_input"]')
    ].some(({ value }) => panoramaDateTimeHasValue(value))
  )
    return null;
  return {
    row,
    index,
    key: row.getAttribute('data-rk'),
    agentField,
    dateField
  };
}

function isLockedResumeGridTargetCurrent(expected, assignment) {
  if (assignment) {
    // Agent selection can run Panorama code before the date write.
    const { row, index, key, agentField, dateField } = expected;
    return (
      assignment.row === row &&
      assignment.index === index &&
      assignment.key === key &&
      getPanoramaMultipleGridRows().includes(row) &&
      row.contains(agentField) &&
      row.contains(dateField) &&
      getPanoramaMultipleGridAgentField(index) === agentField &&
      getPanoramaMultipleGridDate1Field(index) === dateField
    );
  }
  const current = getLockedResumeGridTarget();
  return (
    current?.row === expected.row &&
    current.index === expected.index &&
    current.key === expected.key &&
    current.agentField === expected.agentField &&
    current.dateField === expected.dateField
  );
}

function readLockedScanOffer(chart, capacity = lockedScanCapacity(chart)) {
  return chrome.runtime.sendMessage({
    action: 'getLockedScanResume',
    anchor: chart.anchor,
    kind: chart.kind,
    capacity
  });
}

function recordDeclinedLockedResume(sessionId, reason) {
  if (!declinedResume || declinedResume.sessionId !== sessionId)
    declinedResume = { sessionId, reasons: new Set() };
  if (declinedResume.reasons.has(reason)) return;
  declinedResume.reasons.add(reason);
  const trace = chartActivity?.begin('multiple', 'grid');
  chartActivity?.record(trace, 'locked_resume_declined', { reason });
}

function updateLockedScanResume(refresh = false) {
  if (resumeRunning) return;
  const chart = isPanoramaChartActive() ? getLockedScanChart() : null;
  const capacity = chart ? lockedScanCapacity(chart) : 0;
  if (!refresh && chart === lastResumeProbe && capacity === lastResumeCapacity)
    return;
  if (chart !== lastResumeProbe) toastResumeInterruptedSlot?.replaceChildren();
  lastResumeProbe = chart;
  lastResumeCapacity = capacity;
  const read = ++resumeRead;
  resumeOffer = null;
  toastResumeOfferSlot?.replaceChildren();
  if (!chart || scannerLockedForResume) return;
  const generation = panoramaContextGeneration;
  const grid = chart.kind === 'multiple_grid';
  const gridTarget = grid ? getLockedResumeGridTarget() : null;
  void readLockedScanOffer(chart, capacity)
    .then((offer) => {
      if (!offer?.success || !offer.count || read !== resumeRead) return;
      const sameChart =
        isPanoramaChartActive() && getLockedScanChart() === chart;
      const current = sameChart && generation === panoramaContextGeneration;
      if (grid) {
        if (automaticResumeSessionId === offer.sessionId) return;
        let reason = '';
        if (!sameChart) reason = 'chart_changed';
        else if (
          !panoramaAutofillOwner?.cancelled &&
          panoramaAutofillOwner?.trayDose
        )
          reason = 'tray_in_progress';
        else if (!current) reason = 'chart_changed';
        else if (!gridTarget || !isLockedResumeGridTargetCurrent(gridTarget))
          reason = 'row_changed';
        if (reason) return recordDeclinedLockedResume(offer.sessionId, reason);
        resumeOffer = { ...offer, chart, gridTarget };
        void resumeLockedScans('automatic');
        return;
      }
      if (!current) return;
      resumeOffer = { ...offer, chart };
      showLockedScanResumeOffer(offer.count);
    })
    .catch(() => {});
}

async function resumeLockedScans(trigger = 'manual') {
  if (resumeRunning || !resumeOffer) return;
  const { chart, sessionId, count } = resumeOffer;
  const automatic = trigger === 'automatic';
  let { gridTarget } = resumeOffer;
  if (automatic !== (chart.kind === 'multiple_grid')) return;
  let generation = panoramaContextGeneration;
  const current = () =>
    generation === panoramaContextGeneration &&
    !scannerLockedForResume &&
    isPanoramaChartActive() &&
    getLockedScanChart() === chart;
  if (!current()) return updateLockedScanResume(true);
  // Claim the session before waiting for its first dose. A focus, storage or
  // DOM update must not restart an attempt after staff take over.
  if (automatic) automaticResumeSessionId = sessionId;
  resumeRunning = true;
  const trace = chartActivity?.begin(
    chart.kind === 'multiple_grid' ? 'multiple' : 'single',
    chart.kind === 'multiple_grid' ? 'grid' : 'detail'
  );
  let offer = resumeOffer;
  let filled = 0;
  let stopReason = 'chart_changed';
  let waitingDose;
  let route;
  toastResumeOfferSlot?.replaceChildren();
  toastResumeInterruptedSlot?.replaceChildren();
  chartActivity?.record(trace, 'locked_resume', {
    result: 'started',
    count: 0,
    trigger
  });
  logAnalyticsEvent('locked_batch_resumed', { workflow: 'immunization' });
  try {
    while (filled < count && current() && offer?.sessionId === sessionId) {
      if (automatic && !isLockedResumeGridTargetCurrent(gridTarget)) break;
      // Claim the token before the worker can expose the reserved tray row.
      waitingDose = {
        recordId: offer.captureId,
        token: crypto.randomUUID(),
        reserved: true
      };
      activeTrayReservations.add(waitingDose.token);
      const moved = await chrome.runtime.sendMessage({
        action: 'resumeLockedScan',
        anchor: chart.anchor,
        kind: chart.kind,
        sessionId,
        captureId: offer.captureId,
        token: waitingDose.token
      });
      if (!moved?.success) {
        stopReason = moved?.reason || 'resume_unavailable';
        break;
      }
      if (
        !current() ||
        moved.recordId !== waitingDose.recordId ||
        moved.token !== waitingDose.token ||
        !moved.scannerRoute ||
        (route &&
          (moved.scannerRoute.epoch !== route.epoch ||
            moved.scannerRoute.generation !== route.generation)) ||
        (automatic && !isLockedResumeGridTargetCurrent(gridTarget))
      ) {
        await releaseUnusedTrayDose(waitingDose);
        break;
      }
      route = moved.scannerRoute;
      const data = beginPanoramaAutofill({}, true, {
        automatic: true,
        startBy: route.startBy
      });
      generation = panoramaContextGeneration;
      data._vaxlinkOwner.scannerRoute = route;
      data._vaxlinkOwner.lockedResumeGridTarget = gridTarget;
      const dose = waitingDose;
      waitingDose = null;
      const result = await fillReservedTrayRecord(
        moved.recordId,
        data,
        'locked-resume',
        chart.kind,
        dose
      );
      if (
        chart.kind === 'multiple_grid'
          ? result.status !== 'grid_added' || !result.carryToDetails
          : !isAutofillPending(result) && !isAutofillSuccess(result)
      ) {
        stopReason = 'fill_stopped';
        break;
      }
      filled += 1;
      if (filled < count && current()) {
        if (automatic) {
          gridTarget = getLockedResumeGridTarget();
          if (!gridTarget) {
            stopReason = 'no_grid_rows';
            break;
          }
        }
        offer = await readLockedScanOffer(chart);
      }
    }
  } catch (error) {
    stopReason = 'error';
  } finally {
    if (waitingDose) activeTrayReservations.delete(waitingDose.token);
    resumeRunning = false;
    const complete = filled === count;
    chartActivity?.record(trace, 'locked_resume', {
      result: complete ? 'assigned' : stopReason,
      count: filled,
      trigger
    });
    if (!complete) {
      logAnalyticsEvent('locked_batch_interrupted', {
        workflow: 'immunization'
      });
      if (current()) showLockedScanResumeInterruption();
    }
    updateLockedScanResume(true);
  }
}
