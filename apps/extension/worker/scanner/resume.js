const resumeActivity = new Map();

const LOCKED_SCAN_SETTINGS = [
  WORKFLOW_MODE_KEY,
  GRID_SCAN_AUTOFILL_KEY,
  SINGLE_SCAN_AUTOFILL_KEY
];

function lockedScanTarget(request, sender) {
  if (
    !isChartMessageSender(sender) ||
    typeof sender.documentId !== 'string' ||
    !sender.documentId ||
    !Number.isInteger(sender.tab.windowId) ||
    typeof request.anchor !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(request.anchor) ||
    !['multiple_grid', 'provider_single', 'non_provider_single'].includes(
      request.kind
    )
  )
    return null;
  return {
    tabId: sender.tab.id,
    windowId: sender.tab.windowId,
    documentId: sender.documentId,
    anchor: request.anchor,
    kind: request.kind
  };
}

function lockedScanEnabled(target, settings) {
  return (
    normalizeWorkflowMode(settings) === 'immunization' &&
    (target.kind === 'multiple_grid'
      ? settings[GRID_SCAN_AUTOFILL_KEY] !== false
      : settings[SINGLE_SCAN_AUTOFILL_KEY] !== false)
  );
}

function sameResumeTarget(left, right) {
  return (
    !!left &&
    !!right &&
    ['tabId', 'windowId', 'documentId', 'anchor', 'kind'].every(
      (key) => left[key] === right[key]
    )
  );
}

function lockedScanSessionBlock(target, session, panoramaRoute) {
  if (session?.state !== 'active' || !session.unlockedAt) return 'lock_active';
  if (session.interrupted || session.id === interruptedScannerLockId)
    return 'interrupted';
  if (
    session.resumeDestinationChanged ||
    session.id === changedGridResumeSessionId
  )
    return 'destination_changed';
  if (!session.resumeTarget) return 'no_lock_witness';
  if (!sameScannerChartRoute(session.resumeTarget.panoramaRoute, panoramaRoute))
    return 'destination_changed';
  if (!sameResumeTarget(target, session.resumeTarget)) return 'chart_mismatch';
  if (target.kind !== 'multiple_grid' && session.resumeCaptureCount !== 1)
    return 'single_batch';
  return null;
}

function eligibleResumeDose(row) {
  return (
    row &&
    typeof row.lot === 'string' &&
    row.lot.trim() &&
    row.dose_tracking === 'single_use' &&
    getTrayRemainingDoses(row) === 1 &&
    !doseReservations(row).length &&
    !row.lookup_error &&
    !globalThis.VaxLinkScanData.productUseIssue(row) &&
    (globalThis.vaxlinkVaccineLabel(row) || row.din) &&
    !globalThis.VaxLinkExpiryDate.blocksChartUse(row)
  );
}

function eligibleResumeScans(rows, id, manual) {
  const order = (row) =>
    manual ? row.grid_pause?.order : row.locked_resume_order;
  return (Array.isArray(rows) ? rows : [])
    .filter(
      (row) =>
        eligibleResumeDose(row) &&
        (manual
          ? row.grid_pause?.id === id && !row.grid_pause.dispatch
          : row.captured_while_locked === true &&
            row.lock_session_id === id &&
            !row.grid_pause) &&
        Number.isSafeInteger(order(row)) &&
        order(row) > 0
    )
    .sort((a, b) => order(a) - order(b));
}

function recordResumeDecision(sessionId, target, event, result, fields = {}) {
  if (!sessionId) return;
  if (!resumeActivity.has(sessionId)) {
    // A lock and a staff-confirmed batch can both be open on this grid.
    if (resumeActivity.size >= 2)
      resumeActivity.delete(resumeActivity.keys().next().value);
    resumeActivity.set(sessionId, new Set());
  }
  const seen = resumeActivity.get(sessionId);
  const grid = target.kind === 'multiple_grid';
  const key = `${target.kind}:${event}:${result}:${fields.scanKey || ''}`;
  // The chart probes on focus and form changes, and between dose claims.
  // Keep the first observation for each outcome in this lock session.
  if (seen.has(key) || seen.size >= 250) return;
  seen.add(key);
  recordWorkerActivity(
    event,
    { result, ...fields },
    grid ? 'multiple' : 'single',
    grid ? 'grid' : 'detail'
  );
}

