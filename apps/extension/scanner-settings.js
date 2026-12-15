import {
  LIVE_SSI_PROFILE_ID,
  LONG_RANGE_PROFILE_ID,
  SCANNER_DAEMON_ACTIONS,
  SCANNER_STATUS_STATES,
  describeLiveSsiMode,
  normalizeScannerStatusSnapshot
} from './scanner/scanner-daemon-shared.js';
import { formatPopupTimestamp } from './popup-ui.js';
import { formatUsbId, ZEBRA_USB_VENDOR_ID } from './scanner/serial-profiles.js';
import { isWebSerialSupported } from './scanner/serial-provider.js';

let statusChangeVersion = 0;

const els = {};
export function initializeScannerSettings() {
  if (els.connectionStatus || !document.getElementById('connectionStatus'))
    return;
  [
    'requestPortBtn',
    'testSavedScannerBtn',
    'connectGrantedBtn',
    'disconnectBtn',
    'scannerActionNotice',
    'connectionStatus'
  ].forEach((id) => {
    els[id] = document.getElementById(id);
  });
  bindEvents();
  if (!isWebSerialSupported()) {
    setStatus(
      els.connectionStatus,
      'This browser does not support scanner access.',
      'error'
    );
    setButtons();
    return;
  }
  chrome.runtime.onMessage.addListener((request) => {
    if (
      request?.action === SCANNER_DAEMON_ACTIONS.STATUS_CHANGED &&
      request.status
    ) {
      void refreshStatus();
    }
    return false;
  });
  void refreshStatus();
}

function bindEvents() {
  els.requestPortBtn?.addEventListener('click', () => openPairingWindow());
  els.testSavedScannerBtn?.addEventListener('click', () =>
    openPairingWindow({ test: true })
  );
  els.connectGrantedBtn?.addEventListener('click', () =>
    changeConnection(SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED, 'Connecting…', {
      enableAutostart: true
    })
  );
  els.disconnectBtn?.addEventListener('click', () =>
    changeConnection(SCANNER_DAEMON_ACTIONS.DISCONNECT, 'Disconnecting…')
  );
}

function sendScannerDaemonCommand(action, payload = {}) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      if (!response || response.success !== true) {
        reject(new Error(response?.error || 'Scanner daemon command failed.'));
        return;
      }
      resolve(response);
    });
  });
}

function applyDaemonStatus(status, source = 'live') {
  const snapshot = normalizeScannerStatusSnapshot(status);
  const view = describeScanner(snapshot, source === 'live');
  setStatus(els.connectionStatus, view.message, view.tone);
  setButtons({ ...view, test: Boolean(snapshot.profileId) });
  els.connectionStatus.title = scannerDetails(snapshot, source);
}

function describeScanner(snapshot, live) {
  const { state, profileId, testing, selectionRequired, lastError } = snapshot;
  const states = SCANNER_STATUS_STATES;
  if (testing)
    return {
      message: live
        ? 'Scanner test in progress.'
        : 'Check the scanner test window.'
    };
  if (state === states.UNAVAILABLE)
    return {
      message: lastError || 'Could not confirm that the scanner stopped.',
      tone: 'error',
      disconnect: true
    };
  if (state === states.PERMISSION_LOST)
    return {
      message: 'Scanner access lost. Set up again.',
      tone: 'warning',
      setup: true
    };
  if (selectionRequired)
    return {
      message: lastError || 'Select a scanner in Setup.',
      tone: 'warning',
      setup: true
    };
  if (state === states.NEVER_CONFIGURED)
    return { message: 'Not set up', setup: true };

  const savedControls = { setup: true, reconnect: Boolean(profileId) };
  if (!live)
    return {
      message:
        state === states.DISABLED ? 'Disconnected' : 'Connection unknown',
      ...savedControls
    };

  switch (state) {
    case states.CONNECTED: {
      const mode = describeLiveSsiMode(snapshot);
      const setup = Boolean(
        mode &&
        !snapshot.ssiScanReceived &&
        ['not_checked', 'unconfirmed'].includes(snapshot.ssiControl)
      );
      let message = mode?.label || 'Serial port open.';
      if (setup)
        message =
          snapshot.ssiControl === 'not_checked'
            ? ''
            : 'No scanner reply. Check Live feedback in Change scanner.';
      return {
        message,
        tone: mode?.tone || 'info',
        setup,
        disconnect: true
      };
    }
    case states.STARTING:
      return { message: 'Connecting…', disconnect: true };
    case states.RECOVERING:
      return { message: 'Reconnecting…', disconnect: true };
    case states.STOPPING:
      return { message: 'Disconnecting…' };
    case states.WAITING_FOR_DEVICE:
      return {
        message: 'Scanner not detected. Check the cradle or power.',
        tone: 'warning',
        ...savedControls
      };
    case states.BUSY:
      return {
        message: 'Scanner in use. Disconnect it in the other app or window.',
        tone: 'error',
        ...savedControls
      };
    case states.OPEN_FAILED:
      return {
        message:
          'Could not connect. Check the cradle or other apps using the scanner.',
        tone: 'error',
        ...savedControls
      };
    case states.ERROR:
      return {
        message: lastError || 'Scanner connection failed.',
        tone: 'error',
        ...savedControls
      };
    default:
      return { message: 'Disconnected', ...savedControls };
  }
}

