const {
  SCANNER_DAEMON_ENABLED_KEY,
  SCANNER_STATUS_SNAPSHOT_KEY,
  SCANNER_DAEMON_OFFSCREEN_PATH,
  SCANNER_DAEMON_TARGET,
  SCANNER_DAEMON_BACKGROUND_TARGET,
  SCANNER_DAEMON_ACTIONS,
  SCANNER_STATUS_STATES,
  LIVE_SSI_PROFILE_ID,
  LONG_RANGE_PROFILE_ID,
  isScannerFeedbackResult,
  normalizeScannerPortInfo,
  createScannerStatusSnapshot,
  normalizeScannerStatusSnapshot,
  buildDefaultScannerStatus
} = globalThis.VaxLinkScannerDaemon;
let scannerDaemonCreatePromise = null;

async function hasScannerDaemonDocument() {
  const offscreenUrl = chrome.runtime.getURL(SCANNER_DAEMON_OFFSCREEN_PATH);
  if (typeof chrome.runtime.getContexts === 'function') {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: ['OFFSCREEN_DOCUMENT'],
      documentUrls: [offscreenUrl]
    });
    return contexts.length > 0;
  }

  if (
    typeof clients === 'undefined' ||
    typeof clients.matchAll !== 'function'
  ) {
    return false;
  }
  const matchedClients = await clients.matchAll();
  return matchedClients.some((client) => client.url === offscreenUrl);
}

async function ensureScannerDaemon() {
  if (
    !chrome.offscreen ||
    typeof chrome.offscreen.createDocument !== 'function'
  ) {
    throw new Error(
      'The Offscreen API is not available in this browser context.'
    );
  }

  if (await hasScannerDaemonDocument()) {
    return { created: false };
  }

  if (!scannerDaemonCreatePromise) {
    scannerDaemonCreatePromise = chrome.offscreen
      .createDocument({
        url: SCANNER_DAEMON_OFFSCREEN_PATH,
        reasons: ['WORKERS'],
        justification:
          'Keep a previously granted scanner connection active without a visible tab.'
      })
      .finally(() => {
        scannerDaemonCreatePromise = null;
      });
  }

  await scannerDaemonCreatePromise;
  return { created: true };
}

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

async function sendScannerDaemonMessage(message) {
  await ensureScannerDaemon();
  return sendRuntimeMessage({ ...message, target: SCANNER_DAEMON_TARGET });
}

function handleScannerHostMessage(request, sender, sendResponse) {
  if (request.action === SCANNER_DAEMON_ACTIONS.ENSURE) {
    ensureScannerDaemon()
      .then(() => getScannerBootstrapState())
      .then((bootstrap) =>
        sendResponse({ success: true, status: bootstrap.status })
      )
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Scanner daemon ensure failed'
        })
      );
    return true;
  }
}