async function waitForLockedScannerWrites() {
  const writes = [
    lockedScannerCaptureWrites,
    longRangeScanWrites,
    scannerStatusWriteQueue,
    scannerWorkflowReceipts
  ];
  await Promise.allSettled(writes);
  await scannerLockStateWrites;
  return writes;
}

async function getLockedScanResume(
  target,
  capacity,
  retrySessionId,
  pauseAnchor
) {
  const empty = { success: true, sessionId: null, captureId: null, count: 0 };
  const foreground = scannerForegroundChanges;
  const observed = observeScannerChartRoute();
  await waitForLockedScannerWrites();
  const [route, probe, previousGrid, settings] = await Promise.all([
    getActiveScannerChartRoute(target.tabId, undefined, target.windowId),
    probeLockedScanAnchor(target),
    readWaitingGrid(),
    getStorage([
      SCANNER_LOCK_SESSION_KEY,
      MULTIPLE_INJECT_QUEUE_KEY,
      ...LOCKED_SCAN_SETTINGS
    ])
  ]);
  const anchor = probe.success && probe.anchor.ready === true;
  const session = settings[SCANNER_LOCK_SESSION_KEY];
  const rows = settings[MULTIPLE_INJECT_QUEUE_KEY];
  const previousDose =
    sameResumeTarget(target, previousGrid) &&
    eligibleResumeScans(rows, previousGrid.id, true)[0];
  const report = (result, eligible = 0, count = 0) => {
    recordResumeDecision(
      previousDose ? previousGrid.id : session?.id,
      target,
      'locked_resume_offer',
      result,
      {
        ...(previousDose && { scanKey: previousDose.id }),
        eligible: Math.min(eligible, 250),
        count: Math.min(count, 250)
      }
    );
    return empty;
  };
  const reportFocusLoss = async (reason) => {
    const result = report(reason);
    if (
      previousDose &&
      previousGrid.pauseAnchor === pauseAnchor &&
      anchor &&
      lockedScanEnabled(target, settings) &&
      (await getExclusivePanoramaTab(target.tabId, previousGrid.panoramaRoute))
        .success
    )
      return { ...result, retrySessionId: previousGrid.id };
    return result;
  };
  if (
    retrySessionId &&
    retrySessionId !== session?.id &&
    retrySessionId !== previousGrid?.id
  )
    return report('lock_session_changed');
  if (foreground !== scannerForegroundChanges)
    return reportFocusLoss('foreground_changed');
  if (!route.success) {
    const result = ['inactive_chart', 'route_changed'].includes(route.reason)
      ? await reportFocusLoss(route.reason)
      : report(route.reason);
    if (result.retrySessionId) return result;
    if (
      (!retrySessionId || target.kind === 'multiple_grid') &&
      ['inactive_chart', 'route_changed'].includes(route.reason) &&
      anchor &&
      capacity &&
      lockedScanEnabled(target, settings) &&
      sameResumeTarget(target, session?.resumeTarget) &&
      !(await lockedRetryBlocked(target, session)) &&
      eligibleResumeScans(
        settings[MULTIPLE_INJECT_QUEUE_KEY],
        session.id,
        false
      ).length
    )
      return { ...result, retrySessionId: session.id };
    return result;
  }
  if (!anchor) return report(probe.reason || 'anchor_unavailable');
  if (!lockedScanEnabled(target, settings)) return report('autofill_disabled');
  const current = () =>
    foreground === scannerForegroundChanges && observed === scannerChartRoute;
  if (!current() || probe.anchor.focused === false)
    return reportFocusLoss('foreground_changed');
  await saveScannerResumeWitness(
    { ...target, panoramaRoute: route.panoramaRoute },
    undefined,
    current
  );
  const grid = await rememberWaitingGrid(
    target,
    target.kind === 'multiple_grid' &&
      pauseAnchor &&
      probe.anchor.pauseAnchor === pauseAnchor
      ? pauseAnchor
      : null,
    route.panoramaRoute,
    current
  );

  if (!current()) return reportFocusLoss('foreground_changed');
  const waiting = grid && eligibleResumeScans(rows, grid.id, true);
  if (waiting?.length) {
    const count = Math.min(waiting.length, capacity);
    recordResumeDecision(
      grid.id,
      target,
      'locked_resume_offer',
      'waiting_grid',
      {
        eligible: Math.min(waiting.length, 250),
        count: Math.min(count, 250),
        scanKey: waiting[0].id
      }
    );
    return {
      success: true,
      manual: true,
      sessionId: grid.id,
      captureId: waiting[0].id,
      ids: waiting.slice(0, count).map((row) => row.id),
      total: waiting.length,
      count
    };
  }
  if (!session || (retrySessionId && retrySessionId !== session.id))
    return empty;
  const blocked = lockedScanSessionBlock(target, session, route.panoramaRoute);
  if (blocked) return report(blocked);
  const eligible = eligibleResumeScans(rows, session.id, false);
  if (!eligible.length) return report('no_eligible_scans');
  if (!capacity) return report('no_grid_rows', eligible.length);
  const count = Math.min(eligible.length, capacity);
  report('available', eligible.length, count);
  return {
    success: true,
    sessionId: session.id,
    captureId: eligible[0].id,
    count
  };
}

