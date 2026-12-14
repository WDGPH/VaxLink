import './scanner-daemon-protocol.js';

export const {
  SCANNER_DAEMON_TARGET,
  SCANNER_DAEMON_BACKGROUND_TARGET,
  LIVE_SSI_PROFILE_ID,
  LONG_RANGE_PROFILE_ID,
  isScannerFeedbackResult,
  isLiveScannerTestReady,
  SCANNER_DAEMON_ACTIONS,
  SCANNER_WORKER_MESSAGES,
  SCANNER_STATUS_STATES,
  normalizeScannerPortInfo,
  createScannerStatusSnapshot,
  normalizeScannerStatusSnapshot
} = globalThis.VaxLinkScannerDaemon;

const RECONNECT_DELAYS_MS = [0, 1000, 3000, 10000, 30000, 60000];
const BUSY_GUIDANCE =
  'The scanner is already in use. Disconnect it in the browser window or app using it, then try again.';
const OPEN_FAILED_GUIDANCE =
  'Could not connect to the scanner. If another browser window or app is using it, disconnect it there, then try again. If needed, unplug and reconnect the scanner or cradle.';

export class SerialPortOpenError extends Error {
  constructor(cause) {
    super('Could not open the serial port.', { cause });
  }
}

export function describeLiveSsiMode(snapshot) {
  if (
    snapshot.state !== SCANNER_STATUS_STATES.CONNECTED ||
    snapshot.profileId !== LIVE_SSI_PROFILE_ID
  )
    return null;
  if (snapshot.ssiScanReceived)
    return {
      label: 'Live scan received',
      detail: 'A live scan arrived in SSI packet format.',
      tone: 'success'
    };
  switch (snapshot.ssiControl) {
    case 'checking':
      return {
        label: 'Checking live feedback',
        detail: snapshot.testing
          ? 'Checking live feedback. You can scan a sample now.'
          : 'Checking live feedback…',
        tone: 'info'
      };
    case 'verified':
      return {
        label: 'Live feedback replied',
        detail: snapshot.testing
          ? 'Scanner replied. Scan a sample to confirm SSI barcode delivery.'
          : 'Scanner replied. To check barcode delivery, choose Test scanner.',
        tone: 'info'
      };
    case 'unconfirmed':
      return {
        label: 'Live feedback unconfirmed',
        detail: snapshot.testing
          ? 'No SSI reply. Try a sample scan or check the Live feedback setup in Settings.'
          : 'No SSI reply. Choose Test scanner or open Change scanner → Live feedback for SSI over USB CDC setup.',
        tone: 'warning'
      };
    default:
      return {
        label: 'Live feedback unconfirmed',
        detail: snapshot.testing
          ? 'Scan a sample to check SSI barcode delivery.'
          : 'Choose Test scanner to check barcode delivery or Change scanner to enable connection checks.',
        tone: 'info'
      };
  }
}

export function getScannerConnectionLabel(status, source = 'live') {
  const snapshot = normalizeScannerStatusSnapshot(status);
  const state = snapshot.state;
  if (state === SCANNER_STATUS_STATES.NEVER_CONFIGURED && !snapshot.profileId)
    return '';
  if (state === SCANNER_STATUS_STATES.PERMISSION_LOST) return 'Pair again';
  if (source !== 'live') return 'Connection unknown';
  if (snapshot.testing) return 'Scanner test in progress';
  if (state === SCANNER_STATUS_STATES.CONNECTED)
    return describeLiveSsiMode(snapshot)?.label || 'Connected';
  if (
    state === SCANNER_STATUS_STATES.STARTING ||
    state === SCANNER_STATUS_STATES.RECOVERING
  )
    return 'Checking';
  if (state === SCANNER_STATUS_STATES.STOPPING) return 'Disconnecting';
  if (state === SCANNER_STATUS_STATES.UNAVAILABLE) return 'Connection unknown';
  if (state === SCANNER_STATUS_STATES.BUSY) return 'Scanner in use';
  return 'Disconnected';
}

export function getScannerReconnectDelayMs(attemptCount) {
  const attempt = Math.max(0, Number.parseInt(attemptCount, 10) || 0);
  return RECONNECT_DELAYS_MS[Math.min(attempt, RECONNECT_DELAYS_MS.length - 1)];
}

