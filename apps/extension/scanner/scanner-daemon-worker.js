import {
  LIVE_SSI_PROFILE_ID,
  SCANNER_STATUS_STATES,
  SCANNER_WORKER_MESSAGES,
  classifyScannerConnectionFailure,
  createScannerStatusSnapshot,
  getScannerReconnectDelayMs,
  isScannerFeedbackResult,
  normalizeScannerPortInfo,
  normalizeScannerStatusSnapshot,
  portInfoMatches,
  selectGrantedPort
} from './scanner-daemon-shared.js';
import {
  ZEBRA_USB_VENDOR_ID,
  getSerialScannerProfile,
  portMatchesProfile
} from './serial-profiles.js';
import {
  getGrantedSerialScannerPorts,
  openSerialScanner
} from './serial-provider.js';

let desiredProfileId = '';
let preferredPortInfo = null;
let ssiCheckPort = null;
let desiredConnected = false;
let activeConnection = null;
let activePort = null;
let reconnectTimer = null;
let openingPromise = null;
let openingController = null;
let closingPromise = null;
let stopping = false;
let recoverAttemptCount = 0;
let currentStatus = createScannerStatusSnapshot();
const feedbackCaptures = new Map();
const FEEDBACK_MAX_AGE_MS = 3000;
const MAX_FEEDBACK_CAPTURES = 32;

function postToHost(message) {
  self.postMessage(message);
}

function updateStatus(overrides = {}) {
  currentStatus = normalizeScannerStatusSnapshot({
    ...currentStatus,
    ...overrides
  });
  postToHost({ type: SCANNER_WORKER_MESSAGES.STATUS, status: currentStatus });
}

function clearReconnectTimer() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
}

function closeActiveConnection() {
  feedbackCaptures.clear();
  closingPromise ??= (async () => {
    if (activeConnection) {
      await activeConnection.close();
    } else if (activePort?.readable || activePort?.writable) {
      await activePort.close();
    }
    activeConnection = null;
    activePort = null;
  })().finally(() => {
    closingPromise = null;
  });
  return closingPromise;
}

async function handlePortFailure(error) {
  try {
    await closeActiveConnection();
    handleConnectionFailure(error);
  } catch {
    // Keep the port so Disconnect can retry. A new reader cannot start yet.
    desiredConnected = false;
    updateStatus({
      state: SCANNER_STATUS_STATES.UNAVAILABLE,
      lastError: 'Could not confirm that the scanner stopped.'
    });
  }
}

function scheduleReconnect() {
  if (!desiredConnected) return;
  clearReconnectTimer();
  const delayMs = getScannerReconnectDelayMs(recoverAttemptCount);
  recoverAttemptCount += 1;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    void connectGrantedPort();
  }, delayMs);
}

function handleConnectionFailure(
  error,
  fallbackState = SCANNER_STATUS_STATES.ERROR
) {
  if (!desiredConnected) {
    return;
  }

  const classification = classifyScannerConnectionFailure(error, fallbackState);
  const disconnectedAt = new Date().toISOString();
  const portInfo = normalizeScannerPortInfo(
    activePort && typeof activePort.getInfo === 'function'
      ? activePort.getInfo()
      : preferredPortInfo
  );

  activeConnection = null;
  activePort = null;

  updateStatus({
    state: classification.state,
    portInfo,
    lastDisconnectedAt: disconnectedAt,
    lastError: classification.message,
    recoverAttemptCount
  });

  if (
    classification.recoverable ||
    classification.state === SCANNER_STATUS_STATES.WAITING_FOR_DEVICE ||
    classification.state === SCANNER_STATUS_STATES.BUSY
  ) {
    scheduleReconnect();
  }
}

