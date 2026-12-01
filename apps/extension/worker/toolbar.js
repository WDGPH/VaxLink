const ACTION_ICON_SIZES = [16, 32, 48, 128];
const ACTION_ICON_PATH = 'assets/vaxlink-icon.svg';

let iconInitPromise = null;

const SCANNER_CAPTURE_ERROR_KEY = 'vaxlink_scanner_capture_error_v1';

const BADGE_COLOR = '#0891b2';

let queueBadgeCount = 0;
let queueBadgeRead = 0;
let scannerCaptureWarning = false;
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
  captureWarningGeneration++;
  scannerCaptureWarning = true;
  renderQueueBadge();
  captureWarningWrites = captureWarningWrites
    .catch(() => undefined)
    .then(() => setStorage({ [SCANNER_CAPTURE_ERROR_KEY]: true }));
  return captureWarningWrites;
}

function acknowledgeCaptureWarning() {
  const generation = ++captureWarningGeneration;
  const result = captureWarningWrites
    .catch(() => undefined)
    .then(async () => {
      await setStorage({ [SCANNER_CAPTURE_ERROR_KEY]: false });
      if (generation !== captureWarningGeneration) return;
      scannerCaptureWarning = false;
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
        scannerCaptureWarning = stored?.[SCANNER_CAPTURE_ERROR_KEY] === true;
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
  if (request.action === 'acknowledgeScannerCaptureError') {
    if (!isPopupMessageSender(sender)) {
      sendResponse({ success: false });
      return false;
    }
    acknowledgeCaptureWarning()
      .then(() =>
        sendResponse({ success: true, captureError: scannerCaptureWarning })
      )
      .catch(() => sendResponse({ success: false }));
    return true;
  }
}
