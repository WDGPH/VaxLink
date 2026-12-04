let lockedResumeActivity;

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

function lockedScanSessionBlock(target, session) {
  if (session?.state !== 'active' || !session.unlockedAt) return 'lock_active';
  if (session.interrupted || session.id === interruptedScannerLockId)
    return 'interrupted';
  if (
    session.resumeDestinationChanged ||
    session.id === changedGridResumeSessionId
  )
    return 'destination_changed';
  if (!session.resumeTarget) return 'no_lock_witness';
  if (
    !Object.keys(target).every(
      (key) => target[key] === session.resumeTarget[key]
    )
  )
    return 'chart_mismatch';
  if (target.kind !== 'multiple_grid' && session.resumeCaptureCount !== 1)
    return 'single_batch';
  return null;
}

function eligibleLockedScans(session, rows) {
  return (Array.isArray(rows) ? rows : [])
    .filter(
      (row) =>
        row?.lock_session_id === session.id &&
        row.captured_while_locked === true &&
        typeof row.lot === 'string' &&
        row.lot.trim() &&
        Number.isSafeInteger(row.locked_resume_order) &&
        row.locked_resume_order > 0 &&
        row.dose_tracking === 'single_use' &&
        getTrayRemainingDoses(row) === 1 &&
        !doseReservations(row).length &&
        !row.lookup_error &&
        !globalThis.VaxLinkScanData.productUseIssue(row) &&
        (globalThis.vaxlinkVaccineLabel(row) || row.din) &&
        !globalThis.VaxLinkExpiryDate.blocksChartUse(row)
    )
    .sort((a, b) => a.locked_resume_order - b.locked_resume_order);
}

function recordResumeDecision(sessionId, target, event, result, fields = {}) {
  if (!sessionId) return;
  if (lockedResumeActivity?.sessionId !== sessionId)
    lockedResumeActivity = { sessionId, seen: new Set() };
  const grid = target.kind === 'multiple_grid';
  const key = `${target.kind}:${event}:${result}`;
  // The chart probes on focus and form changes, and between dose claims.
  // Keep the first observation for each outcome in this lock session.
  if (lockedResumeActivity.seen.has(key)) return;
  lockedResumeActivity.seen.add(key);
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

async function getLockedScanResume(target, capacity, retrySessionId) {
  const empty = { success: true, sessionId: null, captureId: null, count: 0 };
  const foreground = scannerForegroundChanges;
  await waitForLockedScannerWrites();
  const [route, anchor, settings] = await Promise.all([
    getActiveScannerChartRoute(target.tabId, undefined, target.windowId),
    matchesLockedScanAnchor(target),
    getStorage([
      SCANNER_LOCK_SESSION_KEY,
      MULTIPLE_INJECT_QUEUE_KEY,
      ...LOCKED_SCAN_SETTINGS
    ])
  ]);
  const session = settings[SCANNER_LOCK_SESSION_KEY];
  const report = (result, eligible = 0, count = 0) => {
    recordResumeDecision(session?.id, target, 'locked_resume_offer', result, {
      eligible: Math.min(eligible, 250),
      count: Math.min(count, 250)
    });
    return empty;
  };
  if (foreground !== scannerForegroundChanges)
    return report('foreground_changed');
  if (retrySessionId && retrySessionId !== session?.id)
    return report('lock_session_changed');
  if (!route.success) {
    const result = report(route.reason);
    if (
      (!retrySessionId || target.kind === 'multiple_grid') &&
      ['inactive_chart', 'route_changed'].includes(route.reason) &&
      anchor &&
      capacity &&
      lockedScanEnabled(target, settings) &&
      !lockedScanSessionBlock(target, session) &&
      eligibleLockedScans(session, settings[MULTIPLE_INJECT_QUEUE_KEY]).length
    )
      return { ...result, retrySessionId: session.id };
    return result;
  }
  if (!anchor) return report('anchor_unavailable');
  if (!lockedScanEnabled(target, settings)) return report('autofill_disabled');
  await saveScannerResumeWitness(target);
  if (foreground !== scannerForegroundChanges)
    return report('foreground_changed');
  if (!session) return empty;
  const blocked = lockedScanSessionBlock(target, session);
  if (blocked) return report(blocked);
  const eligible = eligibleLockedScans(
    session,
    settings[MULTIPLE_INJECT_QUEUE_KEY]
  );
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

async function resumeLockedScan(target, { sessionId, captureId, token }) {
  const unavailable = {
    success: false,
    reason: 'resume_unavailable',
    error: 'The chart or tray changed. Check the tray before continuing.'
  };
  const [captures, uploads, statuses, workflows] =
    await waitForLockedScannerWrites();
  const route = await getActiveScannerChartRoute(
    target.tabId,
    undefined,
    target.windowId
  );
  if (!route.success) {
    if (lockedResumeActivity?.sessionId === sessionId)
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
      const [active, anchor, stored] = await Promise.all([
        getActiveScannerChartRoute(
          target.tabId,
          route.scannerRoute,
          target.windowId
        ),
        matchesLockedScanAnchor(target),
        getStorage([MULTIPLE_INJECT_QUEUE_KEY, ...LOCKED_SCAN_SETTINGS])
      ]);
      const report = (result) => {
        recordResumeDecision(
          session?.id,
          target,
          'locked_resume_claim',
          result
        );
        return unavailable;
      };
      if (!active.success || snapshot !== scannerChartRoute)
        return report('route_unavailable');
      if (!anchor) return report('anchor_unavailable');
      if (
        captures !== lockedScannerCaptureWrites ||
        uploads !== longRangeScanWrites ||
        statuses !== scannerStatusWriteQueue ||
        workflows !== scannerWorkflowReceipts ||
        session?.id !== sessionId
      )
        return report('capture_changed');
      if (lastScannerIdleState === 'locked') return report('lock_active');
      if (!lockedScanEnabled(target, stored))
        return report('autofill_disabled');
      const blocked = lockedScanSessionBlock(target, session);
      if (blocked) return report(blocked);
      const tray = stored[MULTIPLE_INJECT_QUEUE_KEY] || [];
      const next = eligibleLockedScans(session, tray)[0];
      if (
        next?.id !== captureId ||
        tray.filter((row) => row?.id === captureId).length !== 1
      )
        return report('scan_unavailable');

      const updated = await refreshOlderTrayEvidence(next);
      if (snapshot !== scannerChartRoute) return report('route_unavailable');
      if (
        captures !== lockedScannerCaptureWrites ||
        uploads !== longRangeScanWrites ||
        statuses !== scannerStatusWriteQueue ||
        workflows !== scannerWorkflowReceipts
      )
        return report('capture_changed');
      if (lastScannerIdleState === 'locked') return report('lock_active');
      const blockedUse =
        globalThis.VaxLinkScanData.productUseIssue(updated) ||
        globalThis.VaxLinkExpiryDate.blocksChartUse(updated);
      const saved = blockedUse
        ? updated
        : withDoseReservations(updated, [
            { token, tabId: target.tabId, documentId: target.documentId }
          ]);
      if (!blockedUse) delete saved.locked_resume_order;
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
      ? getLockedScanResume(target, request.capacity, request.retrySessionId)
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
