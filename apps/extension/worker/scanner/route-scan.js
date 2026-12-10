let lockedScannerCaptureWrites = Promise.resolve();
let gridScannerDeliveries = Promise.resolve();

async function sendScannerBarcodeFeedback(
  destination,
  chart,
  scannerRoute,
  feedback,
  scannerResultSound
) {
  if (
    !destination ||
    !chart?.contextToken ||
    !chart.ready ||
    chart.stale ||
    !(await getActiveScannerChartRoute(destination.id, scannerRoute)).success
  )
    return;
  chrome.tabs.sendMessage(
    destination.id,
    {
      action: 'showScannerBarcodeFeedback',
      contextToken: chart.contextToken,
      scannerResultSound,
      feedback
    },
    { frameId: 0 },
    () => void chrome.runtime.lastError
  );
}

async function saveScannerScanForReview(
  scan,
  workflow,
  lockSession,
  reviewOnly = false,
  waiting = null
) {
  const locked = lockSession
    ? {
        locked: true,
        lockSessionId: lockSession.id,
        pinnedTabId: lockSession.tabId
      }
    : {};
  const context = lockSession ? buildLockedScanQueueContext(lockSession) : {};
  const review = {
    routed: false,
    queued: true,
    workflow,
    scanKey: scan.captureId,
    ...locked
  };
  if ((lockSession || waiting) && workflow === 'immunization') {
    Object.assign(context, {
      id: scan.captureId,
      dose_tracking: 'single_use',
      remaining_doses: 1,
      total_doses: 1
    });
    if (waiting) context.grid_pause = { id: waiting.id };
    // Even without a chart witness, a live lock capture can be reviewed.
    if (lockSession && !reviewOnly) context.locked_resume_order = 0;
    if (!waiting && lockSession?.resumeTarget && !reviewOnly) {
      // Count even rejected scans. Removing a scan must never turn a batch
      // into an offer to fill a Single Immunization form.
      const order = await withScannerLockSession(async (session) => {
        if (session?.id !== lockSession.id) return 0;
        const count = session.resumeCaptureCount + 1;
        await setStorage({
          [SCANNER_LOCK_SESSION_KEY]: { ...session, resumeCaptureCount: count }
        });
        return count;
      });
      if (order) context.locked_resume_order = order;
    }
  }
  const saved = await saveScannerScanToWorkflowQueue(
    scan,
    workflow === 'immunization' ? 'multiple' : 'inventory',
    { context, preserveEveryScan: !!lockSession || reviewOnly, reviewOnly }
  );
  if (saved.rejection) {
    const pendingCount = await enqueuePendingScan({
      ...scan,
      ...buildLockedScanQueueContext(lockSession),
      pending_workflow: workflow,
      ...(saved.rejection.status === 'expired' && {
        expiryAtCapture: saved.rejection.expiry
      }),
      ...(saved.rejection.vaccine && { vaccine: saved.rejection.vaccine }),
      reviewState: saved.rejection.status
    });
    if (lockSession) recordWorkerActivity('locked_capture', { result: 'held' });
    return {
      ...review,
      queuedToWorkflow: false,
      pendingCount,
      response: saved?.rejection
    };
  }
  if (waiting && !saved.record?.duplicate_ignored)
    recordTrayMutation(
      saved.storageKey,
      'add',
      'scanner',
      'waiting_grid',
      saved.record.id
    );
  if (lockSession) recordWorkerActivity('locked_capture', { result: 'tray' });
  return {
    ...review,
    ...(saved.record?.duplicate_ignored && { duplicate_ignored: true }),
    queued: !saved.record?.duplicate_ignored,
    queuedToWorkflow: !saved.record?.duplicate_ignored,
    ...(saved.record?.nvc_product_status === 'unidentified' && {
      unidentifiedProduct: true
    }),
    storageKey: saved.storageKey,
    queueSizeAfter: saved.record?.queueSizeAfter || 0
  };
}

function routeScanToActiveSupportedTab(scan, observeRouting, workflow) {
  // Take a turn at receipt, before a chart probe or lookup can finish out of
  // order. Only grid fills hold the turn until the chart responds.
  const earlierGridScans = gridScannerDeliveries;
  let finishGridTurn;
  const turn = new Promise((resolve) => {
    finishGridTurn = resolve;
  });
  gridScannerDeliveries = earlierGridScans.then(() => turn);
  return routeScannerScan(
    scan,
    observeRouting,
    earlierGridScans,
    finishGridTurn,
    workflow
  ).finally(() => {
    undispatchedGridScans.delete(scan.captureId);
    finishGridTurn();
  });
}

