let scannerWorkflowReceipts = Promise.resolve();
let longRangeScanWrites = Promise.resolve();
let liveScannerFeedbackWrites = Promise.resolve();
let scannerFeedbackGeneration = 0;
const scannerCaptureOperations = new Set();
let scannerCapturePause;
let scannerActivityReset;

function withScannerActivityPaused(clear, fullReset = false) {
  // Finish scans already received; later ones wait and keep their receipt order.
  const reset = Promise.allSettled([
    scannerCapturePause,
    ...scannerCaptureOperations
  ])
    .then(clear)
    .finally(() => {
      if (scannerCapturePause === reset) scannerCapturePause = undefined;
      if (scannerActivityReset === reset) scannerActivityReset = undefined;
    });
  scannerCapturePause = reset;
  if (fullReset) scannerActivityReset = reset;
  return reset;
}

async function clearScannerActivity() {
  scannerFeedbackGeneration++;
  liveScannerFeedbackWrites = Promise.resolve();
  await invalidateScannerChartRoute({ freshEpoch: true });
  await clearScannerLockActivity();
  await acknowledgeCaptureWarning();
  return forgetSavedScanners();
}

function getScannerWorkflowCommand(rawText) {
  const text = String(rawText || '')
    .trim()
    .toUpperCase();
  if (!text.startsWith('VAXLINK:')) return undefined;
  const command = text.slice('VAXLINK:'.length).trim();
  if (command === 'INVENTORY') return 'inventory';
  if (['IMMUNIZATION', 'SINGLE', 'MULTIPLE'].includes(command))
    return 'immunization';
  return null;
}

function inScannerWorkflowOrder(action) {
  // Commands and the settings snapshots that follow them stay in frame order.
  // Catalogue, queue and chart work runs outside this lane.
  const receipt = scannerWorkflowReceipts.then(action);
  scannerWorkflowReceipts = receipt.catch(() => {});
  return receipt;
}

function showScannerWorkflowCommand(destination, snapshot, mode) {
  void destination
    .then((tab) => {
      if (!tab || snapshot !== scannerChartRoute) return;
      chrome.tabs.sendMessage(
        tab.id,
        { action: 'showScannerWorkflowCommand', mode },
        { frameId: 0 },
        () => void chrome.runtime.lastError
      );
    })
    .catch(() => {});
}

function readScannerWorkflowAtCapture() {
  return inScannerWorkflowOrder(() =>
    getStorage([WORKFLOW_MODE_KEY]).then(normalizeWorkflowMode)
  );
}

async function routePhysicalScannerCapture(
  rawScan,
  observeRouting,
  afterReset,
  feedbackToken
) {
  const scan = {
    ...normalizeScanEvent(rawScan),
    captureId: newWorkerId()
  };
  const command = getScannerWorkflowCommand(scan.rawText);
  if (command !== undefined) {
    if (command) {
      const snapshot = afterReset ? null : observeScannerChartRoute();
      const destination = afterReset ? null : getFocusedScannerTab();
      await inScannerWorkflowOrder(() =>
        setStorage({ [WORKFLOW_MODE_KEY]: command })
      );
      if (afterReset) await afterReset;
      void logAnalyticsEvent('workflow_mode_set', {
        workflow: command,
        source: 'scanner_command'
      }).catch(() => {});
      if (destination)
        showScannerWorkflowCommand(destination, snapshot, command);
    }
    return { commandHandled: true, workflow: command || undefined };
  }

  const workflowAtCapture = readScannerWorkflowAtCapture();
  if (afterReset) {
    const [, workflow] = await Promise.all([afterReset, workflowAtCapture]);
    if (workflow === 'inventory')
      return saveScannerScanForReview(scan, workflow, null, true);
    // A chart may have changed while the reset waited for earlier writes.
    const pendingCount = await enqueuePendingScan({
      ...scan,
      pending_workflow: workflow,
      reviewState: 'inactive_chart'
    });
    return { routed: false, queued: true, workflow, pendingCount };
  }

  if (scan.device?.profileId !== LONG_RANGE_PROFILE_ID) {
    sendLiveScannerFeedback(scan, feedbackToken, workflowAtCapture);
    return routeScanToActiveSupportedTab(
      scan,
      observeRouting,
      workflowAtCapture
    );
  }

  const receipt = Promise.all([
    workflowAtCapture,
    observeScannerLockAtCapture()
  ]);
  // Start both snapshots at receipt, even while an earlier frame is saving.
  const write = longRangeScanWrites.then(async () => {
    const [workflow, { lockSession }] = await receipt;
    try {
      return await saveScannerScanForReview(scan, workflow, lockSession, true);
    } catch (error) {
      if (lockSession)
        await interruptScannerLock(lockSession.id).catch(() => {});
      if (lockSession)
        recordWorkerActivity('locked_capture', { result: 'save_failed' });
      throw error;
    }
  });
  void receipt.catch(() => {});
  longRangeScanWrites = write.catch(() => {});
  return write;
}

