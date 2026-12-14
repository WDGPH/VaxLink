import {
  LIVE_SSI_PROFILE_ID,
  LONG_RANGE_PROFILE_ID,
  SCANNER_DAEMON_ACTIONS,
  SCANNER_STATUS_STATES,
  describeLiveSsiMode,
  isLiveScannerTestReady,
  normalizeScannerPortInfo,
  portInfoMatches,
  selectGrantedPort
} from './scanner/scanner-daemon-shared.js';
import {
  SCANNER_PROFILE_STORAGE_KEY,
  ZEBRA_USB_VENDOR_ID,
  getSerialScannerProfile,
  portMatchesProfile
} from './scanner/serial-profiles.js';
import {
  getGrantedSerialScannerPorts,
  isWebSerialSupported,
  requestSerialScannerPort
} from './scanner/serial-provider.js';
import { getLocalStorage } from './popup/browser.js';

const chooseButton = document.getElementById('chooseScannerBtn');
const testButton = document.getElementById('testScannerBtn');
const closeButton = document.getElementById('closePairingBtn');
const status = document.getElementById('pairingStatus');
const dismissPairingNotice = document.getElementById('dismissPairingNoticeBtn');
const profileSelect = document.getElementById('scannerProfile');
const feedbackPanel = document.getElementById('testFeedbackPanel');
const feedbackStatus = document.getElementById('feedbackStatus');
const dismissFeedbackNotice = document.getElementById(
  'dismissFeedbackNoticeBtn'
);
const feedbackButtons = feedbackPanel.querySelectorAll('button[data-feedback]');
const useLiveButton = document.getElementById('useLiveBtn');
let selectedLivePort;
let testing = false;
let finishing = false;
let watchingConnection = false;
let statusVersion = 0;
let setupVersion = 0;
let chooserOpen = false;

profileSelect.addEventListener('change', showProfileInstructions);
dismissPairingNotice.addEventListener('click', () => {
  status.hidden = dismissPairingNotice.hidden = true;
  (!chooseButton.hidden && !chooseButton.disabled
    ? chooseButton
    : closeButton
  ).focus();
});
dismissFeedbackNotice.addEventListener('click', () => {
  feedbackStatus.hidden = dismissFeedbackNotice.hidden = true;
  feedbackButtons[0]?.focus();
});

function showProfileInstructions() {
  const live = profileSelect.value === LIVE_SSI_PROFILE_ID;
  const longRange = profileSelect.value === LONG_RANGE_PROFILE_ID;
  document.getElementById('modeName').textContent = live
    ? 'Zebra DS8178 Live feedback'
    : longRange
      ? 'Zebra DS8178 Long range'
      : 'Standard USB CDC';
  document.getElementById('basicSetup').hidden = live || longRange;
  document.getElementById('liveSetup').hidden = !live;
  document.getElementById('longRangeSetup').hidden = !longRange;
  document.getElementById('profileHint').textContent = live
    ? 'The scanner beeps with the VaxLink result after each scan.'
    : longRange
      ? 'The scanner beeps when it captures a barcode. VaxLink checks scans when they arrive and queues them for review.'
      : 'Use this for an existing USB CDC setup or a generic scanner. The scanner controls its own beep.';
}

closeButton.addEventListener('click', () => finishTest(false));
useLiveButton.addEventListener('click', () => finishTest(true));
async function finishTest(saveSelection) {
  if (!testing) {
    window.close();
    return;
  }
  if (
    finishing ||
    (saveSelection && (!selectedLivePort || useLiveButton.disabled))
  )
    return;
  finishing = true;
  closeButton.disabled = true;
  try {
    showStatus('Ending test…');
    await sendCommand(
      SCANNER_DAEMON_ACTIONS.END_TEST,
      saveSelection ? { useLivePort: selectedLivePort } : undefined
    );
    window.close();
  } catch (error) {
    showStatus(error.message, true);
  } finally {
    finishing = false;
    closeButton.disabled = false;
  }
}

