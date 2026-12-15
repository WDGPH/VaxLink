let trayUseContext = null;
let trayUseContextGeneration = 0;
const activeTrayReservations = new Set();

function getScannerDeliveryContext(kind, explicit = false) {
  const current = explicit ? trayUseContext : scannerDeliveryContext;
  if (isScannerDeliveryContextCurrent(current?.token, kind, explicit)) {
    return current.token;
  }
  const context = {
    token: crypto.randomUUID(),
    form: getPanoramaAutofillForm(),
    url: location.href,
    step: getPanoramaMultiStepIndicatorKey({ visibleOnly: true }),
    kind: kind ?? getPanoramaFormContext({ checkReadiness: false }).kind,
    mode: activeWorkflowMode,
    generation: explicit ? trayUseContextGeneration : panoramaContextGeneration
  };
  if (explicit) trayUseContext = context;
  else scannerDeliveryContext = context;
  return context.form ? context.token : null;
}

function matchesScannerDeliveryContext(context, kind) {
  return (
    context?.form?.isConnected &&
    context.form === getPanoramaAutofillForm() &&
    context.url === location.href &&
    context.step === getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) &&
    context.mode === activeWorkflowMode &&
    context.kind ===
      (kind ?? getPanoramaFormContext({ checkReadiness: false }).kind)
  );
}

function isScannerDeliveryContextCurrent(token, kind, explicit = false) {
  const context = explicit ? trayUseContext : scannerDeliveryContext;
  if (!token || context?.token !== token) return false;
  const current =
    context.generation ===
      (explicit ? trayUseContextGeneration : panoramaContextGeneration) &&
    matchesScannerDeliveryContext(context, kind);
  if (!current) {
    if (explicit) trayUseContext = null;
    else scannerDeliveryContext = null;
  }
  return !!current;
}

function canAutomaticallyFillPanoramaSingle(contextToken) {
  const context = getPanoramaFormContext();
  return (
    panoramaSettingsInitialized &&
    activeWorkflowMode === 'immunization' &&
    autofillSettings[SINGLE_SCAN_AUTOFILL_KEY] !== false &&
    ['provider_single', 'non_provider_single'].includes(context.kind) &&
    context.ready &&
    isScannerDeliveryContextCurrent(contextToken, context.kind)
  );
}

function isScannerWorkerSender(sender) {
  return (
    sender.id === chrome.runtime.id &&
    !sender.tab &&
    (!sender.url || sender.url === chrome.runtime.getURL('background.js'))
  );
}

async function readPanoramaScannerRoute(delivery, verified) {
  try {
    const payload = verified
      ? { scannerRoute: delivery.scannerRoute }
      : delivery;
    return await chrome.runtime.sendMessage({
      action: 'checkScannerChart',
      ...payload
    });
  } catch (_) {
    return null;
  }
}

async function checkPanoramaScannerRoute(delivery, verified = false) {
  return (await readPanoramaScannerRoute(delivery, verified))?.success === true;
}

async function ensureSkippedDoseWorkerSupport(scannerRoute, current) {
  const result = await readPanoramaScannerRoute({ scannerRoute });
  if (!current()) return false;
  if (result?.success !== true) {
    showVaxlinkToast({
      _entryWarning:
        'VaxLink could not confirm the active Panorama chart. Check the open chart and the Immunization tray.'
    });
    return false;
  }
  if (result.skippedDoseArchiveVersion !== 1) {
    showVaxlinkToast({
      _entryWarning:
        'VaxLink could not verify support for moving this scan to Recent Scans. Reload VaxLink in chrome://extensions, then refresh this Panorama tab.'
    });
    return false;
  }
  return true;
}

async function reportPanoramaScannerVerification(owner, verified, data) {
  if (
    !owner?.scannerDelivery ||
    owner.scannerVerificationSent ||
    (!verified && owner.detailOutcome === 'verifying')
  )
    return false;
  owner.scannerVerificationSent = true;
  const vaccine =
    verified && data
      ? globalThis.VaxLinkScanData.verifiedVaccineFields(data)
      : undefined;
  try {
    const result = await chrome.runtime.sendMessage({
      action: 'verifyScannerChartFields',
      ...owner.scannerDelivery,
      vaccine,
      verified
    });
    return verified && result?.success === true;
  } catch (_) {
    // The saved inbox row remains for staff to check.
    return false;
  }
}

