// Chrome keeps the message channel open when the listener returns true.
function sendAsyncReply(sendResponse, result, fallbackError) {
  void result.then(sendResponse, (error) =>
    sendResponse({
      success: false,
      error: fallbackError ? error?.message || fallbackError : error?.message
    })
  );
  return true;
}

function handleCarrySupportMessage(request, sender, sendResponse) {
  if (request?.action === 'openCarrySupport') {
    if (!isChartMessageSender(sender) || Object.keys(request).length !== 1) {
      sendResponse({ success: false });
      return false;
    }
    // Keep the chart visible so a later detail can still use its saved dose.
    chrome.tabs
      .create({
        url: chrome.runtime.getURL('popup.html#carry-support'),
        active: false
      })
      .then(
        () => sendResponse({ success: true }),
        () => sendResponse({ success: false })
      );
    return true;
  }
}

function handleHudMonographMessage(request, sender, sendResponse) {
  if (request.action !== 'openHudMonograph') return;
  if (
    !isChartMessageSender(sender) ||
    Object.keys(request).length !== 2 ||
    typeof request.id !== 'string' ||
    !request.id.trim() ||
    request.id.length > 120
  ) {
    sendResponse({ success: false });
    return false;
  }
  return sendAsyncReply(
    sendResponse,
    (async () => {
      const stored = await getStorage([MULTIPLE_INJECT_QUEUE_KEY]);
      const rows = stored[MULTIPLE_INJECT_QUEUE_KEY];
      const row =
        Array.isArray(rows) && rows.find((row) => row?.id === request.id);
      const product = globalThis.VaxLinkMonographProduct.monographProduct(row);
      if (!product) return { success: false };
      const url = new URL(chrome.runtime.getURL('monograph.html'));
      url.searchParams.set('din', product.din);
      for (const code of product.codes) url.searchParams.append('code', code);
      // Switching tabs would interrupt foreground scanner entry.
      await chrome.tabs.create({ url: url.href, active: false });
      return { success: true };
    })(),
    'Could not open the product monograph.'
  );
}

function handleBackgroundMessage(request, sender, sendResponse) {
  if (
    request?.action === 'waitForVaxLinkStorage' &&
    sender.id === chrome.runtime.id
  ) {
    return sendAsyncReply(
      sendResponse,
      Promise.all([storageUpgrade, upgradeScannerGrantCleanup]).then(() => ({
        success: true
      })),
      'Could not open VaxLink storage'
    );
  }
  const earlyResponse =
    handleRecentActivityMessage(request, sender, sendResponse) ??
    handleCarrySupportMessage(request, sender, sendResponse) ??
    handleScannerPairingMessage(request, sender, sendResponse);
  if (earlyResponse !== undefined) return earlyResponse;
  if (request?.target === SCANNER_DAEMON_TARGET) {
    return false;
  }
  if (
    request?.action === SCANNER_DAEMON_ACTIONS.STATUS_CHANGED ||
    request?.action === 'scannerDaemon.scanEcho'
  ) {
    return false;
  }

  if (typeof request?.action === 'string') {
    for (const handle of backgroundMessageHandlers) {
      const response = handle(request, sender, sendResponse);
      if (response !== undefined) return response;
    }
  }
  sendResponse({
    success: false,
    error: `Unknown background action: ${request?.action || 'missing'}`
  });
  return false;
}

// A handler returns undefined for other actions and a boolean for the
// Chrome message channel. False also covers a synchronous rejection.
const backgroundMessageHandlers = [
  handleClearActivityMessage,
  handlePanoramaTabMessage,
  handleScannerStatusMessage,
  handleWorkstationHealthMessage,
  handleScannerHostMessage,
  handleScannerConnectionMessage,
  handleCatalogueMessage,
  handleAnalyticsMessage,
  handleHudMonographMessage,
  handleTrayMessage,
  handleChartDeliveryMessage,
  handleScannerResumeMessage,
  handleScannerCaptureMessage,
  handleToolbarMessage,
  handleHeldScannerMessage
];