async function assessLiveScannerCapture(rawText, workflow) {
  const parser = globalThis.VaxLinkGS1Parser;
  const { isExpiredVaccine, parseDateToLocal } = globalThis.VaxLinkExpiryDate;
  try {
    if (parser.isRetailBarcode(rawText)) return 'attention';
    const parsed = parser.parseGS1Barcode(rawText);
    if (parsed.packagingComponent && !parsed.lot?.trim()) return 'attention';
    parsed.barcode_expiry = parsed.expiry || '';
    if (isExpiredVaccine(parsed)) return 'expired';
    const productOnly =
      workflow === 'inventory' && parser.isProductOnlyBarcode(rawText, parsed);
    if (!String(parsed.lot || '').trim() && !productOnly) return 'attention';

    const info = await lookupVaccineInfo(parsed.lot, {
      gtin: parsed.gtin,
      waitForDownload: false
    });
    globalThis.VaxLinkScanData.applyScannerLookup(parsed, info);
    if (isExpiredVaccine(parsed)) return 'expired';
    if (parsed.nvc_lot_expiry && !parseDateToLocal(parsed.nvc_lot_expiry))
      return 'attention';
    return parsed.nvc_product_status === 'resolved' &&
      (productOnly || !globalThis.VaxLinkScanData.productUseIssue(parsed))
      ? 'works'
      : 'attention';
  } catch {
    return 'attention';
  }
}

function sendLiveScannerFeedback(scan, feedbackToken, workflowAtCapture) {
  if (
    scan?.device?.profileId !== LIVE_SSI_PROFILE_ID ||
    typeof feedbackToken !== 'string' ||
    !feedbackToken
  ) {
    return;
  }
  const generation = scannerFeedbackGeneration;
  const assessment = workflowAtCapture.then(
    (workflow) => assessLiveScannerCapture(scan.rawText, workflow),
    () => 'attention'
  );
  // A fast expiry check must not sound before an earlier catalogue lookup.
  // The port owner discards old tokens while chart and tray work continues.
  liveScannerFeedbackWrites = liveScannerFeedbackWrites
    .then(async () => {
      const result = await assessment;
      if (generation !== scannerFeedbackGeneration) return;
      void sendRuntimeMessage({
        target: SCANNER_DAEMON_TARGET,
        action: SCANNER_DAEMON_ACTIONS.FEEDBACK,
        feedbackToken,
        result
      }).catch(() => undefined);
    })
    .catch(() => undefined);
}

function handleScannerCaptureMessage(request, sender, sendResponse) {
  if (request.action === 'scannerScanCaptured') {
    if (
      sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL(SCANNER_DAEMON_OFFSCREEN_PATH)
    ) {
      sendResponse({
        success: false,
        error: 'Capture requires the scanner host.'
      });
      return false;
    }
    const afterReset = scannerCapturePause?.catch(() => {});
    const started = performance.now();
    const openTrace = () => recentActivity.open().catch(() => null);
    const traceTicket = afterReset ? afterReset.then(openTrace) : openTrace();
    let routing;
    const settled = routePhysicalScannerCapture(
      request.scan || null,
      (observed) => (routing = observed),
      afterReset,
      request.feedbackToken
    )
      .then(({ scanKey, routeFailure, ...result }) => {
        sendResponse({ success: true, ...result });
        if (
          result.commandHandled ||
          result.response?.activityRecording === true
        )
          return;
        const ms = Math.round(performance.now() - started);
        // Capture acknowledgement depends on the saved scan, not Debug.
        return traceTicket
          .then((ticket) => {
            if (!ticket?.token) return;
            const status = result.response?.status;
            const accepted =
              result.queuedToWorkflow ||
              (!result.locked &&
                (result.routed ||
                  result.duplicate_ignored ||
                  (!result.pendingCount &&
                    ['expired', 'missing_lot', 'parse_error'].includes(
                      status
                    ))));
            const stage =
              status === 'grid_added'
                ? 'grid'
                : result.response?.activityStage === 'detail'
                  ? 'detail'
                  : 'none';
            const outcome = globalThis.VaxLinkBarcodeDebug.scanOutcome(
              result.duplicate_ignored
                ? { duplicate_ignored: true }
                : result.response,
              result.queuedToWorkflow
            );
            const operation = {
              operation: 1,
              ms,
              mode:
                result.workflow === 'inventory'
                  ? 'inventory'
                  : result.queuedToWorkflow ||
                      request.scan?.device?.profileId ===
                        LONG_RANGE_PROFILE_ID ||
                      stage === 'grid' ||
                      routing?.form === 'multiple_grid'
                    ? 'multiple'
                    : 'single',
              stage
            };
            const rows = [
              {
                ...operation,
                event: 'scan',
                ...(globalThis.VaxLinkRecentActivity.validScanKey(scanKey) && {
                  scanKey
                }),
                ...(routeFailure && { routeFailure }),
                ...(routing ? { routing } : {}),
                decision: accepted ? 'accepted' : 'held',
                ...(outcome && { outcome })
              }
            ];
            if (status === 'expired')
              rows.push({ ...operation, event: 'stop', reason: 'expired' });
            return recentActivity.append(ticket.token, ticket.source, rows);
          })
          .catch(() => {});
      })
      .catch((error) => {
        const warning = recordCaptureWarning().catch(() => undefined);
        sendResponse({
          success: false,
          error: error?.message || 'Scan routing failed'
        });
        return warning;
      });
    scannerCaptureOperations.add(settled);
    const finished = () => scannerCaptureOperations.delete(settled);
    void settled.then(finished, finished);
    return true;
  }
}
