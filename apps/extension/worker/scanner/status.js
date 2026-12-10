let scannerStatusWriteQueue = Promise.resolve();
let scannerStatusUpdatesPaused = false;
let scannerDaemonStatusCache = createScannerStatusSnapshot();

const SCANNER_PROFILE_STORAGE_KEY = 'vaxlink_serial_scanner_profile_v1';
const SCANNER_PORT_INFO_STORAGE_KEY = 'vaxlink_serial_scanner_port_info_v1';
const SCANNER_SSI_CHECK_PORT_KEY = 'vaxlink_serial_scanner_ssi_check_port_v1';

async function getScannerBootstrapState() {
  const stored = await getStorage([
    SCANNER_DAEMON_ENABLED_KEY,
    SCANNER_PROFILE_STORAGE_KEY,
    SCANNER_PORT_INFO_STORAGE_KEY,
    SCANNER_SSI_CHECK_PORT_KEY,
    SCANNER_STATUS_SNAPSHOT_KEY
  ]);
  const enabled = stored[SCANNER_DAEMON_ENABLED_KEY] === true;
  const profileId = String(stored[SCANNER_PROFILE_STORAGE_KEY] || '').trim();
  const portInfo = normalizeScannerPortInfo(
    stored[SCANNER_PORT_INFO_STORAGE_KEY]
  );
  const status = stored[SCANNER_STATUS_SNAPSHOT_KEY]
    ? normalizeScannerStatusSnapshot(stored[SCANNER_STATUS_SNAPSHOT_KEY])
    : buildDefaultScannerStatus({ enabled, profileId, portInfo });
  const ssiCheckPort = normalizeScannerPortInfo(
    stored[SCANNER_SSI_CHECK_PORT_KEY]
  );
  return { enabled, profileId, portInfo, ssiCheckPort, status };
}

function persistScannerStatusSnapshot(snapshot) {
  const normalized = normalizeScannerStatusSnapshot(snapshot);
  const interruptedSession =
    normalized.state !== SCANNER_STATUS_STATES.CONNECTED
      ? withScannerLockSession((session) =>
          isLockedScannerSession(session) ? session.id : null
        ).catch(() => null)
      : null;

  const result = scannerStatusWriteQueue
    .catch(() => undefined)
    .then(async () => {
      const stored = await getStorage([
        SCANNER_STATUS_SNAPSHOT_KEY,
        SCANNER_DAEMON_ENABLED_KEY,
        SCANNER_PORT_INFO_STORAGE_KEY
      ]);
      const previous = normalizeScannerStatusSnapshot(
        stored[SCANNER_STATUS_SNAPSHOT_KEY]
      );
      if (
        previous.state === SCANNER_STATUS_STATES.CONNECTED &&
        !previous.testing &&
        interruptedSession
      ) {
        const interruptedId = await interruptedSession;
        if (interruptedId)
          await interruptScannerLock(interruptedId).catch(() => {});
      }
      normalized.lastKnownCaptureAt =
        [
          previous.lastKnownCaptureAt,
          previous.lastCaptureAt,
          normalized.lastKnownCaptureAt,
          normalized.lastCaptureAt
        ]
          .sort()
          .at(-1) || '';
      scannerDaemonStatusCache = normalized;
      const values = {
        [SCANNER_STATUS_SNAPSHOT_KEY]: normalized
      };
      if (normalized.selectionRequired && !normalized.testing)
        values[SCANNER_DAEMON_ENABLED_KEY] = false;
      // An old install can have a profile without a saved port identity.
      if (
        normalized.state === SCANNER_STATUS_STATES.CONNECTED &&
        !normalized.testing &&
        normalized.portInfo &&
        stored[SCANNER_DAEMON_ENABLED_KEY] === true &&
        !stored[SCANNER_PORT_INFO_STORAGE_KEY]
      ) {
        values[SCANNER_PORT_INFO_STORAGE_KEY] = normalized.portInfo;
      }
      await setStorage(values);
      return normalized;
    });
  scannerStatusWriteQueue = result;
  return result;
}

async function broadcastScannerStatus(snapshot, configurationCleared = false) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage(
      {
        action: SCANNER_DAEMON_ACTIONS.STATUS_CHANGED,
        status: snapshot,
        ...(configurationCleared && { configurationCleared })
      },
      () => {
        void chrome.runtime.lastError;
        resolve();
      }
    );
  });
}

async function readScannerStatus() {
  const cachedCaptureAt =
    scannerDaemonStatusCache.lastKnownCaptureAt ||
    scannerDaemonStatusCache.lastCaptureAt;
  const bootstrap = await getScannerBootstrapState();
  let status = {
    ...bootstrap.status,
    profileId: bootstrap.profileId || bootstrap.status.profileId,
    portInfo: bootstrap.portInfo || bootstrap.status.portInfo
  };
  status.lastKnownCaptureAt =
    [cachedCaptureAt, status.lastKnownCaptureAt, status.lastCaptureAt]
      .sort()
      .at(-1) || '';
  let source = 'cached';
  let captureSource = 'cached';
  const captureError = !!(await readCaptureWarning());
  if (!scannerStatusUpdatesPaused && (await hasScannerDaemonDocument())) {
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 1000);
      sendRuntimeMessage({
        target: SCANNER_DAEMON_TARGET,
        action: SCANNER_DAEMON_ACTIONS.GET_STATUS
      }).then(
        (response) => {
          clearTimeout(timer);
          resolve(response);
        },
        () => {
          clearTimeout(timer);
          resolve(null);
        }
      );
    });
    if (reply?.success && reply.status) {
      const liveStatus = normalizeScannerStatusSnapshot(reply.status);
      liveStatus.lastKnownCaptureAt =
        [
          status.lastKnownCaptureAt,
          liveStatus.lastKnownCaptureAt,
          liveStatus.lastCaptureAt
        ]
          .sort()
          .at(-1) || '';
      liveStatus.profileId ||= bootstrap.profileId;
      liveStatus.portInfo ||= bootstrap.portInfo;
      if (liveStatus.lastCaptureAt) captureSource = 'live';
      status = liveStatus;
      source = 'live';
    }
  }
  return { status, source, captureSource, captureError };
}

function handleScannerStatusMessage(request, sender, sendResponse) {
  if (
    request?.target === SCANNER_DAEMON_BACKGROUND_TARGET &&
    request.action === SCANNER_DAEMON_ACTIONS.STATUS_UPDATE
  ) {
    if (scannerStatusUpdatesPaused) {
      sendResponse({ success: true });
      return false;
    }
    const result = persistScannerStatusSnapshot(request.status || null).then(
      async (status) => {
        await broadcastScannerStatus(status);
        return { success: true, status };
      }
    );
    return sendAsyncReply(sendResponse, result, 'Scanner status update failed');
  }

  if (request.action === SCANNER_DAEMON_ACTIONS.GET_STATUS) {
    const result = readScannerStatus().then((details) => ({
      success: true,
      ...details
    }));
    return sendAsyncReply(
      sendResponse,
      result,
      'Could not load scanner status'
    );
  }
}