async function lockedRetryBlocked(target, session) {
  const exclusive = await getExclusivePanoramaTab(
    target.tabId,
    session.resumeTarget.panoramaRoute
  );
  return (
    !exclusive.success ||
    lockedScanSessionBlock(target, session, exclusive.panoramaRoute)
  );
}

async function resumeLockedScan(
  target,
  { sessionId, captureId, token, manual = false, pauseAnchor }
) {
  const unavailable = {
    success: false,
    reason: 'resume_unavailable',
    error: 'The chart or tray changed. Check the tray before continuing.'
  };
  const [captures, uploads, statuses, workflows] =
    await waitForLockedScannerWrites();
  // A click confirms particular IDs. A new scanner frame can join the tray
  // without changing that choice. Automatic unlock still needs the whole batch.
  const automaticBatchChanged = () =>
    !manual &&
    (captures !== lockedScannerCaptureWrites ||
      uploads !== longRangeScanWrites ||
      statuses !== scannerStatusWriteQueue ||
      workflows !== scannerWorkflowReceipts);
  const route = await getActiveScannerChartRoute(
    target.tabId,
    undefined,
    target.windowId
  );
  if (!route.success) {
    if (resumeActivity.has(sessionId))
      recordResumeDecision(
        sessionId,
        target,
        'locked_resume_claim',
        'route_unavailable'
      );
    return unavailable;
  }

  // Resume and ordinary Use reserve the same existing tray dose. Holding the
  // tray writer here prevents either action from claiming it twice.
  return queueTrayWrite(() =>
    withScannerLockSession(async (session) => {
      const snapshot = scannerChartRoute;
      const [active, probe, stored, grid] = await Promise.all([
        getActiveScannerChartRoute(
          target.tabId,
          route.scannerRoute,
          target.windowId
        ),
        probeLockedScanAnchor(target),
        getStorage([MULTIPLE_INJECT_QUEUE_KEY, ...LOCKED_SCAN_SETTINGS]),
        readWaitingGrid()
      ]);
      const report = (result) => {
        recordResumeDecision(sessionId, target, 'locked_resume_claim', result, {
          scanKey: captureId
        });
        return unavailable;
      };
      if (!active.success) return report(active.reason);
      if (snapshot !== scannerChartRoute) return report('route_unavailable');
      if (
        !probe.success ||
        !probe.anchor.ready ||
        probe.anchor.focused === false
      )
        return report(probe.reason || 'anchor_unavailable');
      if (automaticBatchChanged() || (!manual && session?.id !== sessionId))
        return report('capture_changed');
      if (lastScannerIdleState === 'locked') return report('lock_active');
      if (!lockedScanEnabled(target, stored))
        return report('autofill_disabled');
      if (manual) {
        if (
          grid?.id !== sessionId ||
          probe.anchor.pauseAnchor !== pauseAnchor ||
          !sameWaitingGrid(grid, target, pauseAnchor, active.panoramaRoute)
        )
          return report('destination_changed');
      } else {
        const blocked = lockedScanSessionBlock(
          target,
          session,
          active.panoramaRoute
        );
        if (blocked) return report(blocked);
      }
      const tray = stored[MULTIPLE_INJECT_QUEUE_KEY] || [];
      const next = eligibleResumeScans(tray, sessionId, manual)[0];
      if (
        next?.id !== captureId ||
        tray.filter((row) => row?.id === captureId).length !== 1
      )
        return report('scan_unavailable');

      const updated = await refreshOlderTrayEvidence(next);
      if (manual && (await readWaitingGrid())?.id !== sessionId)
        return report('destination_changed');
      if (snapshot !== scannerChartRoute) return report('route_unavailable');
      if (automaticBatchChanged()) return report('capture_changed');
      if (lastScannerIdleState === 'locked') return report('lock_active');
      const blockedUse =
        globalThis.VaxLinkScanData.productUseIssue(updated) ||
        globalThis.VaxLinkExpiryDate.blocksChartUse(updated);
      const saved = blockedUse
        ? updated
        : withDoseReservations(updated, [
            { token, tabId: target.tabId, documentId: target.documentId }
          ]);
      delete saved.locked_resume_order;
      delete saved.grid_pause;
      try {
        await setStorage({
          [MULTIPLE_INJECT_QUEUE_KEY]: tray.map((row) =>
            row === next ? saved : row
          )
        });
      } catch (error) {
        report('save_failed');
        throw error;
      }
      if (blockedUse) return report('scan_unavailable');
      report('reserved');
      return {
        success: true,
        recordId: captureId,
        token,
        scannerRoute: {
          ...active.scannerRoute,
          startBy: Date.now() + SCANNER_CHART_RESPONSE_MS
        }
      };
    })
  );
}