export function portInfoMatches(preferredInfo, candidateInfo) {
  const preferred = normalizeScannerPortInfo(preferredInfo);
  const candidate = normalizeScannerPortInfo(candidateInfo);
  if (!preferred || !candidate) return false;
  const keys = ['usbVendorId', 'usbProductId', 'bluetoothServiceClassId'];
  let compared = 0;
  for (const key of keys) {
    if (preferred[key] === undefined) continue;
    compared += 1;
    if (candidate[key] !== preferred[key]) return false;
  }
  return compared > 0;
}

export function selectGrantedPort(
  ports,
  profile,
  preferredPortInfo,
  profileMatcher
) {
  const candidates = Array.isArray(ports) ? ports.filter(Boolean) : [];
  if (!candidates.length) {
    return { port: null, reason: 'none' };
  }

  const preferred = normalizeScannerPortInfo(preferredPortInfo);
  if (preferred) {
    const matches = candidates.filter((candidate) =>
      portInfoMatches(preferred, candidate.getInfo?.())
    );
    if (matches.length === 1) return { port: matches[0], reason: 'preferred' };
    return {
      port: null,
      reason: matches.length ? 'ambiguous' : 'preferred_missing'
    };
  }

  const matches =
    typeof profileMatcher === 'function'
      ? candidates.filter((candidate) => profileMatcher(candidate, profile))
      : [];
  if (
    matches.length === 1 &&
    normalizeScannerPortInfo(matches[0].getInfo?.())
  ) {
    return { port: matches[0], reason: 'profile' };
  }
  return {
    port: null,
    reason: matches.length > 1 ? 'ambiguous' : 'unidentified'
  };
}

function normalizeScannerErrorMessage(error) {
  if (!error) return '';
  if (typeof error === 'string') return error.trim();
  return String(error.message || error.name || error).trim();
}

export function classifyScannerConnectionFailure(
  error,
  fallbackState = SCANNER_STATUS_STATES.ERROR
) {
  const opening = error instanceof SerialPortOpenError;
  if (opening) error = error.cause || error;
  const rawMessage = normalizeScannerErrorMessage(error);
  const message = rawMessage.toLowerCase();
  const name = String(error?.name || '').toLowerCase();

  if (
    opening &&
    /\b(already open|(port|device|resource) (is )?(busy|(currently )?in use))\b/.test(
      message
    )
  ) {
    return {
      state: SCANNER_STATUS_STATES.BUSY,
      recoverable: false,
      message: BUSY_GUIDANCE
    };
  }

  // Chromium's NetworkError from open() does not identify the underlying cause.
  if (opening && name === 'networkerror') {
    return {
      state: SCANNER_STATUS_STATES.OPEN_FAILED,
      recoverable: true,
      message: OPEN_FAILED_GUIDANCE
    };
  }

  if (!rawMessage) {
    return {
      state: fallbackState,
      recoverable: false,
      message: 'Scanner connection failed.'
    };
  }

  if (
    name === 'networkerror' ||
    message.includes('networkerror') ||
    message.includes('device disconnected') ||
    message.includes('disconnected') ||
    message.includes('the port is closed') ||
    message.includes('reader has been released')
  ) {
    return {
      state: SCANNER_STATUS_STATES.RECOVERING,
      recoverable: true,
      message: rawMessage
    };
  }

  if (
    name === 'securityerror' ||
    name === 'notallowederror' ||
    message.includes('permission') ||
    message.includes('not allowed') ||
    message.includes('denied') ||
    message.includes('security')
  ) {
    return {
      state: SCANNER_STATUS_STATES.PERMISSION_LOST,
      recoverable: false,
      message: rawMessage
    };
  }

  if (
    message.includes('no previously granted serial port') ||
    message.includes('no granted port') ||
    message.includes('select scanner first')
  ) {
    return {
      state: SCANNER_STATUS_STATES.NEVER_CONFIGURED,
      recoverable: false,
      message: rawMessage
    };
  }

  if (
    name === 'notfounderror' ||
    message.includes('not found') ||
    message.includes('device unavailable') ||
    message.includes('no port matching')
  ) {
    return {
      state: SCANNER_STATUS_STATES.WAITING_FOR_DEVICE,
      recoverable: false,
      message: rawMessage
    };
  }

  return {
    state: fallbackState,
    recoverable: false,
    message: rawMessage
  };
}

