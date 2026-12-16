import assert from 'node:assert/strict';
import test from 'node:test';
import {
  SerialPortOpenError,
  classifyScannerConnectionFailure
} from '../extension/scanner/scanner-daemon-shared.js';

test('scanner settings show only relevant controls and rely on live status after commands', async () => {
  const profileId = 'zebra-ds8178-usb-cdc';
  const port = { getInfo: () => ({ usbVendorId: 1504, usbProductId: 1 }) };
  const nodes = Object.fromEntries(
    [
      'requestPortBtn',
      'connectGrantedBtn',
      'testSavedScannerBtn',
      'disconnectBtn',
      'connectionStatus',
      'scannerActionNotice'
    ].map((id) => [
      id,
      {
        value: profileId,
        hidden: false,
        listeners: {},
        addEventListener(type, listener) {
          this.listeners[type] = listener;
        }
      }
    ])
  );
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator'
  );
  let listener, pendingCommand;
  const pairingRequests = [];
  let holdNextStatus = false;
  let releaseStatus;
  let reader = {
    status: {
      state: 'connected',
      profileId,
      lastKnownCaptureAt: '2026-11-11T15:20:00Z'
    },
    source: 'cached'
  };
  globalThis.document = {
    getElementById: (id) => nodes[id]
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      serial: {
        addEventListener() {},
        getPorts: async () => [port],
        requestPort: () => assert.fail('Pair must use the pairing window')
      }
    }
  });
  globalThis.chrome = {
    storage: {
      local: {
        get(_keys, done) {
          done({});
        }
      }
    },
    runtime: {
      getURL: (path) => `chrome-extension://vaxlink-test/${path}`,
      onMessage: {
        addListener(handler) {
          listener = handler;
        }
      },
      sendMessage(message, done) {
        if (message.action === 'scannerPairing.open') {
          pairingRequests.push(message);
          done({ success: true });
        } else if (message.action === 'scannerDaemon.getStatus') {
          const response = { success: true, ...reader };
          if (holdNextStatus) {
            holdNextStatus = false;
            releaseStatus = () => done(response);
          } else done(response);
        } else {
          pendingCommand = { message, reply: done };
        }
      }
    }
  };
  const report = async (state, fields = {}, source = 'live') => {
    reader = { source, status: { state, profileId, ...fields } };
    listener({ action: 'scannerDaemon.statusChanged', status: reader.status });
    await Promise.resolve();
  };
  const controls = () =>
    [
      !nodes.requestPortBtn.hidden && nodes.requestPortBtn.textContent,
      !nodes.connectGrantedBtn.hidden && 'Reconnect',
      !nodes.disconnectBtn.hidden && 'Disconnect'
    ].filter(Boolean);
  try {
    const { initializeScannerSettings } =
      await import('../extension/scanner-settings.js?status-regression');
    initializeScannerSettings();
    await Promise.resolve();
    assert.equal(nodes.connectionStatus.textContent, 'Connection unknown');
    assert.equal(nodes.testSavedScannerBtn.hidden, false);
    assert.match(nodes.connectionStatus.title, /Last scan received/);
    assert.deepEqual(controls(), ['Change scanner', 'Reconnect']);
    for (const [state, fields, label, actions] of [
      ['never_configured', { profileId: '' }, 'Not set up', ['Set up']],
      ['disabled', {}, 'Disconnected', ['Change scanner', 'Reconnect']],
      ['permission_lost', {}, 'Scanner access lost. Set up again.', ['Set up']],
      [
        'error',
        { selectionRequired: true },
        'Select a scanner in Setup.',
        ['Set up']
      ],
      ['connected', { testing: true }, 'Scanner test in progress.', []],
      ['starting', {}, 'Connecting…', ['Disconnect']],
      ['recovering', {}, 'Reconnecting…', ['Disconnect']],
      ['stopping', {}, 'Disconnecting…', []],
      [
        'waiting_for_device',
        {},
        'Scanner not detected. Check the cradle or power.',
        ['Change scanner', 'Reconnect']
      ]
    ]) {
      await report(state, fields);
      assert.equal(nodes.connectionStatus.textContent, label, state);
      assert.deepEqual(controls(), actions, state);
      assert.equal(
        nodes.testSavedScannerBtn.hidden,
        fields.profileId === '',
        state
      );
    }
    await report('error', { lastError: 'Cable unavailable' });
    assert.equal(nodes.connectionStatus.textContent, 'Cable unavailable');
    await nodes.requestPortBtn.listeners.click();
    assert.deepEqual(pairingRequests, [{ action: 'scannerPairing.open' }]);
    assert.equal(nodes.connectionStatus.textContent, 'Cable unavailable');
    const openFailure = classifyScannerConnectionFailure(
      new SerialPortOpenError(
        new DOMException('Failed to open serial port.', 'NetworkError')
      )
    );
    await report(openFailure.state, { lastError: openFailure.message });
    assert.equal(
      nodes.connectionStatus.textContent,
      'Could not connect. Check the cradle or other apps using the scanner.'
    );
    assert.equal(nodes.connectionStatus.className, 'status error');
    assert.deepEqual(controls(), ['Change scanner', 'Reconnect']);
    await report('disabled');
    const reconnect = nodes.connectGrantedBtn.listeners.click();
    assert.deepEqual(pendingCommand.message, {
      action: 'scannerDaemon.connectGranted',
      enableAutostart: true
    });
    assert.equal(nodes.connectionStatus.textContent, 'Connecting…');
    assert.deepEqual(controls(), []);
    pendingCommand.reply({
      success: true,
      status: { state: 'connected', profileId }
    });
    await reconnect;
    assert.equal(nodes.connectionStatus.textContent, 'Disconnected');
    await report('connected');
    assert.equal(nodes.connectionStatus.className, 'status info');
    assert.equal(nodes.connectionStatus.textContent, 'Serial port open.');
    assert.deepEqual(controls(), ['Disconnect']);
    await nodes.testSavedScannerBtn.listeners.click();
    assert.deepEqual(pairingRequests.at(-1), {
      action: 'scannerPairing.open',
      test: true
    });
    for (const [info, label] of [
      [null, ''],
      [{ usbVendorId: 0x05e0 }, 'Zebra'],
      [{ usbVendorId: 0x05e0, usbProductId: 0x0001 }, 'Zebra\nUSB 05E0:0001'],
      [{ usbVendorId: 0x12ab, usbProductId: 0x00bc }, 'USB 12AB:00BC'],
      [{ usbVendorId: 0x10000, usbProductId: -1 }, '']
    ]) {
      await report('connected', { portInfo: info });
      assert.equal(nodes.connectionStatus.textContent, 'Serial port open.');
      assert.equal(nodes.connectionStatus.title, label);
    }

    await report('connected', { profileId: 'zebra-ds8178-ssi-live' });
    assert.equal(nodes.connectionStatus.hidden, true);
    assert.deepEqual(controls(), ['Change scanner', 'Disconnect']);
    assert.equal(nodes.testSavedScannerBtn.hidden, false);
    await report('connected', {
      profileId: 'zebra-ds8178-ssi-live',
      ssiControl: 'unconfirmed'
    });
    assert.equal(nodes.connectionStatus.hidden, false);
    assert.match(nodes.connectionStatus.textContent, /No scanner reply/);

    holdNextStatus = true;
    await report('waiting_for_device');
    await report('connected');
    releaseStatus();
    await Promise.resolve();
    assert.equal(nodes.connectionStatus.textContent, 'Serial port open.');

    const disconnect = nodes.disconnectBtn.listeners.click();
    assert.deepEqual(pendingCommand.message, {
      action: 'scannerDaemon.disconnect'
    });
    assert.deepEqual(controls(), []);
    const stopError = 'Could not confirm that the scanner stopped.';
    reader = {
      source: 'live',
      status: { state: 'unavailable', lastError: stopError }
    };
    pendingCommand.reply({ success: false, error: stopError });
    await disconnect;
    assert.equal(nodes.connectionStatus.textContent, stopError);
    assert.equal(nodes.scannerActionNotice.hidden, true);
    assert.deepEqual(controls(), ['Disconnect']);

    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: {}
    });
    const unsupported =
      await import('../extension/scanner-settings.js?unsupported');
    unsupported.initializeScannerSettings();
    assert.equal(
      nodes.connectionStatus.textContent,
      'This browser does not support scanner access.'
    );
    assert.deepEqual(controls(), []);
  } finally {
    delete globalThis.document;
    delete globalThis.chrome;
    if (navigatorDescriptor)
      Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  }
});