function handleScannerResumeMessage(request, sender, sendResponse) {
  if (['getLockedScanResume', 'resumeLockedScan'].includes(request.action)) {
    const target = lockedScanTarget(request, sender);
    const offer = request.action === 'getLockedScanResume';
    const validId = (value) =>
      typeof value === 'string' && value.length <= 120 && !!value.trim();
    if (
      !target ||
      (request.pauseAnchor !== undefined &&
        (target?.kind !== 'multiple_grid' ||
          typeof request.pauseAnchor !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(request.pauseAnchor))) ||
      (request.manual !== undefined &&
        (offer || request.manual !== true || !request.pauseAnchor)) ||
      (offer
        ? !Number.isSafeInteger(request.capacity) ||
          request.capacity < 0 ||
          (request.retrySessionId !== undefined &&
            !validId(request.retrySessionId))
        : !validId(request.sessionId) ||
          !validId(request.captureId) ||
          typeof request.token !== 'string' ||
          !/^[a-f0-9-]{36}$/.test(request.token))
    ) {
      sendResponse({ success: false });
      return false;
    }
    const result = offer
      ? getLockedScanResume(
          target,
          request.capacity,
          request.retrySessionId,
          request.pauseAnchor
        )
      : resumeLockedScan(target, request);
    result.then(sendResponse, () =>
      sendResponse({
        success: false,
        reason: 'resume_unavailable',
        error:
          'Could not hand off the scan. Check the chart and the trays before continuing.'
      })
    );
    return true;
  }
}