function setupMessageListener() {
  if (window.__vaxlinkMessageListenerInitialized) {
    return;
  }
  window.__vaxlinkMessageListenerInitialized = true;

  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    const presenceResponse = handleChartTabMessage(
      request,
      sender,
      sendResponse
    );
    if (presenceResponse !== undefined) return presenceResponse;
    if (request.action === 'getLockedScanAnchor') {
      if (!isScannerWorkerSender(sender) || window.top !== window.self)
        return false;
      const ready = getLockedScanChart();
      if (request.atLock) rememberClientAtLock(ready);
      const context = ready || getLockedScanChart({ includeUnready: true });
      sendResponse({
        anchor: context?.anchor,
        pauseAnchor: context && readCurrentPauseAnchor(context),
        kind: context?.kind,
        ready: !!ready,
        focused: isPanoramaChartActive(),
        blurredAt:
          context && lockedScanChartBlur?.chart === context
            ? lockedScanChartBlur.at
            : undefined,
        buildAtLoad: contentBuildAtLoad
      });
      return false;
    }
    if (request.action === 'getPanoramaIntegration') {
      const supported = isHandsFreeSupportedPage();
      const formContext = supported ? getPanoramaFormContext() : null;
      if (request.forTrayAvailability === true) {
        if (
          sender.id !== chrome.runtime.id ||
          sender.url !== chrome.runtime.getURL('popup.html')
        )
          return false;
        // The popup only needs to display Use. It obtains an entry token when staff choose it.
        const trayTakeovers = detailsTrayReservations(formContext?.kind).map(
          ({ recordId }) => recordId
        );
        sendResponse({ trayTakeovers });
        return false;
      }
      const contextToken = supported
        ? getScannerDeliveryContext(
            formContext.kind,
            request.forTrayUse === true
          )
        : null;
      const initialized = {
        listener: window.__vaxlinkMessageListenerInitialized === true,
        settings: panoramaSettingsInitialized
      };
      sendResponse({
        supported,
        focused: isPanoramaChartActive(),
        resumingGrid: resumeRunning && formContext?.kind === 'multiple_grid',
        contextToken,
        formContext,
        ready:
          supported &&
          !!contextToken &&
          initialized.listener &&
          initialized.settings,
        initialized,
        ...(request.forTrayUse === true && {
          trayTakeovers: detailsTrayReservations(formContext?.kind).map(
            ({ recordId }) => recordId
          )
        }),
        buildAtLoad: contentBuildAtLoad
      });
      return true;
    }
    if (
      ['useTrayVaccine', 'vaxlinkGridScanCaptured'].includes(request.action)
    ) {
      const gridScan = request.action === 'vaxlinkGridScanCaptured';
      const authorized = gridScan
        ? isScannerWorkerSender(sender)
        : sender.id === chrome.runtime.id &&
          sender.url === chrome.runtime.getURL('popup.html');
      if (!authorized || window.top !== window.self) return false;
      if (gridScan && !Number.isFinite(request.scannerRoute?.startBy))
        return false;
      useTrayVaccine(
        request.recordId,
        request.contextToken,
        gridScan ? request.scannerRoute : null,
        gridScan && request.scannerResultSound === true
      )
        .then((result) =>
          sendResponse({
            ...result,
            success:
              isAutofillSuccess(result) || result.status === 'grid_added',
            pending: isAutofillPending(result)
          })
        )
        .catch((error) =>
          sendResponse({ success: false, error: error.message })
        );
      return true;
    }
    if (request.action === 'isDoseReservationActive') {
      if (sender.id !== chrome.runtime.id || window.top !== window.self)
        return false;
      sendResponse({ active: activeTrayReservations.has(request.token) });
      return false;
    }
    if (request.action === 'showScannerTrayReceipt') {
      if (
        !isScannerWorkerSender(sender) ||
        window.top !== window.self ||
        !isHandsFreeSupportedPage() ||
        !isPanoramaChartActive() ||
        activeWorkflowMode !== 'immunization'
      )
        return false;
      ensureToastHost();
      const { TRAY_RECEIPT_TITLE, trayReceiptMessage } = VaxLinkWorkflow;
      showScanNotice(
        `<div class="vl-toast info show" role="status" data-vl-notice="tray_receipt">
          <div class="vl-toast-title">${TRAY_RECEIPT_TITLE}</div>
          <div class="vl-toast-detail">${trayReceiptMessage(request.reason)}</div>
          ${toastCloseButton}</div>`,
        'review',
        toastTrayReceiptSlot
      );
      return false;
    }
    if (request.action === 'showScannerWorkflowCommand') {
      if (
        isScannerWorkerSender(sender) &&
        isHandsFreeSupportedPage() &&
        ['immunization', 'inventory'].includes(request.mode)
      )
        showVaxlinkToast({ _commandMode: request.mode });
      return false;
    }
    if (request.action === 'scannerCaptureWarningChanged') {
      if (isScannerWorkerSender(sender)) void refreshScannerCaptureWarning();
      return false;
    }
    if (request.action === 'showScannerBarcodeFeedback') {
      if (
        !isScannerWorkerSender(sender) ||
        !isScannerDeliveryContextCurrent(request.contextToken)
      )
        return false;
      const { status, lot, expiry, recordId, vaccine, barcodeReason } =
        request.feedback || {};
      if (
        ['catalogue_miss', 'product_review'].includes(status) &&
        typeof recordId === 'string'
      ) {
        void getLocalStorage([MULTIPLE_INJECT_QUEUE_KEY])
          .then((stored) => {
            if (
              activeWorkflowMode !== 'immunization' ||
              !isPanoramaChartActive() ||
              !isScannerDeliveryContextCurrent(request.contextToken)
            )
              return;
            const rows = stored[MULTIPLE_INJECT_QUEUE_KEY]?.filter(
              (candidate) => candidate?.id === recordId
            );
            if (rows?.length !== 1) return;
            if (status === 'product_review') {
              const issue = globalThis.VaxLinkScanData.productUseIssue(rows[0]);
              if (issue) warnPanoramaEntryBlocked(issue);
            } else showChartCatalogueNotice(rows[0], recordId);
          })
          .catch(() => {});
      }
      if (status === 'expired')
        blockIneligibleChartUse({
          ...globalThis.VaxLinkScanData.scannerLookupSnapshot(vaccine),
          lot,
          expiry,
          barcode_expiry: vaccine?.barcode_expiry,
          expiry_flag: 'expired',
          _scannerResultSound: request.scannerResultSound === true
        });
      if (status === 'missing_lot' || status === 'parse_error')
        showVaxlinkToast({
          _barcodeFeedback: status,
          _barcodeReason: barcodeReason
        });
      return false;
    }
    if (request.action === 'vaxlinkScanCaptured') {
      if (!isScannerWorkerSender(sender)) return false;
      if (window.top !== window.self) {
        return false;
      }
      if (!isHandsFreeSupportedPage()) {
        sendResponse({ success: false, error: 'Unsupported chart page' });
        return true;
      }
      if (
        !Number.isFinite(request.scannerRoute?.startBy) ||
        typeof request.scan?.captureId !== 'string' ||
        !canAutomaticallyFillPanoramaSingle(request.contextToken)
      ) {
        sendResponse({
          accepted: false,
          success: false,
          error: 'Chart context changed; scan held in VaxLink'
        });
        return true;
      }
      const stage = 'detail';
      const activity = chartActivity?.begin('single', stage);
      Promise.resolve(
        handleHandsFreeScan(
          request.scan?.rawText || '',
          request.scan?.source || 'scanner-channel',
          {
            captureId: request.scan.captureId,
            contextToken: request.contextToken,
            scannerRoute: request.scannerRoute
          },
          activity,
          request.scannerResultSound === true,
          request.scan?.capturedAt
        )
      )
        .then((result) => {
          const accepted = result?.accepted !== false;
          const activityRecording = chartActivity?.isCurrent(activity) === true;
          if (accepted && activityRecording) {
            const outcome = globalThis.VaxLinkBarcodeDebug.scanOutcome(result);
            chartActivity.record(activity, 'scan', {
              decision: 'accepted',
              ...(outcome && { outcome })
            });
          }
          sendResponse({
            accepted,
            activityRecording: accepted && activityRecording,
            activityStage: stage,
            success: !!result?.success,
            pending: !!result?.pending,
            status: result?.status || (result?.success ? 'success' : 'failed'),
            ...(result?.barcodeReason && {
              barcodeReason: result.barcodeReason
            }),
            missingCatalogueVersion: result?.missingCatalogueVersion,
            vaccine: result?.vaccine,
            error: result?.error || '',
            chartNeedsReview: result?.chartNeedsReview === true,
            duplicate_ignored: !!result?.duplicate_ignored
          });
        })
        .catch((error) =>
          sendResponse({
            success: false,
            error: error?.message || 'Scan handling failed'
          })
        );
      return true;
    }
    sendResponse({ success: false, error: 'Unknown action' });
    return true;
  });
}
