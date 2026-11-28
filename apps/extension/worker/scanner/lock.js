const {
  SCANNER_LOCK_STATE_KEY,
  SCANNER_LOCK_SESSION_KEY,
  normalizeMachineIdleState,
  shouldQueueScannerScan,
  createLockedScannerSession,
  closeLockedScannerSession,
  isLockedScannerSession,
  buildLockedScanQueueContext
} = globalThis.VaxLinkScannerLockSession;

let scannerLockStateWrites = Promise.resolve();

const SCANNER_RESUME_WITNESS_KEY = 'vaxlink_scanner_resume_witness_v1';
const LOCK_FOCUS_GRACE_MS = 5000;
let scannerResumeWitness;
let scannerForegroundChanges = 0;
let interruptedScannerLockId;

let lastScannerIdleState = null;

function queryMachineIdleState() {
  return new Promise((resolve) => {
    if (!chrome.idle?.queryState) return resolve('unavailable');
    const timer = setTimeout(() => resolve('unavailable'), 1000);
    try {
      chrome.idle.queryState(15, (state) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError) return resolve('unavailable');
        resolve(
          ['active', 'idle', 'locked'].includes(state) ? state : 'unknown'
        );
      });
    } catch (_) {
      clearTimeout(timer);
      resolve('unavailable');
    }
  });
}

// Lock, unlock and a capture's session snapshot follow the order they arrive.
function withScannerLockSession(action) {
  const result = scannerLockStateWrites.then(async () => {
    const stored = await getStorage([SCANNER_LOCK_SESSION_KEY]);
    return action(stored[SCANNER_LOCK_SESSION_KEY]);
  });
  scannerLockStateWrites = result.catch(() => {});
  return result;
}

function interruptScannerLock(id) {
  return withScannerLockSession((session) => {
    if (session?.id !== id || session.interrupted) return;
    interruptedScannerLockId = id;
    return setStorage({
      [SCANNER_LOCK_SESSION_KEY]: { ...session, interrupted: true }
    });
  });
}

function readScannerResumeWitness() {
  scannerResumeWitness ??= chrome.storage.session
    .get(SCANNER_RESUME_WITNESS_KEY)
    .then((stored) => stored[SCANNER_RESUME_WITNESS_KEY])
    .catch(() => null);
  return scannerResumeWitness;
}

function saveScannerResumeWitness(witness, blurredAt) {
  scannerResumeWitness = readScannerResumeWitness()
    .then(async (previous) => {
      const saved =
        blurredAt && previous ? { ...previous, blurredAt } : witness;
      await chrome.storage.session.set({
        [SCANNER_RESUME_WITNESS_KEY]: saved
      });
      return saved;
    })
    .catch(async () => {
      await chrome.storage.session
        .remove(SCANNER_RESUME_WITNESS_KEY)
        .catch(() => {});
      return null;
    });
  return scannerResumeWitness;
}

async function ensureLockedScannerSession(existing, witness) {
  if (isLockedScannerSession(existing)) return existing;
  const { target, result } = (await witness) ?? { result: 'not_checked' };
  const activeTab = target
    ? { id: target.tabId, windowId: target.windowId }
    : (await queryTabs({ active: true, currentWindow: true })).find(
        tabMayBeSupportedChart
      );
  const session = createLockedScannerSession({ activeTab });
  if (target) {
    session.resumeTarget = target;
    session.resumeCaptureCount = 0;
  }
  await setStorage({
    [SCANNER_LOCK_STATE_KEY]: 'locked',
    [SCANNER_LOCK_SESSION_KEY]: session
  });
  recordScannerLockActivity('lock_observed', { witness: result });
  return session;
}

function updateScannerLockState(state, witness) {
  const normalized = normalizeMachineIdleState(state);
  return withScannerLockSession(async (existing) => {
    if (normalized === 'locked')
      return ensureLockedScannerSession(existing, witness);
    const values = { [SCANNER_LOCK_STATE_KEY]: normalized };
    const unlocked = isLockedScannerSession(existing);
    if (unlocked)
      values[SCANNER_LOCK_SESSION_KEY] = closeLockedScannerSession(existing);
    await setStorage(values);
    if (unlocked) recordScannerLockActivity('lock_released', {});
  });
}

function observeScannerLockAtCapture() {
  // The lock event can arrive before its storage write completes.
  const idle =
    lastScannerIdleState === 'locked'
      ? Promise.resolve('locked')
      : queryScannerIdleState();
  return withScannerLockSession(async (existing) => {
    const idleState = await idle;
    const lockSession = shouldQueueScannerScan(idleState)
      ? await ensureLockedScannerSession(existing)
      : null;
    return { idleState, lockSession };
  });
}

function initializeScannerLockMonitoring() {
  const forgetForeground = () => {
    scannerForegroundChanges++;
    void saveScannerResumeWitness(null);
  };
  chrome.tabs.onActivated?.addListener(() => {
    forgetForeground();
    invalidateScannerChartRoute();
  });
  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    // Windows can report focus loss just before the lock event. An old
    // unfocused chart is not evidence of which chart was open at lock.
    if (windowId >= 0) {
      forgetForeground();
    } else {
      scannerForegroundChanges++;
      void saveScannerResumeWitness(null, Date.now());
    }
    invalidateScannerChartRoute();
  });
  if (chrome.idle?.onStateChanged) {
    chrome.idle.onStateChanged.addListener((state) => {
      let witness;
      if (state === 'locked' && lastScannerIdleState !== 'locked') {
        const lockedAt = Date.now();
        witness = Promise.all([
          readScannerResumeWitness(),
          getFocusedScannerTab({ allowUnfocused: true })
        ])
          .then(async ([target, tab]) => {
            if (!target) return { result: 'missing' };
            if (tab?.id !== target.tabId || tab.windowId !== target.windowId)
              return { result: 'foreground_changed' };
            const sinceBlur = lockedAt - target?.blurredAt;
            if (
              !tab.windowFocused &&
              !(sinceBlur >= 0 && sinceBlur <= LOCK_FOCUS_GRACE_MS)
            )
              return { result: 'focus_lost' };
            if (!(await matchesLockedScanAnchor(target)))
              return { result: 'anchor_unavailable' };
            return { target, result: 'matched' };
          })
          .catch(() => ({ result: 'anchor_unavailable' }));
        forgetForeground();
        invalidateScannerChartRoute();
      }
      lastScannerIdleState = normalizeMachineIdleState(state);
      void updateScannerLockState(state, witness).catch((error) => {
        console.warn('Could not update scanner lock state:', error);
      });
    });
  }
}

function synchronizeScannerLockState() {
  void queryScannerIdleState()
    .then((state) => {
      if (
        lastScannerIdleState !== null ||
        !['active', 'idle', 'locked'].includes(state)
      )
        return;
      lastScannerIdleState = state;
      return updateScannerLockState(state);
    })
    .catch((error) =>
      console.warn('Could not initialize scanner lock state:', error)
    );
}

async function queryScannerIdleState() {
  const state = await queryMachineIdleState();
  // A cold worker can learn about a lock before receiving the state event.
  if (state === 'locked' && lastScannerIdleState !== 'locked')
    invalidateScannerChartRoute();
  return state;
}