window.addEventListener('pagehide', () => {
  if (testing && !finishing) {
    void sendCommand(SCANNER_DAEMON_ACTIONS.END_TEST).catch(() => undefined);
  }
});

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (
    message?.action === 'scannerPairing.isOpen' &&
    sender.id === chrome.runtime.id
  ) {
    reply({ pairing: true });
    return;
  }
  if (
    message?.action === 'scannerPairing.startTest' &&
    sender.id === chrome.runtime.id
  ) {
    if (finishing || chooserOpen || !isWebSerialSupported()) {
      reply({ error: 'Finish the current scanner action, then try again.' });
      return;
    }
    void startTest();
    reply({ accepted: true });
    return;
  }
  if (message?.action === SCANNER_DAEMON_ACTIONS.STATUS_CHANGED) {
    if (message.configurationCleared && sender.id === chrome.runtime.id) {
      setupVersion++;
      statusVersion++;
      testing = finishing = watchingConnection = false;
      chooseButton.hidden = closeButton.disabled = false;
      testButton.hidden = feedbackPanel.hidden = true;
      selectedLivePort = undefined;
      useLiveButton.hidden = true;
      profileSelect.value = LIVE_SSI_PROFILE_ID;
      document.getElementById('otherModes').open = false;
      showProfileInstructions();
      closeButton.textContent = 'Close';
      document.getElementById('profileControls').hidden = false;
      document.getElementById('setupHint').hidden = true;
      enablePairingControls();
      showStatus(
        'Scanner settings cleared. Choose Connect scanner to set up a scanner.',
        false,
        status,
        true
      );
    } else if (testing && !finishing) void readTestStatus();
    else if (watchingConnection) void readPairingStatus();
  }
});

if (!isWebSerialSupported()) {
  chooseButton.disabled = true;
  showStatus(
    'Web Serial is not available in this browser.',
    true,
    status,
    false
  );
} else {
  profileSelect.disabled = true;
  void getLocalStorage(SCANNER_PROFILE_STORAGE_KEY)
    .then((stored) => {
      if (setupVersion || testing) return;
      const savedProfileId = stored?.[SCANNER_PROFILE_STORAGE_KEY];
      testButton.hidden = !savedProfileId;
      profileSelect.value =
        !savedProfileId || savedProfileId === LIVE_SSI_PROFILE_ID
          ? LIVE_SSI_PROFILE_ID
          : savedProfileId === LONG_RANGE_PROFILE_ID
            ? LONG_RANGE_PROFILE_ID
            : '';
      document.getElementById('otherModes').open =
        profileSelect.value !== LIVE_SSI_PROFILE_ID;
      showProfileInstructions();
      chooseButton.disabled = profileSelect.disabled = false;
    })
    .catch(({ message }) => {
      if (!setupVersion) showStatus(message, true);
    });
}

testButton.addEventListener('click', () => startTest());

async function startTest(candidate) {
  if (testing || finishing || chooserOpen || !isWebSerialSupported()) return;
  const version = setupVersion;
  watchingConnection = false;
  chooseButton.disabled = testButton.disabled = closeButton.disabled = true;
  profileSelect.disabled = true;
  testing = true;
  try {
    showStatus('Starting scanner test…');
    selectedLivePort = candidate;
    await sendCommand(
      SCANNER_DAEMON_ACTIONS.START_TEST,
      candidate ? { selectedLivePort: candidate } : undefined
    );
    if (version !== setupVersion) return;
    chooseButton.hidden = testButton.hidden = true;
    document.getElementById('profileControls').hidden = true;
    const hint = document.getElementById('setupHint');
    hint.hidden = false;
    if (candidate)
      hint.textContent = 'Test scans stay out of charts and trays.';
    useLiveButton.hidden = !candidate;
    useLiveButton.disabled = true;
    closeButton.textContent = candidate ? 'Cancel setup' : 'Finish test';
    closeButton.disabled = false;
    closeButton.focus();
    await readTestStatus();
  } catch (error) {
    if (version !== setupVersion) return;
    testing = false;
    selectedLivePort = undefined;
    chooseButton.disabled = testButton.disabled = false;
    profileSelect.disabled = false;
    showStatus(error.message, true);
  } finally {
    closeButton.disabled = false;
  }
}

