let scannerControlQueue = Promise.resolve();
let scannerForgetRequest;

const SCANNER_TEST_OWNER_KEY = 'vaxlink_scanner_test_owner_v1';

function queueScannerControl(task) {
  const pending = scannerControlQueue.then(task);
  scannerControlQueue = pending.catch(() => undefined);
  return pending;
}

function maybeStartScannerDaemon(trigger = 'startup') {
  return queueScannerControl(async () => {
    if ((await getScannerTestOwner()) === undefined)
      return startConfiguredScanner(trigger);
  });
}

async function startConfiguredScanner(trigger) {
  const bootstrap = await getScannerBootstrapState();
  if (
    !bootstrap.enabled ||
    !bootstrap.profileId ||
    (bootstrap.status.selectionRequired && !bootstrap.status.testing)
  ) {
    return { started: false, status: bootstrap.status };
  }
  const response = await sendScannerDaemonMessage({
    action: SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED,
    profileId: bootstrap.profileId,
    preferredPortInfo: bootstrap.portInfo,
    ssiCheckPort: bootstrap.ssiCheckPort,
    trigger
  });
  return {
    started: response?.success === true,
    status: response?.status || bootstrap.status
  };
}

async function stopConfiguredScanner(
  action = SCANNER_DAEMON_ACTIONS.DISCONNECT,
  portInfo,
  restoreSelection
) {
  const reply = await sendScannerDaemonMessage({
    action,
    portInfo,
    restoreSelection
  });
  if (reply?.success !== true) {
    throw new Error(
      reply?.error || 'Could not confirm that the scanner stopped.'
    );
  }
  return reply;
}

function forgetSavedScanners() {
  scannerForgetRequest ??= queueScannerControl(async () => {
    // Prevent a failed disconnect from restarting capture on the next launch.
    await setStorage({ [SCANNER_DAEMON_ENABLED_KEY]: false });
    // A status callback from the retired host must not restore its snapshot.
    scannerStatusUpdatesPaused = true;
    try {
      const reply = await stopConfiguredScanner(
        SCANNER_DAEMON_ACTIONS.FORGET_ALL
      );
      return reply.permissionWarning;
    } finally {
      try {
        if (await hasScannerDaemonDocument())
          await chrome.offscreen.closeDocument();
      } finally {
        // A setup page that closes after reset must not restart a saved reader.
        await chrome.storage.session.remove(SCANNER_TEST_OWNER_KEY);
        await scannerStatusWriteQueue.catch(() => undefined);
        await chrome.storage.local.remove([
          SCANNER_DAEMON_ENABLED_KEY,
          SCANNER_PROFILE_STORAGE_KEY,
          SCANNER_PORT_INFO_STORAGE_KEY,
          SCANNER_SSI_CHECK_PORT_KEY,
          SCANNER_STATUS_SNAPSHOT_KEY
        ]);
        scannerDaemonStatusCache = createScannerStatusSnapshot();
        const { status } = await readScannerStatus().catch(() => ({
          status: scannerDaemonStatusCache
        }));
        await broadcastScannerStatus(status, true);
      }
    }
  }).finally(() => {
    scannerForgetRequest = undefined;
  });
  return scannerForgetRequest;
}

function isScannerSetupPage(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.url?.split('?')[0] === chrome.runtime.getURL('scanner-pairing.html')
  );
}

async function getScannerTestOwner() {
  const stored = await chrome.storage.session.get(SCANNER_TEST_OWNER_KEY);
  return stored[SCANNER_TEST_OWNER_KEY];
}

async function requireRegularScannerControls() {
  if ((await getScannerTestOwner()) !== undefined) {
    throw new Error('Finish or close the scanner test first.');
  }
}

async function startScannerTest(tabId, selectedLivePort) {
  await requireRegularScannerControls();
  const candidate =
    selectedLivePort && normalizeScannerPortInfo(selectedLivePort);
  if (
    selectedLivePort !== undefined &&
    (!candidate ||
      candidate.usbVendorId !== 0x05e0 ||
      !candidate.usbProductId ||
      candidate.bluetoothServiceClassId)
  )
    throw new Error('Choose the Zebra USB scanner for Live feedback.');
  // Keep the saved reader intact until a sample arrives on the candidate port.
  const { profileId, portInfo, ssiCheckPort } = candidate
    ? {
        profileId: LIVE_SSI_PROFILE_ID,
        portInfo: candidate,
        ssiCheckPort: candidate
      }
    : await getScannerBootstrapState();
  if (!profileId) throw new Error('Connect a scanner before testing it.');
  await chrome.tabs.get(tabId);
  await chrome.storage.session.set({ [SCANNER_TEST_OWNER_KEY]: tabId });
  try {
    await stopConfiguredScanner();
  } catch (error) {
    await chrome.storage.session.remove(SCANNER_TEST_OWNER_KEY);
    throw error;
  }
  try {
    const reply = await sendScannerDaemonMessage({
      action: SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED,
      profileId,
      preferredPortInfo: portInfo,
      ssiCheckPort,
      testing: true
    });
    if (!reply?.success)
      throw new Error(reply?.error || 'Could not start the scanner test.');
    return reply;
  } catch (error) {
    await endScannerTest(tabId);
    throw error;
  }
}