function connectGrantedPort() {
  if (!desiredConnected || closingPromise) return;
  if (activeConnection && activePort) {
    updateStatus({
      state: SCANNER_STATUS_STATES.CONNECTED,
      portInfo: normalizeScannerPortInfo(activePort.getInfo()),
      lastError: '',
      recoverAttemptCount: 0
    });
    return;
  }
  if (openingPromise) {
    return openingPromise;
  }

  openingController = new AbortController();
  const { signal } = openingController;
  openingPromise = (async () => {
    clearReconnectTimer();
    if (!(globalThis.navigator && 'serial' in globalThis.navigator)) {
      handleConnectionFailure(
        new Error('Web Serial is not available in the scanner worker.')
      );
      return;
    }

    // Keep the steps staff can take visible while the scanner retries.
    if (
      currentStatus.state !== SCANNER_STATUS_STATES.BUSY &&
      currentStatus.state !== SCANNER_STATUS_STATES.OPEN_FAILED
    ) {
      updateStatus({
        state:
          recoverAttemptCount > 0
            ? SCANNER_STATUS_STATES.RECOVERING
            : SCANNER_STATUS_STATES.STARTING,
        profileId: desiredProfileId,
        portInfo: preferredPortInfo,
        lastError: '',
        recoverAttemptCount
      });
    }

    const profile = getSerialScannerProfile(desiredProfileId);
    const ports = await getGrantedSerialScannerPorts();
    if (signal.aborted) return;
    const selection = selectGrantedPort(
      ports,
      profile,
      preferredPortInfo,
      portMatchesProfile
    );
    const port = selection.port;

    if (!port) {
      if (
        selection.reason === 'ambiguous' ||
        selection.reason === 'unidentified'
      )
        desiredConnected = false;
      const noPortState = desiredProfileId
        ? SCANNER_STATUS_STATES.WAITING_FOR_DEVICE
        : SCANNER_STATUS_STATES.NEVER_CONFIGURED;
      const message =
        selection.reason === 'ambiguous'
          ? 'Multiple granted scanners have the same identity. Disconnect or revoke access to the others, then select the scanner again.'
          : selection.reason === 'unidentified'
            ? 'The scanner could not be identified. Select a scanner with identifiable port information.'
            : selection.reason === 'preferred_missing'
              ? 'The selected scanner was not found. Reconnect it or select a scanner again.'
              : 'Scanner not found. Reconnect the cradle or power it on, then select the scanner if needed.';
      if (!desiredConnected) {
        updateStatus({
          state: SCANNER_STATUS_STATES.ERROR,
          selectionRequired: true,
          lastError: message
        });
        return;
      }
      handleConnectionFailure(new Error(message), noPortState);
      return;
    }

    const portInfo = normalizeScannerPortInfo(port.getInfo());
    const liveSsi = profile.id === LIVE_SSI_PROFILE_ID;
    // A USB port can open in either mode. Probe only the specific saved
    // Zebra endpoint staff chose for Live feedback, never any fallback port.
    const checkSsiOnOpen =
      liveSsi &&
      selection.reason === 'preferred' &&
      portInfo?.usbVendorId === ZEBRA_USB_VENDOR_ID &&
      Number.isInteger(portInfo.usbProductId) &&
      portInfo.usbProductId > 0 &&
      portInfo.usbProductId <= 0xffff &&
      ssiCheckPort?.usbVendorId === portInfo.usbVendorId &&
      ssiCheckPort.usbProductId === portInfo.usbProductId &&
      !portInfo.bluetoothServiceClassId;
    activePort = port;
    preferredPortInfo = portInfo;

    activeConnection = await openSerialScanner(port, profile, {
      signal,
      checkSsiOnOpen,
      onScan: (scan) => {
        if (!desiredConnected || signal.aborted || activePort !== port) return;
        if (liveSsi && !scan.rawBytesHex) return;
        if (currentStatus.testing) {
          if (!currentStatus.sampleReceived)
            updateStatus({ sampleReceived: true, ssiScanReceived: liveSsi });
          return;
        }
        updateStatus({
          lastCaptureAt: scan.capturedAt || new Date().toISOString(),
          captureCount: currentStatus.captureCount + 1,
          ssiScanReceived: liveSsi
        });
        const capture = { type: SCANNER_WORKER_MESSAGES.SCAN, scan };
        if (liveSsi) {
          capture.feedbackToken = crypto.randomUUID();
          if (feedbackCaptures.size >= MAX_FEEDBACK_CAPTURES) {
            feedbackCaptures.delete(feedbackCaptures.keys().next().value);
          }
          feedbackCaptures.set(
            capture.feedbackToken,
            Date.now() + FEEDBACK_MAX_AGE_MS
          );
        }
        postToHost(capture);
      },
      onStatus: (status) => {
        if (!desiredConnected || signal.aborted || activePort !== port) return;
        if (status.state === 'open') {
          recoverAttemptCount = 0;
          updateStatus({
            state: SCANNER_STATUS_STATES.CONNECTED,
            profileId: profile.id,
            portInfo: normalizeScannerPortInfo(
              status.portInfo || port.getInfo()
            ),
            lastConnectedAt: new Date().toISOString(),
            lastError: '',
            ssiControl: checkSsiOnOpen ? 'checking' : 'not_checked',
            sampleReceived: false,
            ssiScanReceived: false,
            recoverAttemptCount: 0
          });
          return;
        }
        if (status.state === 'ssi_control') {
          updateStatus({ ssiControl: status.ssiControl });
          return;
        }

        if (status.state === 'disconnected') {
          void handlePortFailure(
            new DOMException('Serial device disconnected.', 'NetworkError')
          );
        }
      },
      onError: (error) => {
        if (desiredConnected && !signal.aborted && activePort === port) {
          void handlePortFailure(error);
        }
      }
    });
  })()
    .catch((error) => {
      // Disconnect must see a failed close even if opening was cancelled.
      if (signal.aborted) {
        if (activePort) throw error;
        return;
      }
      return handlePortFailure(error);
    })
    .finally(() => {
      openingPromise = null;
      openingController = null;
    });

  return openingPromise;
}

