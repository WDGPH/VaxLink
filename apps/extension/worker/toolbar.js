const ACTION_ICON_SIZES = [16, 32, 48, 128];
const ACTION_ICON_PATH = 'assets/vaxlink-icon.svg';
const SCANNER_CAPTURE_ERROR_KEY = 'vaxlink_scanner_capture_error_v1';

let iconInitPromise = null;

const BADGE_COLOR = '#0891b2';

let queueBadgeCount = 0;
let queueBadgeRead = 0;
let scannerCaptureWarning = null;
let captureWarningGeneration = 0;
let captureWarningWrites = Promise.resolve();

function ensureActionIcon() {
  if (iconInitPromise) {
    return iconInitPromise;
  }

  iconInitPromise = (async () => {
    try {
      const iconUrl = chrome.runtime.getURL(ACTION_ICON_PATH);
      const response = await fetch(iconUrl, { cache: 'force-cache' });
      if (!response.ok) {
        throw new Error(`Icon fetch failed: HTTP ${response.status}`);
      }

      const svgText = await response.text();
      const svgBlob = new Blob([svgText], { type: 'image/svg+xml' });
      const bitmap = await createImageBitmap(svgBlob);
      const imageData = {};

      for (const size of ACTION_ICON_SIZES) {
        const canvas = new OffscreenCanvas(size, size);
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          throw new Error('OffscreenCanvas 2D context unavailable');
        }
        ctx.clearRect(0, 0, size, size);
        ctx.drawImage(bitmap, 0, 0, size, size);
        imageData[size] = ctx.getImageData(0, 0, size, size);
      }

      chrome.action.setIcon({ imageData });
    } catch (error) {
      console.warn('Failed to set custom action icon from SVG:', error);
    }
  })();

  return iconInitPromise;
}

function renderQueueBadge() {
  chrome.action.setBadgeText({
    text: scannerCaptureWarning
      ? '!'
      : queueBadgeCount > 0
        ? String(queueBadgeCount)
        : ''
  });
  chrome.action.setBadgeBackgroundColor({
    color: scannerCaptureWarning ? '#b91c1c' : BADGE_COLOR
  });
}

function updateQueueBadge(rows) {
  queueBadgeCount = Array.isArray(rows) ? rows.length : 0;
  renderQueueBadge();
}

function recordCaptureWarning() {
  const warningId = newWorkerId();
  captureWarningGeneration++;
  scannerCaptureWarning = warningId;
  renderQueueBadge();
  // The same storage failure that lost the scan could prevent saving the notice.
  void getFocusedScannerTab()
    .then((tab) => {
      if (!tab) return;
      chrome.tabs.sendMessage(
        tab.id,
        { action: 'scannerCaptureWarningChanged' },
        { frameId: 0 },
        () => {
          void chrome.runtime.lastError;
        }
      );
    })
    .catch(() => {});
  captureWarningWrites = captureWarningWrites
    .catch(() => undefined)
    .then(() => setStorage({ [SCANNER_CAPTURE_ERROR_KEY]: warningId }));
  return captureWarningWrites;
}

function captureWarningId(value) {
  if (value === true) return 'legacy';
  return typeof value === 'string' && value.length <= 64 && value
    ? value
    : null;
}

async function readCaptureWarning() {
  if (captureWarningGeneration || scannerCaptureWarning)
    return scannerCaptureWarning;
  const stored = await getStorage([SCANNER_CAPTURE_ERROR_KEY]);
  return captureWarningGeneration
    ? scannerCaptureWarning
    : captureWarningId(stored[SCANNER_CAPTURE_ERROR_KEY]);
}

function acknowledgeCaptureWarning(expectedId) {
  const generation = captureWarningGeneration;
  const result = captureWarningWrites
    .catch(() => undefined)
    .then(async () => {
      if (expectedId && expectedId !== (await readCaptureWarning())) return;
      if (generation !== captureWarningGeneration) return;
      await setStorage({ [SCANNER_CAPTURE_ERROR_KEY]: false });
      if (generation !== captureWarningGeneration) return;
      captureWarningGeneration++;
      scannerCaptureWarning = null;
      renderQueueBadge();
    });
  captureWarningWrites = result;
  return result;
}

function initQueueBadge() {
  const read = ++queueBadgeRead;
  const upgrade = storageUpgrade;
  const generation = captureWarningGeneration;
  void getStorage([MULTIPLE_INJECT_QUEUE_KEY, SCANNER_CAPTURE_ERROR_KEY])
    .then((stored) => {
      if (upgrade !== storageUpgrade) return;
      if (generation === captureWarningGeneration)
        scannerCaptureWarning = captureWarningId(
          stored?.[SCANNER_CAPTURE_ERROR_KEY]
        );
      if (read === queueBadgeRead)
        updateQueueBadge(stored?.[MULTIPLE_INJECT_QUEUE_KEY]);
      else renderQueueBadge();
    })
    .catch((error) =>
      console.warn('Could not initialize the tray badge:', error)
    );
}

function watchQueueBadge() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (MULTIPLE_INJECT_QUEUE_KEY in changes) {
      queueBadgeRead++;
      const rows = changes[MULTIPLE_INJECT_QUEUE_KEY].newValue;
      updateQueueBadge(rows);
      if (rows === undefined) return;
      void recordWorkerActivity(
        'tray_storage',
        globalThis.VaxLinkRecentActivity.trayBalance(
          Array.isArray(rows) ? rows : []
        )
      );
    }
  });
}

function handleToolbarMessage(request, sender, sendResponse) {
  if (request.action === 'recordScannerCaptureWarning') {
    if (
      sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL(SCANNER_DAEMON_OFFSCREEN_PATH) ||
      Object.keys(request).length !== 1
    ) {
      sendResponse({ success: false });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      recordCaptureWarning().then(() => ({ success: true }))
    );
  }
  const acknowledge = request.action === 'acknowledgeScannerCaptureError';
  if (acknowledge || request.action === 'getScannerCaptureWarning') {
    if (
      !isChartMessageSender(sender) ||
      (acknowledge
        ? !captureWarningId(request.warningId) ||
          typeof request.warningId !== 'string' ||
          Object.keys(request).length !== 2
        : Object.keys(request).length !== 1)
    ) {
      sendResponse({ success: false });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      (async () => {
        if (acknowledge) {
          const tab = await getFocusedScannerTab();
          if (tab?.id !== sender.tab.id) return { success: false };
          await acknowledgeCaptureWarning(request.warningId);
        }
        const warningId = await readCaptureWarning();
        return { success: true, warningId, captureError: !!warningId };
      })()
    );
  }
}
