let lockedScanChart = null;
let resumeRead = 0;
let resumeRunning = false;
let automaticResumeSessionId;
let delayedGridOffer;
let declinedResume;
let scannerLockedForResume = false;
let lastResumeProbe;
let lastResumeCapacity;
let lockedScanChartBlur;
let pausedGrid;
let gridAtLock;
let waitingGridOffer;

const GRID_UNLOCK_RECHECK_MS = [500, 1000, 2000, 4000, 4000];

function clearLockedScanResumeNotices() {
  resumeRead += 1;
  lastResumeCapacity = undefined;
  toastResumeInterruptedSlot?.replaceChildren();
  clearWaitingGridOffer();
}

function clearWaitingGridOffer() {
  waitingGridOffer = undefined;
  toastWaitingGridSlot?.replaceChildren();
}

function updateResumeLockState(locked) {
  if (locked && !scannerLockedForResume) gridAtLock = pausedGrid;
  scannerLockedForResume = locked;
  if (locked && resumeRunning) cancelPanoramaAutofill();
}

function retirePausedGrid() {
  pausedGrid = undefined;
  clearLockedScanResumeNotices();
}

function readCurrentPauseAnchor(chart) {
  if (
    pausedGrid &&
    pausedGrid.chart === chart &&
    (pausedGrid.target
      ? isLockedResumeGridTargetCurrent(pausedGrid.target)
      : !availablePanoramaGridRows().length)
  )
    return pausedGrid.anchor;
}

function updatePausedGrid(chart) {
  if (chart.kind !== 'multiple_grid' || readCurrentPauseAnchor(chart)) return;
  clearWaitingGridOffer();
  const target = getLockedResumeGridTarget();
  pausedGrid = target
    ? { chart, target, anchor: crypto.randomUUID() }
    : undefined;
}