function reply(requestId, fields) {
  postToHost({ type: SCANNER_WORKER_MESSAGES.REPLY, requestId, ...fields });
}

async function playScannerFeedback(data, testing) {
  if (
    !desiredConnected ||
    closingPromise ||
    currentStatus.state !== SCANNER_STATUS_STATES.CONNECTED ||
    currentStatus.testing !== testing ||
    activeConnection?.profile.id !== LIVE_SSI_PROFILE_ID ||
    !isScannerFeedbackResult(data.result)
  ) {
    if (testing)
      reply(data.requestId, {
        error: 'Start a connected live feedback test first.'
      });
    return;
  }
  if (
    testing &&
    !currentStatus.ssiScanReceived &&
    currentStatus.ssiControl !== 'verified'
  ) {
    reply(data.requestId, {
      error: 'Confirm SSI barcode delivery before testing feedback.'
    });
    return;
  }
  const expiresAt = feedbackCaptures.get(data.feedbackToken);
  if (!testing && !feedbackCaptures.delete(data.feedbackToken)) return;
  const result = await activeConnection.playFeedback(data.result, expiresAt);
  if (testing) reply(data.requestId, result);
}

async function disconnectScanner({
  requestId,
  forget,
  forgetAll,
  portInfo,
  restoreSelection
}) {
  desiredConnected = false;
  if (forgetAll) {
    desiredProfileId = '';
    preferredPortInfo = null;
    ssiCheckPort = null;
  }
  stopping = true;
  recoverAttemptCount = 0;
  clearReconnectTimer();
  openingController?.abort();
  updateStatus({ state: SCANNER_STATUS_STATES.STOPPING });
  try {
    await openingPromise;
    await closeActiveConnection();
    if (forgetAll) {
      const permissionWarning = await forgetAllPortPermissions();
      updateStatus(createScannerStatusSnapshot());
      reply(requestId, {
        status: currentStatus,
        ...(permissionWarning && { permissionWarning })
      });
      return;
    }
    if (restoreSelection) {
      desiredProfileId = restoreSelection.profileId || '';
      preferredPortInfo = normalizeScannerPortInfo(restoreSelection.portInfo);
      ssiCheckPort = null;
    }
    let permissionRemoved = false;
    if (forget) {
      permissionRemoved = await forgetPortPermission(portInfo);
      desiredProfileId = '';
      preferredPortInfo = null;
      ssiCheckPort = null;
    }
    updateStatus({
      state:
        forget || (restoreSelection && !desiredProfileId)
          ? SCANNER_STATUS_STATES.NEVER_CONFIGURED
          : SCANNER_STATUS_STATES.DISABLED,
      profileId: desiredProfileId,
      selectionRequired: false,
      testing: false,
      sampleReceived: false,
      portInfo: preferredPortInfo,
      lastDisconnectedAt: new Date().toISOString(),
      lastError: '',
      recoverAttemptCount: 0
    });
    reply(requestId, { status: currentStatus, permissionRemoved });
  } catch {
    updateStatus({
      ...(forgetAll && createScannerStatusSnapshot()),
      state: SCANNER_STATUS_STATES.UNAVAILABLE,
      lastError: 'Could not confirm that the scanner stopped.'
    });
    reply(requestId, {
      ...(forgetAll && { status: currentStatus }),
      error: currentStatus.lastError
    });
  } finally {
    stopping = false;
  }
}