async function endScannerTest(tabId, tabClosed = false, useLivePort) {
  if ((await getScannerTestOwner()) !== tabId) {
    if (useLivePort !== undefined)
      throw new Error('Open scanner setup and scan a sample again.');
    return { success: true };
  }
  let verifiedPort;
  if (useLivePort !== undefined) {
    // Only a sample from the current isolated connection can enable clinic capture.
    const reply = await sendScannerDaemonMessage({
      action: SCANNER_DAEMON_ACTIONS.GET_STATUS
    });
    const current = normalizeScannerStatusSnapshot(reply?.status);
    const expected = normalizeScannerPortInfo(useLivePort);
    if (
      !reply?.success ||
      !current.testing ||
      !current.ssiScanReceived ||
      current.profileId !== LIVE_SSI_PROFILE_ID ||
      !expected?.usbProductId ||
      current.portInfo?.usbVendorId !== 0x05e0 ||
      expected.usbVendorId !== current.portInfo.usbVendorId ||
      expected.usbProductId !== current.portInfo.usbProductId
    )
      throw new Error(
        'Scan a sample on the selected scanner before finishing setup.'
      );
    verifiedPort = current.portInfo;
  }
  const saved = await getScannerBootstrapState();
  try {
    // A cancelled candidate must disappear from Settings even when capture
    // was paused or there was no previous scanner to reconnect.
    await stopConfiguredScanner(SCANNER_DAEMON_ACTIONS.DISCONNECT, undefined, {
      profileId: saved.profileId,
      portInfo: saved.portInfo
    });
  } catch (error) {
    // If setup has closed, let Settings retry the stop. Capture stays paused.
    if (tabClosed) await chrome.storage.session.remove(SCANNER_TEST_OWNER_KEY);
    throw error;
  }
  if (verifiedPort) {
    await setStorage({
      [SCANNER_PROFILE_STORAGE_KEY]: LIVE_SSI_PROFILE_ID,
      [SCANNER_PORT_INFO_STORAGE_KEY]: verifiedPort,
      [SCANNER_SSI_CHECK_PORT_KEY]: verifiedPort,
      [SCANNER_DAEMON_ENABLED_KEY]: true
    });
  }
  // Both pagehide and tab removal can report the same exit.
  await chrome.storage.session.remove(SCANNER_TEST_OWNER_KEY);
  await scannerStatusWriteQueue.catch(() => undefined);
  await startConfiguredScanner('test_finished');
  return { success: true };
}

function registerScannerTestCleanup() {
  chrome.tabs.onRemoved?.addListener((tabId) => {
    void queueScannerControl(() => endScannerTest(tabId, true)).catch(
      () => undefined
    );
  });
}

async function connectConfiguredScanner(request) {
  await requireRegularScannerControls();
  const bootstrap = await getScannerBootstrapState();
  const selected = request.action === SCANNER_DAEMON_ACTIONS.SELECT;
  const profileId = selected
    ? String(request.profileId || '').trim()
    : bootstrap.profileId;
  const portInfo = selected
    ? normalizeScannerPortInfo(request.preferredPortInfo)
    : bootstrap.portInfo;
  if (!profileId) throw new Error('Connect a scanner before reconnecting.');
  if (selected && !portInfo)
    throw new Error('The selected scanner could not be identified.');
  if (selected && profileId === LIVE_SSI_PROFILE_ID)
    throw new Error(
      'Open scanner setup and scan a sample to use Live feedback.'
    );

  if (selected && (await hasScannerDaemonDocument())) {
    // Keep the previous selection if its port cannot be closed.
    await stopConfiguredScanner();
    await scannerStatusWriteQueue.catch(() => undefined);
  }
  const ssiCheckPort = selected ? null : bootstrap.ssiCheckPort;
  if (selected)
    await setStorage({
      [SCANNER_PROFILE_STORAGE_KEY]: profileId,
      [SCANNER_PORT_INFO_STORAGE_KEY]: portInfo,
      [SCANNER_SSI_CHECK_PORT_KEY]: ssiCheckPort,
      [SCANNER_DAEMON_ENABLED_KEY]: true
    });
  const reply = await sendScannerDaemonMessage({
    action: SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED,
    profileId,
    preferredPortInfo: portInfo,
    ssiCheckPort
  });
  if (!reply?.success)
    throw new Error(reply?.error || 'Scanner reconnect failed.');
  if (!selected && request.enableAutostart === true)
    await setStorage({ [SCANNER_DAEMON_ENABLED_KEY]: true });
  return { success: true, accepted: true };
}