async function routeScannerScan(
  scan,
  observeRouting,
  earlierGridScans,
  finishGridTurn,
  workflow
) {
  const scannerResultSound = scan.device?.profileId === LIVE_SSI_PROFILE_ID;
  // Pin the destination before storage waits; focus changes never redirect it.
  const snapshot = observeScannerChartRoute();
  const capture = observeScannerLockAtCapture();
  const waitingAtReceipt = readWaitingGrid();
  const chartAtReceipt = getFocusedScannerTab().then(async (destination) => {
    const chart =
      destination && snapshot === scannerChartRoute
        ? getScannerDestinationContext(destination.id)
        : Promise.resolve(null);
    const preferences = await getStorage([
      SINGLE_SCAN_AUTOFILL_KEY,
      GRID_SCAN_AUTOFILL_KEY,
      VaxLinkWorkflow.NOTICE_LEVELS.review.key
    ]);
    return { destination, chart: await chart, preferences };
  });
  // Assign a place in the tray when the frame arrives. A slow chart
  // probe or an unlock must not reorder captures or hide a second Single scan.
  const lockedWrite = lockedScannerCaptureWrites.then(async () => {
    const { lockSession } = await capture;
    const waiting = await gridWaitingAtReceipt(
      waitingAtReceipt,
      chartAtReceipt,
      workflow,
      capture
    );
    if (!lockSession && !waiting) return null;
    try {
      if (waiting?.dispatch) {
        const grid = waiting.grid;
        undispatchedGridScans.add(scan.captureId);
        const saved = await saveScannerScanToWorkflowQueue(scan, 'multiple', {
          context: {
            id: scan.captureId,
            grid_pause: { id: grid.id, dispatch: true }
          }
        });
        return { grid, saved };
      }
      return await saveScannerScanForReview(
        scan,
        await workflow,
        lockSession,
        false,
        waiting?.grid
      );
    } catch (error) {
      if (lockSession) {
        await interruptScannerLock(lockSession.id).catch(() => {});
        recordWorkerActivity('locked_capture', { result: 'save_failed' });
      }
      throw error;
    }
  });
  lockedScannerCaptureWrites = lockedWrite.catch(() => {});
  const [captureLock, routeContext, workflowMode, scannerRoute] =
    await Promise.all([capture, chartAtReceipt, workflow, snapshot]);
  const { idleState, lockSession } = captureLock;
  const { destination, chart, preferences } = routeContext;
  const contextToken = chart?.contextToken || null;
  observeRouting?.({
    workflow: workflowMode,
    form: chart?.formContext?.kind ?? null,
    formBlockedBy: chart?.formContext?.blockedBy ?? null,
    chartReady: chart?.ready === true,
    formReady: chart?.formContext?.ready === true,
    singleAutofill: preferences[SINGLE_SCAN_AUTOFILL_KEY] !== false,
    gridAutofill: preferences[GRID_SCAN_AUTOFILL_KEY] !== false
  });
  const immunization = workflowMode === 'immunization';
  const readyKind =
    chart?.ready && chart.formContext?.ready ? chart.formContext.kind : null;
  const direct =
    immunization &&
    preferences[SINGLE_SCAN_AUTOFILL_KEY] !== false &&
    ['provider_single', 'non_provider_single'].includes(readyKind);
  const sendToGrid =
    immunization &&
    preferences[GRID_SCAN_AUTOFILL_KEY] !== false &&
    readyKind === 'multiple_grid';

  const diverted = await lockedWrite;
  if (!sendToGrid || (diverted && !diverted.saved)) finishGridTurn();
  if (diverted && !diverted.saved) return diverted;
  let reviewState;
  if (idleState === 'unavailable') reviewState = 'lock_unavailable';
  else if (idleState === 'unknown') reviewState = 'lock_unknown';
  else if (chart?.stale) reviewState = 'stale_chart';
  else if ((direct || sendToGrid) && !scannerRoute) reviewState = 'check_chart';
  else if (destination && snapshot !== scannerChartRoute)
    reviewState = 'inactive_chart';

  // No selected chart receives a replay. A grid gets only the row just saved.
  if (diverted?.saved || !immunization || (!direct && !reviewState)) {
    const workflowQueueResult =
      diverted?.saved ??
      (await saveScannerScanToWorkflowQueue(
        scan,
        immunization ? 'multiple' : 'inventory'
      ));
    if (workflowQueueResult.rejection) {
      await sendScannerBarcodeFeedback(
        destination,
        chart,
        scannerRoute,
        workflowQueueResult.rejection,
        scannerResultSound
      );
      return {
        routed: false,
        queued: false,
        queuedToWorkflow: false,
        workflow: workflowMode,
        response: workflowQueueResult.rejection
      };
    }
    const saved = workflowQueueResult.record;
    const queued = !saved?.duplicate_ignored;
    const issue = globalThis.VaxLinkScanData.productUseIssue(saved);
    const reviewProduct =
      issue &&
      (saved?.nvc_product_status === 'ambiguous' ||
        ['conflict', 'ambiguous'].includes(saved?.nvc_lot_status));
    if (
      immunization &&
      queued &&
      (reviewProduct ||
        globalThis.VaxLinkNvcLotReport.showCatalogueMiss(saved) ||
        globalThis.VaxLinkNvcLotReport.showProductSupport(saved))
    ) {
      void sendScannerBarcodeFeedback(destination, chart, scannerRoute, {
        status: reviewProduct ? 'product_review' : 'catalogue_miss',
        recordId: saved.id
      }).catch(() => {});
    }
    if (immunization && queued && !sendToGrid && !diverted && !issue) {
      await notifyScannerTrayDestination(
        saved,
        routeContext,
        scannerRoute
      ).catch(() => {});
    }
    let response;
    let routeFailure;
    if (sendToGrid && queued && saved?.id && !issue) {
      await earlierGridScans;
      const heldBehindEarlier =
        diverted?.grid &&
        (await holdUndispatchedScan(saved.id, diverted.grid, true));
      const active = await getActiveScannerChartRoute(
        destination.id,
        scannerRoute
      );
      if (!heldBehindEarlier && active.success) {
        undispatchedGridScans.delete(scan.captureId);
        response = await sendScanToTab(destination.id, {
          action: 'vaxlinkGridScanCaptured',
          recordId: saved.id,
          contextToken,
          scannerResultSound,
          scannerRoute: {
            ...scannerRoute,
            startBy: Date.now() + SCANNER_CHART_RESPONSE_MS
          }
        }).catch(() => null);
        if (!response) routeFailure = 'no_response';
      } else if (
        !heldBehindEarlier &&
        diverted?.grid &&
        ['route_changed', 'inactive_chart'].includes(active.reason)
      )
        await holdUndispatchedScan(saved.id, diverted.grid);
      if (!active.success) routeFailure = active.reason;
    }
    return {
      routed: response?.status === 'grid_added',
      queued,
      queuedToWorkflow: queued,
      duplicate_ignored: saved?.duplicate_ignored === true,
      workflow: workflowMode,
      ...(saved?.nvc_product_status === 'unidentified' && {
        unidentifiedProduct: true
      }),
      storageKey: workflowQueueResult.storageKey,
      scanKey: saved?.id,
      routeFailure,
      queueSizeAfter: saved?.queueSizeAfter || 0,
      response
    };
  }

  reviewState ??= 'checking_chart';
  const held = {
    ...scan,
    intendedTabId: destination?.id ?? null,
    contextToken,
    reviewState
  };
  const pendingCount = await enqueuePendingScan(held);
  let unidentifiedProduct = false;
  if (reviewState === 'checking_chart') {
    const active = await getActiveScannerChartRoute(
      destination.id,
      scannerRoute
    );
    if (!active.success) {
      await updateScannerDelivery(
        held,
        scannerDeliveryReviewState(active.reason)
      );
    } else {
      const route = {
        ...scannerRoute,
        startBy: Date.now() + SCANNER_CHART_RESPONSE_MS
      };
      const delivery = {
        captureId: held.captureId,
        intendedTabId: destination.id,
        contextToken,
        scannerRoute: route
      };
      const stillHeld = await mutatePendingInbox(async () => {
        const rows = await getHeldScannerScans();
        if (!rows.some((row) => row.captureId === held.captureId)) return false;
        activeScannerDeliveries.set(held.captureId, delivery);
        return true;
      });
      if (
        !stillHeld ||
        activeScannerDeliveries.get(held.captureId) !== delivery
      )
        return { routed: false, queued: false, workflow: workflowMode };
      // Messaging must not occupy the inbox writer while a chart responds.
      try {
        delivery.reply = sendScanToTab(destination.id, {
          action: 'vaxlinkScanCaptured',
          scan,
          contextToken,
          scannerResultSound,
          scannerRoute: route
        }).then(async (response) => {
          if (
            response?.accepted === true &&
            response.pending === true &&
            delivery.documentId &&
            activeScannerDeliveries.get(held.captureId) === delivery
          ) {
            delivery.acknowledged = await updateScannerDelivery(
              delivery,
              'checking_chart',
              response.missingCatalogueVersion,
              response.vaccine
            );
          }
          return response;
        });
        const response = await delivery.reply;
        if (delivery.acknowledged) {
          return {
            routed: true,
            queued: true,
            tabId: destination.id,
            response
          };
        }
        activeScannerDeliveries.delete(held.captureId);
        const noWrite =
          response?.accepted === true &&
          (response.duplicate_ignored === true ||
            ['parse_error', 'missing_lot', 'expired'].includes(
              response.status
            ));
        if (noWrite && (await updateScannerDelivery(delivery, 'verified')))
          return {
            routed: true,
            queued: false,
            tabId: destination.id,
            response
          };
        const reason = ['unknown_agent', 'product_review'].includes(
          response?.status
        )
          ? response.status
          : response?.accepted === false && !response.chartNeedsReview
            ? 'inactive_chart'
            : 'check_chart';
        await updateScannerDelivery(
          held,
          reason,
          response?.missingCatalogueVersion,
          response?.vaccine
        );
        unidentifiedProduct =
          response?.vaccine?.nvc_product_status === 'unidentified';
      } catch (_) {
        activeScannerDeliveries.delete(held.captureId);
        await updateScannerDelivery(held, 'check_chart').catch(() => {});
      }
    }
  }
  return {
    routed: false,
    queued: true,
    queuedToWorkflow: false,
    workflow: workflowMode,
    scanKey: scan.captureId,
    ...(unidentifiedProduct && { unidentifiedProduct }),
    pendingCount
  };
}
