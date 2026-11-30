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
const LOCK_FOCUS_EVENT_WAIT_MS = 250;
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

async function ensureLockedScannerSession(existing, observation) {
  if (isLockedScannerSession(existing)) return existing;
  const {
    target: candidate,
    result,
    focus
  } = (await observation?.witness) ?? {
    result: 'not_checked'
  };
  // The foreground can change after the anchor reply while this operation
  // waits for the lock session read. Check again before saving a resume target.
  const target = candidate && observation.isCurrent() ? candidate : null;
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
  recordWorkerActivity('lock_observed', {
    witness: candidate && !target ? 'foreground_changed' : result,
    ...(focus && { focus })
  });
  return session;
}

function updateScannerLockState(state, observation) {
  const normalized = normalizeMachineIdleState(state);
  return withScannerLockSession(async (existing) => {
    if (normalized === 'locked')
      return ensureLockedScannerSession(existing, observation);
    const values = { [SCANNER_LOCK_STATE_KEY]: normalized };
    const unlocked = isLockedScannerSession(existing);
    if (unlocked)
      values[SCANNER_LOCK_SESSION_KEY] = closeLockedScannerSession(existing);
    await setStorage(values);
    if (unlocked) recordWorkerActivity('lock_released', {});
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

function waitForLockFocusLoss(observation) {
  const remaining = observation.until - performance.now();
  if (observation.lateLoss || remaining <= 0) return;
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, remaining);
    observation.wake = () => {
      clearTimeout(timer);
      resolve();
    };
  });
}

function initializeScannerLockMonitoring() {
  let pendingLock;
  const cancelLockWitness = () => {
    pendingLock?.wake?.();
    pendingLock = null;
  };
  const forgetForeground = () => {
    scannerForegroundChanges++;
    void saveScannerResumeWitness(null);
  };
  chrome.tabs.onActivated?.addListener(() => {
    cancelLockWitness();
    forgetForeground();
    invalidateScannerChartRoute();
  });
  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    // The focus loss caused by locking can arrive on either side of the
    // idle event. A switch to a tab or window cannot supply that evidence.
    if (windowId >= 0) {
      cancelLockWitness();
      forgetForeground();
    } else {
      scannerForegroundChanges++;
      void saveScannerResumeWitness(null, Date.now());
      if (pendingLock && performance.now() <= pendingLock.until) {
        pendingLock.lateLoss = true;
        pendingLock.wake?.();
      }
    }
    invalidateScannerChartRoute();
  });
  if (chrome.idle?.onStateChanged) {
    chrome.idle.onStateChanged.addListener((state) => {
      let observation;
      if (state === 'locked' && lastScannerIdleState !== 'locked') {
        const lockedAt = Date.now();
        observation = {
          until: performance.now() + LOCK_FOCUS_EVENT_WAIT_MS,
          isCurrent: () => pendingLock === observation
        };
        pendingLock = observation;
        const sameForeground = (tab, target) =>
          observation.isCurrent() &&
          tab?.id === target.tabId &&
          tab.windowId === target.windowId;
        observation.witness = Promise.all([
          readScannerResumeWitness(),
          getFocusedScannerTab({ allowUnfocused: true })
        ])
          .then(async ([target, tab]) => {
            if (!target) return { result: 'missing' };
            if (!sameForeground(tab, target))
              return { result: 'foreground_changed' };
            let focus = 'focused';
            if (!tab.windowFocused) {
              const sinceBlur = lockedAt - target.blurredAt;
              if (sinceBlur >= 0 && sinceBlur <= LOCK_FOCUS_GRACE_MS) {
                focus = 'recent_blur';
              } else if (target.blurredAt !== undefined) {
                return { result: 'focus_lost', focus: 'blur_outside_grace' };
              } else {
                await waitForLockFocusLoss(observation);
                if (!observation.isCurrent())
                  return { result: 'foreground_changed' };
                if (!observation.lateLoss)
                  return { result: 'focus_lost', focus: 'blur_missing' };
                const current = await getFocusedScannerTab({
                  allowUnfocused: true
                });
                if (!sameForeground(current, target) || current.windowFocused)
                  return { result: 'foreground_changed' };
                focus = 'late_blur';
              }
            }
            if (!(await matchesLockedScanAnchor(target)))
              return { result: 'anchor_unavailable', focus };
            return { target, result: 'matched', focus };
          })
          .catch(() => ({ result: 'anchor_unavailable' }));
        forgetForeground();
        invalidateScannerChartRoute();
      } else if (state !== 'locked') cancelLockWitness();
      lastScannerIdleState = normalizeMachineIdleState(state);
      void updateScannerLockState(state, observation)
        .catch((error) => {
          console.warn('Could not update scanner lock state:', error);
        })
        .finally(() => {
          if (pendingLock === observation) pendingLock = null;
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
