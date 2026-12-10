import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SCANNER_DAEMON_ACTIONS,
  SCANNER_STATUS_STATES,
  SerialPortOpenError,
  buildScannerStatusDescriptor,
  getScannerConnectionLabel,
  classifyScannerConnectionFailure,
  getScannerReconnectDelayMs,
  selectGrantedPort
} from '../extension/scanner/scanner-daemon-shared.js';
import {
  getSerialScannerProfile,
  portMatchesProfile
} from '../extension/scanner/serial-profiles.js';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

function makePort(info) {
  return {
    getInfo() {
      return info;
    }
  };
}

test('default scanner status reflects setup state from stored config', async () => {
  for (const [configured, enabled, expectedState] of [
    [false, false, SCANNER_STATUS_STATES.NEVER_CONFIGURED],
    [true, false, SCANNER_STATUS_STATES.DISABLED],
    [true, true, SCANNER_STATUS_STATES.WAITING_FOR_DEVICE]
  ]) {
    const worker = createBackgroundHarness(makeTestNvcBundle(), {
      storage: {
        vaxlink_scanner_daemon_enabled_v1: enabled,
        ...(configured && {
          vaxlink_serial_scanner_profile_v1: 'zebra-ds8178-usb-cdc'
        })
      }
    });
    const reply = await worker.sendMessage({
      action: SCANNER_DAEMON_ACTIONS.GET_STATUS
    });
    assert.equal(reply.success, true);
    assert.equal(reply.status.state, expectedState);
  }
});

test('granted port selection requires an unambiguous identity', () => {
  const profile = getSerialScannerProfile('zebra-ds8178-usb-cdc');
  const preferred = makePort({ usbVendorId: 0x05e0, usbProductId: 0x0200 });
  const profileMatch = makePort({ usbVendorId: 0x05e0, usbProductId: 0x0300 });
  const generic = makePort({ usbVendorId: 0x1234, usbProductId: 0xabcd });

  const exact = selectGrantedPort(
    [generic, profileMatch, preferred],
    profile,
    { usbVendorId: 0x05e0, usbProductId: 0x0200 },
    portMatchesProfile
  );
  assert.equal(exact.reason, 'preferred');
  assert.equal(exact.port, preferred);

  const fallback = selectGrantedPort(
    [generic, profileMatch],
    profile,
    { usbVendorId: 0x05e0, usbProductId: 0x0200 },
    portMatchesProfile
  );
  assert.equal(fallback.reason, 'preferred_missing');
  assert.equal(fallback.port, null);
  const ambiguous = selectGrantedPort(
    [preferred, makePort(preferred.getInfo())],
    profile,
    preferred.getInfo(),
    portMatchesProfile
  );
  assert.equal(ambiguous.reason, 'ambiguous');
  assert.equal(ambiguous.port, null);
  assert.equal(
    selectGrantedPort([generic], profile, null, portMatchesProfile).port,
    null
  );
  assert.equal(
    selectGrantedPort([profileMatch], profile, null, portMatchesProfile).port,
    profileMatch
  );
});

test('scanner status banner describes setup and connection problems in every workflow', () => {
  const descriptor = buildScannerStatusDescriptor({
    state: SCANNER_STATUS_STATES.RECOVERING,
    profileId: 'zebra-ds8178-usb-cdc'
  });
  assert.equal(descriptor.label, 'Recovering');
  assert.equal(descriptor.showReconnect, true);
  assert.match(descriptor.bannerText, /retrying automatically/i);

  assert.equal(
    buildScannerStatusDescriptor({}).bannerText,
    'Scanner setup is required'
  );
  assert.equal(
    buildScannerStatusDescriptor({ state: SCANNER_STATUS_STATES.CONNECTED })
      .bannerText,
    ''
  );
  const live = { state: 'connected', profileId: 'zebra-ds8178-ssi-live' };
  assert.match(
    buildScannerStatusDescriptor({ ...live, ssiControl: 'unconfirmed' })
      .bannerText,
    /No Live feedback reply/
  );
  for (const fields of [
    { ssiControl: 'checking' },
    { ssiControl: 'not_checked' },
    { ssiControl: 'verified' },
    { ssiControl: 'unconfirmed', ssiScanReceived: true }
  ]) {
    assert.equal(
      buildScannerStatusDescriptor({ ...live, ...fields }).bannerText,
      ''
    );
  }
});

test('scanner reconnect delay backs off and then caps', () => {
  assert.equal(getScannerReconnectDelayMs(0), 0);
  assert.equal(getScannerReconnectDelayMs(1), 1000);
  assert.equal(getScannerReconnectDelayMs(4), 30000);
  assert.equal(getScannerReconnectDelayMs(99), 60000);
});

test('connection labels do not present a cached connection as confirmed', () => {
  assert.equal(
    getScannerConnectionLabel({ state: 'connected' }, 'cached'),
    'Connection unknown'
  );
  assert.equal(
    getScannerConnectionLabel({ state: 'connected' }, 'live'),
    'Connected'
  );
  assert.equal(
    getScannerConnectionLabel({ state: 'never_configured' }, 'cached'),
    ''
  );
});

test('serial failure classification distinguishes read failures, confirmed busy ports and unknown open failures', () => {
  const recovering = classifyScannerConnectionFailure(
    new DOMException('Serial device disconnected.', 'NetworkError')
  );
  assert.equal(recovering.state, SCANNER_STATUS_STATES.RECOVERING);
  assert.equal(recovering.recoverable, true);

  const busy = classifyScannerConnectionFailure(
    new SerialPortOpenError(
      new DOMException(
        'Failed to open serial port: Resource busy.',
        'NetworkError'
      )
    )
  );
  assert.equal(busy.state, SCANNER_STATUS_STATES.BUSY);
  assert.match(
    busy.message,
    /already in use.*browser window or app.*try again/i
  );

  for (const detail of [
    'Failed to open serial port.',
    'Failed to open serial port: Access denied.'
  ]) {
    const failure = classifyScannerConnectionFailure(
      new SerialPortOpenError(new DOMException(detail, 'NetworkError'))
    );
    assert.equal(failure.state, SCANNER_STATUS_STATES.OPEN_FAILED);
    assert.equal(failure.recoverable, true);
    assert.match(
      failure.message,
      /if another browser window or app.*try again.*reconnect/i
    );
    const status = { state: failure.state, lastError: failure.message };
    assert.equal(
      buildScannerStatusDescriptor(status).bannerText,
      failure.message
    );
  }

  const permissionLost = classifyScannerConnectionFailure(
    new SerialPortOpenError(new DOMException('Access denied.', 'SecurityError'))
  );
  assert.equal(permissionLost.state, SCANNER_STATUS_STATES.PERMISSION_LOST);
});