export function buildScannerStatusDescriptor(status) {
  const snapshot = normalizeScannerStatusSnapshot(status);
  const descriptor = {
    label: 'Disconnected',
    detail: 'Scanner connection is unavailable.',
    tone: 'info',
    showReconnect: false,
    showSetup: true,
    bannerText: '',
    bannerTone: 'warning'
  };

  switch (snapshot.state) {
    case SCANNER_STATUS_STATES.CONNECTED:
      if (snapshot.profileId === LIVE_SSI_PROFILE_ID) {
        Object.assign(descriptor, describeLiveSsiMode(snapshot));
        if (snapshot.ssiControl === 'unconfirmed' && !snapshot.ssiScanReceived)
          descriptor.bannerText =
            'No Live feedback reply. Open Settings to test the scanner.';
        break;
      }
      descriptor.label = 'Connected';
      descriptor.detail =
        snapshot.captureCount > 0
          ? `Serial port open. ${snapshot.captureCount} hardware scan(s) captured; latest ${snapshot.lastCaptureAt || 'time unavailable'}.`
          : 'Serial port open. Scan a sample to check barcode delivery.';
      descriptor.tone = 'success';
      descriptor.showSetup = true;
      break;
    case SCANNER_STATUS_STATES.STARTING:
      descriptor.label = 'Connecting';
      descriptor.detail = 'VaxLink is starting the station scanner.';
      descriptor.tone = 'info';
      break;
    case SCANNER_STATUS_STATES.RECOVERING:
      descriptor.label = 'Recovering';
      descriptor.detail = 'Scanner link dropped. Retrying automatically.';
      descriptor.tone = 'warning';
      descriptor.showReconnect = true;
      descriptor.bannerText =
        'Scanner link dropped. VaxLink is retrying automatically.';
      break;
    case SCANNER_STATUS_STATES.NEVER_CONFIGURED:
      descriptor.label = 'Needs Setup';
      descriptor.detail = 'No granted scanner found. Open setup once to pair.';
      descriptor.tone = 'warning';
      descriptor.bannerText = 'Scanner setup is required';
      break;
    case SCANNER_STATUS_STATES.WAITING_FOR_DEVICE:
      descriptor.label = 'Disconnected';
      descriptor.detail =
        'Scanner not detected. Reconnect the cradle or power it on.';
      descriptor.tone = 'warning';
      descriptor.showReconnect = true;
      descriptor.bannerText = 'Scanner offline. Reconnect to scan.';
      break;
    case SCANNER_STATUS_STATES.PERMISSION_LOST:
      descriptor.label = 'Needs Setup';
      descriptor.detail =
        'Scanner permission was lost. Open setup to grant the port again.';
      descriptor.tone = 'error';
      descriptor.bannerText =
        'Scanner permission was lost. Open setup to re-grant access.';
      descriptor.bannerTone = 'error';
      break;
    case SCANNER_STATUS_STATES.BUSY:
    case SCANNER_STATUS_STATES.OPEN_FAILED:
      descriptor.label =
        snapshot.state === SCANNER_STATUS_STATES.BUSY
          ? 'Scanner in use'
          : 'Disconnected';
      descriptor.detail =
        snapshot.state === SCANNER_STATUS_STATES.BUSY
          ? BUSY_GUIDANCE
          : OPEN_FAILED_GUIDANCE;
      descriptor.tone = 'error';
      descriptor.showReconnect = true;
      descriptor.bannerText = descriptor.detail;
      descriptor.bannerTone = 'error';
      break;
    case SCANNER_STATUS_STATES.DISABLED:
      descriptor.label = 'Disconnected';
      descriptor.detail = 'Scanner is disconnected for this session.';
      descriptor.tone = 'info';
      descriptor.showReconnect = true;
      descriptor.bannerText = 'Scanner paused for this session.';
      break;
    case SCANNER_STATUS_STATES.ERROR:
      descriptor.label = 'Disconnected';
      descriptor.detail = snapshot.lastError || 'Scanner connection failed.';
      descriptor.tone = 'error';
      descriptor.showReconnect = true;
      descriptor.bannerText =
        'Scanner connection failed. Reconnect to resume unattended scan capture.';
      descriptor.bannerTone = 'error';
      break;
    default:
      break;
  }

  if (snapshot.testing && snapshot.state === SCANNER_STATUS_STATES.CONNECTED) {
    descriptor.label = 'Scanner test in progress';
    descriptor.detail = 'Regular capture is paused during the scanner test.';
    descriptor.bannerText = descriptor.detail;
    descriptor.tone = 'info';
  }

  return descriptor;
}