function scannerDetails(snapshot, source) {
  const { usbVendorId, usbProductId } = snapshot.portInfo || {};
  const vendor = formatUsbId(usbVendorId);
  const product = formatUsbId(usbProductId);
  const name =
    {
      [LIVE_SSI_PROFILE_ID]: 'Zebra live feedback',
      [LONG_RANGE_PROFILE_ID]: 'Zebra long range'
    }[snapshot.profileId] ||
    (usbVendorId === ZEBRA_USB_VENDOR_ID ? 'Zebra' : '');
  return [
    name,
    vendor && product && `USB ${vendor}:${product}`,
    source !== 'live' &&
      snapshot.lastKnownCaptureAt &&
      `Last scan received ${formatPopupTimestamp(snapshot.lastKnownCaptureAt)}`,
    snapshot.profileId === LONG_RANGE_PROFILE_ID &&
      'Long-range scans show when VaxLink received them.'
  ]
    .filter(Boolean)
    .join('\n');
}

async function refreshStatus() {
  const version = ++statusChangeVersion;
  try {
    const result = await sendScannerDaemonCommand(
      SCANNER_DAEMON_ACTIONS.GET_STATUS
    );
    if (version === statusChangeVersion)
      applyDaemonStatus(result.status, result.source);
  } catch {
    if (version === statusChangeVersion) {
      setStatus(
        els.connectionStatus,
        'Could not check scanner status.',
        'error'
      );
      setButtons({ setup: true });
    }
  }
}

async function openPairingWindow(payload) {
  setStatus(els.scannerActionNotice, '');
  try {
    await sendScannerDaemonCommand('scannerPairing.open', payload);
  } catch (error) {
    setStatus(els.scannerActionNotice, error.message, 'error');
  }
}

async function changeConnection(action, pendingMessage, payload) {
  statusChangeVersion++;
  setStatus(els.scannerActionNotice, '');
  setStatus(els.connectionStatus, pendingMessage);
  setButtons();
  let failure;
  try {
    await sendScannerDaemonCommand(action, payload);
  } catch (error) {
    failure = error.message;
  }
  await refreshStatus();
  if (failure && failure !== els.connectionStatus.textContent)
    setStatus(els.scannerActionNotice, failure, 'error');
}

function setButtons({
  setup = false,
  reconnect = false,
  disconnect = false,
  test = false
} = {}) {
  if (setup && els.requestPortBtn)
    els.requestPortBtn.textContent =
      reconnect || disconnect ? 'Change scanner' : 'Set up';
  for (const [button, visible] of [
    [els.requestPortBtn, setup],
    [els.connectGrantedBtn, reconnect],
    [els.disconnectBtn, disconnect],
    [els.testSavedScannerBtn, test]
  ]) {
    if (button) button.hidden = button.disabled = !visible;
  }
}

function setStatus(el, message, type = 'info') {
  if (!el) return;
  el.textContent = message;
  el.hidden = !message;
  el.className = `status ${type}`;
}