async function forgetAllPortPermissions() {
  try {
    const ports = await getGrantedSerialScannerPorts();
    await Promise.allSettled(ports.map(async (port) => port.forget()));
    if (!(await getGrantedSerialScannerPorts()).length) return '';
  } catch {
    // The browser did not confirm that the granted ports were removed.
  }
  return 'Could not remove all scanner permissions. Check Chrome’s Serial ports settings.';
}

async function forgetPortPermission(info) {
  if (!info) return false;
  try {
    const ports = await getGrantedSerialScannerPorts();
    const matches = ports.filter((port) =>
      portInfoMatches(info, port.getInfo())
    );
    if (matches.length !== 1 || typeof matches[0].forget !== 'function')
      return false;
    await matches[0].forget();
    return true;
  } catch {
    // A disconnected device may no longer expose its browser grant.
    return false;
  }
}

async function refreshPorts() {
  const port = activePort;
  if (desiredConnected && activeConnection && port) {
    const available = await getGrantedSerialScannerPorts();
    if (desiredConnected && activePort === port && !available.includes(port)) {
      await handlePortFailure(
        new DOMException('Serial device disconnected.', 'NetworkError')
      );
      return;
    }
  }
  if (desiredConnected && !activeConnection && !openingPromise) {
    void connectGrantedPort();
  }
}

self.addEventListener('message', (event) => {
  const data = event.data || {};
  switch (data.type) {
    case SCANNER_WORKER_MESSAGES.CONNECT_GRANTED:
      if (stopping || (!desiredConnected && activePort)) break;
      desiredConnected = true;
      if (data.testing === true) feedbackCaptures.clear();
      updateStatus({
        selectionRequired: false,
        testing: data.testing === true,
        sampleReceived: false
      });
      desiredProfileId = String(
        data.profileId || desiredProfileId || ''
      ).trim();
      preferredPortInfo = normalizeScannerPortInfo(data.preferredPortInfo);
      ssiCheckPort = normalizeScannerPortInfo(data.ssiCheckPort);
      void connectGrantedPort();
      break;
    case SCANNER_WORKER_MESSAGES.DISCONNECT:
      if (stopping) {
        reply(data.requestId, { error: 'The scanner is already stopping.' });
      } else {
        void disconnectScanner(data);
      }
      break;
    case SCANNER_WORKER_MESSAGES.REFRESH_PORTS:
      void refreshPorts().catch(() => undefined);
      break;
    case SCANNER_WORKER_MESSAGES.GET_STATUS:
      reply(data.requestId, { status: currentStatus });
      break;
    case SCANNER_WORKER_MESSAGES.FEEDBACK:
      void playScannerFeedback(data, false);
      break;
    case SCANNER_WORKER_MESSAGES.TEST_FEEDBACK:
      void playScannerFeedback(data, true);
      break;
    default:
      break;
  }
});