function offerWaitingGridScans(offer, chart, generation, pause) {
  const { sessionId, count, total, ids } = offer;
  if (
    !pause ||
    pause !== pausedGrid ||
    readCurrentPauseAnchor(chart) !== pause.anchor ||
    !sessionId ||
    !Number.isSafeInteger(count) ||
    !Number.isSafeInteger(total) ||
    !Array.isArray(ids) ||
    count < 0 ||
    count > total ||
    count !== ids.length ||
    !total
  )
    return clearWaitingGridOffer();

  const shown = waitingGridOffer;
  if (
    shown?.pause === pause &&
    shown.generation === generation &&
    shown.sessionId === sessionId &&
    shown.count === count &&
    shown.total === total &&
    ids.length === shown.ids.length &&
    ids.every((id, index) => id === shown.ids[index])
  )
    return;
  const snapshot = {
    pause,
    sessionId,
    generation,
    count,
    total,
    ids: [...ids]
  };
  waitingGridOffer = snapshot;
  showWaitingGridScans(snapshot, () => {
    if (
      waitingGridOffer !== snapshot ||
      resumeRunning ||
      scannerLockedForResume ||
      !isPanoramaChartActive() ||
      getLockedScanChart() !== chart ||
      panoramaContextGeneration !== generation ||
      readCurrentPauseAnchor(chart) !== pause.anchor ||
      (!panoramaAutofillOwner?.cancelled && panoramaAutofillOwner?.trayDose)
    )
      return;

    const targets = availableGridResumeTargets().slice(0, count);
    if (!count || targets.length !== count) return;
    clearWaitingGridOffer();
    void resumeLockedScans(
      { sessionId, count, captureId: ids[0] },
      chart,
      pause.target,
      { pause, targets, ids: ids.slice(0, count) }
    );
  });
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
    attributeFilter: ['class', 'hidden', 'style', 'data-ri', 'data-rk']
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
  window.navigation?.addEventListener('navigate', retirePausedGrid);
  for (const type of ['pagehide', 'popstate', 'hashchange']) {
    window.addEventListener(type, retirePausedGrid);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') clearLockedScanResumeNotices();
    else refreshResume();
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

function getLockedScanChart({ includeUnready = false } = {}) {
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
  const date =
    !grid &&
    form &&
    getPanoramaAdministeredDateTimeFields(
      { _vaxlinkOwner: { form } },
      { includeDisabled: true }
    ).dateField;
  const url = location.href;
  if (
    lockedScanChart &&
    (lockedScanChart.form !== form ||
      lockedScanChart.control !== control ||
      lockedScanChart.date !== date ||
      lockedScanChart.url !== url ||
      lockedScanChart.kind !== kind)
  )
    lockedScanChart = null;
  if (
    !control ||
    (!ready && (!includeUnready || !lockedScanChart)) ||
    (grid
      ? autofillSettings[GRID_SCAN_AUTOFILL_KEY] === false
      : !['provider_single', 'non_provider_single'].includes(kind) ||
        autofillSettings[SINGLE_SCAN_AUTOFILL_KEY] === false)
  )
    return null;
  lockedScanChart ??= {
    form,
    control,
    date,
    url,
    kind,
    anchor: crypto.randomUUID()
  };
  return lockedScanChart;
}

function lockedScanCapacity(chart) {
  return chart.kind === 'multiple_grid'
    ? availableGridResumeTargets().length
    : 1;
}

function availableGridResumeTargets() {
  const targets = [];
  for (const row of availablePanoramaGridRows()) {
    const target = getLockedResumeGridTarget(row);
    if (!target) break;
    targets.push(target);
  }
  return targets;
}

function getLockedResumeGridTarget(row = availablePanoramaGridRows()[0]) {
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
    const { row, index, key, agentField } = expected;
    return (
      assignment.row === row &&
      assignment.index === index &&
      assignment.key === key &&
      getPanoramaMultipleGridRows().includes(row) &&
      row.contains(agentField) &&
      getPanoramaMultipleGridAgentField(index) === agentField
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

function readLockedScanOffer(
  chart,
  capacity = lockedScanCapacity(chart),
  retrySessionId,
  pauseAnchor = readCurrentPauseAnchor(chart)
) {
  return chrome.runtime.sendMessage({
    action: 'getLockedScanResume',
    anchor: chart.anchor,
    kind: chart.kind,
    capacity,
    ...(pauseAnchor && { pauseAnchor }),
    ...(retrySessionId && { retrySessionId })
  });
}

function recordDeclinedLockedResume(sessionId, kind, reason) {
  if (!declinedResume || declinedResume.sessionId !== sessionId)
    declinedResume = { sessionId, reasons: new Set() };
  if (declinedResume.reasons.has(reason)) return;
  declinedResume.reasons.add(reason);
  const grid = kind === 'multiple_grid';
  const trace = chartActivity?.begin(
    grid ? 'multiple' : 'single',
    grid ? 'grid' : 'detail'
  );
  chartActivity?.record(trace, 'locked_resume_declined', { reason });
}

function updateLockedScanResume(refresh = false) {
  if (resumeRunning) return;
  const active = isPanoramaChartActive();
  const chart = active ? getLockedScanChart() : null;
  if (
    !chart &&
    active &&
    waitingGridOffer &&
    getLockedScanChart({ includeUnready: true }) === lastResumeProbe &&
    readCurrentPauseAnchor(lastResumeProbe)
  )
    return;
  const previousPause = pausedGrid;
  if (chart && !scannerLockedForResume) updatePausedGrid(chart);
  const pause = pausedGrid;
  const capacity = chart ? lockedScanCapacity(chart) : 0;
  if (
    !refresh &&
    chart === lastResumeProbe &&
    capacity === lastResumeCapacity &&
    pause === previousPause
  )
    return;
  if (chart !== lastResumeProbe) {
    toastResumeInterruptedSlot?.replaceChildren();
    clearWaitingGridOffer();
  }
  lastResumeProbe = chart;
  lastResumeCapacity = capacity;
  const read = ++resumeRead;
  if (!chart || scannerLockedForResume) return;
  const generation = panoramaContextGeneration;
  const grid = chart.kind === 'multiple_grid';
  const pinned = gridAtLock?.chart === chart ? gridAtLock : pause;
  const gridTarget = grid
    ? (pinned?.target ?? getLockedResumeGridTarget())
    : null;
  void readLockedScanOffer(chart, capacity)
    .then(async (offer) => {
      const retrySession = offer?.retrySessionId;
      if (
        grid &&
        retrySession &&
        read === resumeRead &&
        delayedGridOffer?.sessionId !== retrySession
      )
        // A capacity change can start a fresh probe while Chrome regains
        // focus. Keep that probe tied to the row we saw at unlock.
        delayedGridOffer = { sessionId: retrySession, generation, gridTarget };
      for (const delay of grid ? GRID_UNLOCK_RECHECK_MS : [500]) {
        if (
          !retrySession ||
          offer?.retrySessionId !== retrySession ||
          read !== resumeRead
        )
          break;
        // Windows can report unlock before Chrome reports its window focused.
        // Recheck the offer without starting a fill or following a chart change.
        await new Promise((resolve) => setTimeout(resolve, delay));
        if (
          read !== resumeRead ||
          generation !== panoramaContextGeneration ||
          scannerLockedForResume ||
          !isPanoramaChartActive() ||
          getLockedScanChart() !== chart ||
          (grid &&
            (!gridTarget || !isLockedResumeGridTargetCurrent(gridTarget)))
        )
          return;
        offer = await readLockedScanOffer(chart, capacity, retrySession);
      }
      if (read !== resumeRead) return;
      if (offer?.success && offer.manual === true) {
        if (
          !grid ||
          !isPanoramaChartActive() ||
          getLockedScanChart() !== chart ||
          generation !== panoramaContextGeneration
        )
          return clearWaitingGridOffer();
        return offerWaitingGridScans(offer, chart, generation, pause);
      }
      clearWaitingGridOffer();
      if (
        !offer?.success ||
        !offer.count ||
        automaticResumeSessionId === offer.sessionId
      )
        return;
      const sameChart =
        isPanoramaChartActive() && getLockedScanChart() === chart;
      const original =
        grid && delayedGridOffer?.sessionId === offer.sessionId
          ? delayedGridOffer
          : { generation, gridTarget };
      const current =
        sameChart &&
        original.generation === panoramaContextGeneration &&
        generation === panoramaContextGeneration;
      let reason = '';
      if (!sameChart) reason = 'chart_changed';
      else if (
        !panoramaAutofillOwner?.cancelled &&
        panoramaAutofillOwner?.trayDose
      )
        reason = 'tray_in_progress';
      else if (!current) reason = 'chart_changed';
      else if (
        grid &&
        ((pinned && pinned !== pausedGrid) ||
          !original.gridTarget ||
          !isLockedResumeGridTargetCurrent(original.gridTarget))
      )
        reason = 'row_changed';
      if (reason) {
        if (!grid) automaticResumeSessionId = offer.sessionId;
        return recordDeclinedLockedResume(offer.sessionId, chart.kind, reason);
      }
      void resumeLockedScans(offer, chart, gridTarget);
    })
    .catch(() => {});
}

async function resumeLockedScans(offer, chart, gridTarget, manual) {
  const { sessionId, count } = offer;
  const grid = chart.kind === 'multiple_grid';
  let generation = panoramaContextGeneration;
  const current = () =>
    generation === panoramaContextGeneration &&
    !scannerLockedForResume &&
    (!manual || pausedGrid === manual.pause) &&
    isPanoramaChartActive() &&
    getLockedScanChart() === chart;
  // Claim the session before waiting for its first dose. A focus, storage or
  // DOM update must not restart an attempt after staff take over.
  if (!manual) automaticResumeSessionId = sessionId;
  const trigger = manual ? 'manual' : 'automatic';
  resumeRunning = true;
  const trace = chartActivity?.begin(
    grid ? 'multiple' : 'single',
    grid ? 'grid' : 'detail'
  );
  let filled = 0;
  let stopReason = 'chart_changed';
  let waitingDose;
  let partialGridRow;
  let mappingRequestShown = false;
  let singlePending = false;
  let route;
  toastResumeInterruptedSlot?.replaceChildren();
  const report = (result, count = filled) =>
    recordChartEvent(
      'locked_resume',
      { result, count, trigger },
      { workflow: 'immunization' },
      trace
    );
  report('started');
  try {
    while (filled < count && current() && offer?.sessionId === sessionId) {
      if (grid && !isLockedResumeGridTargetCurrent(gridTarget)) break;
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
        token: waitingDose.token,
        ...(manual && { manual: true, pauseAnchor: manual.pause.anchor })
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
        (grid && !isLockedResumeGridTargetCurrent(gridTarget))
      ) {
        const unused = waitingDose;
        waitingDose = null;
        await releaseUnusedTrayDose(unused);
        break;
      }
      route = moved.scannerRoute;
      const data = beginPanoramaAutofill({}, true, {
        automatic: true,
        startBy: route.startBy
      });
      generation = panoramaContextGeneration;
      data._vaxlinkOwner.scannerRoute = route;
      if (grid) data._vaxlinkOwner.lockedResumeGridTarget = gridTarget;
      else data._vaxlinkOwner.lockedResumeSingleChart = chart;
      const dose = waitingDose;
      waitingDose = null;
      const result = await fillReservedTrayRecord(
        moved.recordId,
        data,
        'locked-resume',
        chart.kind,
        dose
      );
      if (!grid && isAutofillPending(result)) {
        singlePending = true;
        const owner = data._vaxlinkOwner;
        owner.onLockedResumeSettled = (verified) => {
          delete owner.onLockedResumeSettled;
          report(verified ? 'assigned' : 'fill_stopped', verified ? 1 : 0);
        };
        break;
      }
      if (grid ? result.status !== 'grid_added' : !isAutofillSuccess(result)) {
        partialGridRow = result.partialGridRow;
        mappingRequestShown = result.status === 'unknown_agent';
        stopReason = 'fill_stopped';
        break;
      }
      filled += 1;
      if (manual && pausedGrid === manual.pause) {
        if (
          filled < count &&
          !isLockedResumeGridTargetCurrent(manual.targets[filled])
        ) {
          retirePausedGrid();
          break;
        }
        manual.pause.target = getLockedResumeGridTarget();
      }
      if (filled < count && current()) {
        if (grid) {
          gridTarget = manual
            ? manual.targets[filled]
            : getLockedResumeGridTarget();
          if (!gridTarget) {
            stopReason = 'no_grid_rows';
            break;
          }
        }
        offer = manual
          ? { sessionId, captureId: manual.ids[filled] }
          : await readLockedScanOffer(chart);
      }
    }
  } catch (error) {
    stopReason = 'error';
  } finally {
    if (waitingDose) activeTrayReservations.delete(waitingDose.token);
    resumeRunning = false;
    const complete = filled === count;
    report(singlePending ? 'pending' : complete ? 'assigned' : stopReason);
    if (!singlePending && !complete && !mappingRequestShown && current())
      showLockedScanResumeInterruption(partialGridRow);
    updateLockedScanResume(true);
  }
}