async function readTestStatus() {
  const version = ++statusVersion;
  try {
    const result = await sendCommand(SCANNER_DAEMON_ACTIONS.GET_STATUS);
    if (version !== statusVersion || !testing || finishing) return;
    feedbackPanel.hidden = true;
    useLiveButton.disabled = true;
    if (result.source !== 'live') {
      showStatus(
        selectedLivePort
          ? 'Scanner status unavailable. Cancel setup and try again.'
          : 'Scanner status unavailable. Finish the test to return to regular capture.',
        true
      );
      return;
    }
    const snapshot = result.status;
    if (
      !snapshot.testing ||
      snapshot.state !== SCANNER_STATUS_STATES.CONNECTED
    ) {
      showStatus(
        snapshot.lastError || 'Waiting for the scanner…',
        Boolean(snapshot.lastError)
      );
      return;
    }
    if (
      selectedLivePort &&
      !portInfoMatches(selectedLivePort, snapshot.portInfo)
    ) {
      showStatus(
        'Scanner changed. Cancel setup and select the scanner again.',
        true
      );
      return;
    }
    const ready = isLiveScannerTestReady(snapshot);
    useLiveButton.disabled = !selectedLivePort || !ready;
    feedbackPanel.hidden = !ready;
    const mode = describeLiveSsiMode(snapshot);
    let detail = mode?.detail;
    if (selectedLivePort) {
      if (snapshot.ssiScanReceived)
        detail =
          'Sample received. You can try the sounds, then choose Use this scanner.';
      else if (snapshot.ssiControl === 'verified')
        detail =
          'Scanner replied. A test scan is optional but recommended to check that barcodes reach VaxLink.';
      else if (snapshot.ssiControl === 'unconfirmed')
        detail =
          'No Live feedback reply. If a sample does not arrive, cancel setup, reopen Scanner setup and follow Program your Zebra DS8178.';
      else detail = 'Checking the Live feedback connection…';
    }
    showStatus(
      detail ||
        (snapshot.sampleReceived
          ? 'Sample scan received through the serial port.'
          : 'Scan a sample barcode.'),
      false,
      status,
      Boolean(snapshot.sampleReceived)
    );
  } catch (error) {
    if (version === statusVersion && !finishing) {
      useLiveButton.disabled = true;
      feedbackPanel.hidden = true;
      showStatus(error.message, true);
    }
  }
}

for (const button of feedbackButtons) {
  button.addEventListener('click', async () => {
    if (finishing || feedbackPanel.hidden || button.disabled) return;
    for (const control of feedbackButtons) control.disabled = true;
    try {
      showStatus('Sending sound to scanner…', false, feedbackStatus);
      await sendCommand(SCANNER_DAEMON_ACTIONS.TEST_FEEDBACK, {
        result: button.dataset.feedback
      });
      showStatus(
        'Scanner accepted the sound command.',
        false,
        feedbackStatus,
        true
      );
    } catch (error) {
      showStatus(error.message, true, feedbackStatus);
    } finally {
      for (const control of feedbackButtons) control.disabled = false;
    }
  });
}