function handleScannerConnectionMessage(request, sender, sendResponse) {
  if (
    scannerForgetRequest &&
    [
      SCANNER_DAEMON_ACTIONS.SELECT,
      SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED,
      SCANNER_DAEMON_ACTIONS.START_TEST,
      SCANNER_DAEMON_ACTIONS.ENABLE_AUTOSTART
    ].includes(request.action)
  ) {
    sendResponse({
      success: false,
      error:
        'Scanner settings are being cleared. Try again when the reset finishes.'
    });
    return false;
  }

  if (request.action === SCANNER_DAEMON_ACTIONS.ENABLE_AUTOSTART) {
    const result = queueScannerControl(async () => {
      await requireRegularScannerControls();
      await setStorage({ [SCANNER_DAEMON_ENABLED_KEY]: true });
      return getScannerBootstrapState();
    }).then(({ status }) => ({ success: true, status }));
    return sendAsyncReply(
      sendResponse,
      result,
      'Could not enable scanner autostart'
    );
  }

  if (
    request.action === SCANNER_DAEMON_ACTIONS.CONNECT_GRANTED ||
    request.action === SCANNER_DAEMON_ACTIONS.SELECT
  ) {
    if (
      request.action === SCANNER_DAEMON_ACTIONS.SELECT &&
      !isScannerSetupPage(sender)
    ) {
      sendResponse({
        success: false,
        error: 'Open Scanner setup from Settings.'
      });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      queueScannerControl(() => connectConfiguredScanner(request))
    );
  }

  if (
    request.action === SCANNER_DAEMON_ACTIONS.START_TEST ||
    request.action === SCANNER_DAEMON_ACTIONS.END_TEST
  ) {
    const tabId = sender.tab?.id;
    if (!isScannerSetupPage(sender) || !Number.isInteger(tabId)) {
      sendResponse({
        success: false,
        error: 'Open Scanner setup from Settings.'
      });
      return false;
    }
    const result = queueScannerControl(() =>
      request.action === SCANNER_DAEMON_ACTIONS.START_TEST
        ? startScannerTest(tabId, request.selectedLivePort)
        : endScannerTest(tabId, false, request.useLivePort)
    );
    return sendAsyncReply(sendResponse, result);
  }

  if (request.action === SCANNER_DAEMON_ACTIONS.TEST_FEEDBACK) {
    const tabId = sender.tab?.id;
    if (!isScannerSetupPage(sender) || !Number.isInteger(tabId)) {
      sendResponse({
        success: false,
        error: 'Open Scanner setup from Settings.'
      });
      return false;
    }
    if (!isScannerFeedbackResult(request.result)) {
      sendResponse({
        success: false,
        error: 'Choose one of the three test sounds.'
      });
      return false;
    }
    const result = getScannerTestOwner().then((owner) => {
      if (owner !== tabId) throw new Error('Start a scanner test first.');
      return sendRuntimeMessage({
        target: SCANNER_DAEMON_TARGET,
        action: SCANNER_DAEMON_ACTIONS.TEST_FEEDBACK,
        result: request.result
      });
    });
    return sendAsyncReply(sendResponse, result);
  }

  if (
    request.action === SCANNER_DAEMON_ACTIONS.DISCONNECT ||
    request.action === SCANNER_DAEMON_ACTIONS.FORGET
  ) {
    const result = queueScannerControl(async () => {
      await requireRegularScannerControls();
      const forgetting = request.action === SCANNER_DAEMON_ACTIONS.FORGET;
      const { portInfo } = await getScannerBootstrapState();
      // An interrupted or failed close must not restart capture on startup.
      await setStorage({ [SCANNER_DAEMON_ENABLED_KEY]: false });
      const reply = await stopConfiguredScanner(request.action, portInfo);
      if (forgetting) {
        await scannerStatusWriteQueue.catch(() => undefined);
        await setStorage({
          [SCANNER_PROFILE_STORAGE_KEY]: '',
          [SCANNER_PORT_INFO_STORAGE_KEY]: null,
          [SCANNER_SSI_CHECK_PORT_KEY]: null
        });
      }
      return reply;
    });
    return sendAsyncReply(sendResponse, result);
  }
}