chooseButton.addEventListener('click', async () => {
  const version = setupVersion;
  watchingConnection = false;
  chooseButton.disabled = testButton.disabled = true;
  profileSelect.disabled = true;
  try {
    showStatus('Waiting for scanner selection…');
    const selectedProfile = profileSelect.value
      ? getSerialScannerProfile(profileSelect.value)
      : null;
    // The browser needs a click in this window. Opening it from Pair does not
    // transfer the toolbar popup's permission to show a device chooser.
    let port;
    chooserOpen = true;
    try {
      port = await requestSerialScannerPort(selectedProfile);
      if (version !== setupVersion) {
        // A native chooser can grant access after the reset already forgot ports.
        await port
          .forget?.()
          .catch(() =>
            showStatus(
              'Could not remove scanner access. Check Chrome?s Serial ports settings.',
              true
            )
          );
        return;
      }
    } finally {
      chooserOpen = false;
      if (version !== setupVersion) enablePairingControls();
    }
    const info = normalizeScannerPortInfo(port.getInfo());
    const profile =
      selectedProfile ||
      getSerialScannerProfile(
        info?.usbVendorId === ZEBRA_USB_VENDOR_ID
          ? 'zebra-ds8178-usb-cdc'
          : 'generic-usb-cdc'
      );
    if (!info) throw new Error('The selected scanner could not be identified.');
    const selection = selectGrantedPort(
      await getGrantedSerialScannerPorts(),
      profile,
      info,
      portMatchesProfile
    );
    if (version !== setupVersion) return;
    if (!selection.port) {
      throw new Error(
        selection.reason === 'ambiguous'
          ? 'More than one scanner matches. Unplug the extra scanner, then choose again.'
          : 'The selected scanner is no longer available.'
      );
    }
    if (profile.id === LIVE_SSI_PROFILE_ID) {
      await startTest(info);
      return;
    }
    showStatus('Connecting scanner…');
    await sendCommand(SCANNER_DAEMON_ACTIONS.SELECT, {
      profileId: profile.id,
      preferredPortInfo: info
    });
    // The background reader owns connection attempts. Keep setup open until
    // it confirms the connection, so staff can see what to do if open fails.
    if (version !== setupVersion) return;
    watchingConnection = true;
    await readPairingStatus();
  } catch (error) {
    if (version !== setupVersion) return;
    showStatus(
      error.name === 'NotFoundError'
        ? 'No scanner selected. Choose Connect scanner to try again.'
        : error.message || 'Scanner pairing failed.',
      error.name !== 'NotFoundError',
      status,
      true
    );
    enablePairingControls();
  }
});

async function readPairingStatus() {
  const version = ++statusVersion;
  try {
    const { source, status: snapshot } = await sendCommand(
      SCANNER_DAEMON_ACTIONS.GET_STATUS
    );
    if (!watchingConnection || version !== statusVersion) return;
    if (source !== 'live') {
      showStatus(
        'Scanner status unavailable. Check the connection in Settings.',
        true
      );
      enablePairingControls();
      return;
    }
    if (
      snapshot.state === SCANNER_STATUS_STATES.CONNECTED &&
      !snapshot.testing
    ) {
      watchingConnection = false;
      window.close();
    } else if (snapshot.lastError) {
      showStatus(snapshot.lastError, true);
      enablePairingControls();
    } else if (
      snapshot.state === SCANNER_STATUS_STATES.DISABLED ||
      snapshot.state === SCANNER_STATUS_STATES.NEVER_CONFIGURED
    ) {
      showStatus(
        'Scanner is disconnected. Choose Connect scanner to try again.'
      );
      enablePairingControls();
    }
  } catch (error) {
    if (!watchingConnection || version !== statusVersion) return;
    showStatus(error.message, true);
    enablePairingControls();
  }
}

function enablePairingControls() {
  chooseButton.disabled = profileSelect.disabled =
    chooserOpen || !isWebSerialSupported();
  testButton.disabled = false;
}

function sendCommand(action, payload) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage({ action, ...payload }, (response) => {
      if (chrome.runtime.lastError)
        reject(new Error(chrome.runtime.lastError.message));
      else if (!response?.success)
        reject(new Error(response?.error || 'Scanner command failed.'));
      else resolve(response);
    });
  });
}

function showStatus(
  message,
  error = false,
  element = status,
  dismissible = error
) {
  if (dismissible && element.hidden && element.textContent === message) return;
  element.textContent = message;
  element.dataset.error = String(error);
  element.hidden = false;
  const dismissButton =
    element === status ? dismissPairingNotice : dismissFeedbackNotice;
  dismissButton.hidden = !dismissible;
}
