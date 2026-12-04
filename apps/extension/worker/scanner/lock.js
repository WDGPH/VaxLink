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
// Chromium checks for system lock once per second. Allow briefly reordered
// focus events without treating an old app switch as part of this lock.
const LOCK_FOCUS_GRACE_MS = 1500;
const LOCK_FOCUS_EVENT_WAIT_MS = 250;
let scannerResumeWitness;
let scannerForegroundChanges = 0;
let interruptedScannerLockId;
let changedGridResumeSessionId;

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

function clearChangedGridResumeTarget(windowId, tabId) {
  // No Focus and a return to the original window are normal during unlock.
  // Selecting a different Chrome destination retires the stored grid target.
  void withScannerLockSession(async (session) => {
    const target = session?.resumeTarget;
    if (target?.kind !== 'multiple_grid') return;
    const changed =
      tabId === undefined
        ? windowId !== target.windowId
        : windowId === target.windowId && tabId !== target.tabId;
    if (!changed) return;
    changedGridResumeSessionId = session.id;
    try {
      await setStorage({
        [SCANNER_LOCK_SESSION_KEY]: {
          ...session,
          resumeTarget: null,
          resumeDestinationChanged: true
        }
      });
    } catch {
      // A replacement worker could otherwise reload the stale target. The
      // captured doses live in the tray and can still be used there.
      await chrome.storage.local.remove(SCANNER_LOCK_SESSION_KEY);
    }
  }).catch(() => {});
}

function readScannerResumeWitness() {
  scannerResumeWitness ??= chrome.storage.session
    .get(SCANNER_RESUME_WITNESS_KEY)
    .then((stored) => stored[SCANNER_RESUME_WITNESS_KEY])
    .catch(() => null);
  return scannerResumeWitness;
}

function saveScannerResumeWitness(witness, blurredAt, current = () => true) {
  scannerResumeWitness = readScannerResumeWitness()
    .then(async (previous) => {
      if (!current()) return previous;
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

async function clearScannerLockActivity() {
  // Invalidate offers started before the reset and wait for earlier writes.
  scannerForegroundChanges++;
  const witness = readScannerResumeWitness().then(async () => {
    await chrome.storage.session.remove(SCANNER_RESUME_WITNESS_KEY);
    return null;
  });
  scannerResumeWitness = witness.catch(() => null);
  await Promise.all([
    witness,
    forgetWaitingGrid(),
    withScannerLockSession(() =>
      chrome.storage.local.remove([
        SCANNER_LOCK_STATE_KEY,
        SCANNER_LOCK_SESSION_KEY
      ])
    )
  ]);
  interruptedScannerLockId = undefined;
  changedGridResumeSessionId = undefined;
  resumeActivity.clear();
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
  const target =
    candidate && isScannerLockWitnessCurrent(observation, candidate)
      ? candidate
      : null;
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

function chartBlurNearLock(anchor, lockedAt) {
  return (
    Number.isFinite(anchor.blurredAt) &&
    anchor.blurredAt >= lockedAt - LOCK_FOCUS_GRACE_MS &&
    anchor.blurredAt <= lockedAt + LOCK_FOCUS_EVENT_WAIT_MS
  );
}

function isScannerLockWitnessCurrent(observation, target) {
  return (
    observation.isCurrent() &&
    (observation.focusedWindowId === undefined ||
      (target.kind === 'multiple_grid' &&
        observation.focusedWindowId === target.windowId))
  );
}

async function observeScannerLockWitness(observation, lockedAt) {
  const [target, tab] = await Promise.all([
    readScannerResumeWitness(),
    getFocusedScannerTab({ allowUnfocused: true })
  ]);
  if (!target) return { result: 'missing' };
  const sameForeground = (current) =>
    isScannerLockWitnessCurrent(observation, target) &&
    current?.id === target.tabId &&
    current.windowId === target.windowId;
  if (!sameForeground(tab)) return { result: 'foreground_changed' };

  const anchor = await readLockedScanAnchor(target);
  if (!sameForeground(tab)) return { result: 'foreground_changed' };
  if (!anchor) return { result: 'anchor_unavailable' };
  // The same selected Multiple grid can wait for foreground to be verified
  // after unlock. Its exact document and form are checked again before use.
  if (target.kind === 'multiple_grid')
    return anchor.ready === true
      ? { target, result: 'matched', focus: 'same_selected_grid' }
      : { result: 'anchor_unavailable' };

  const outsideGrace = { result: 'focus_lost', focus: 'blur_outside_grace' };
  const oldChartBlur = (anchor) =>
    Number.isFinite(anchor.blurredAt) &&
    anchor.blurredAt < lockedAt - LOCK_FOCUS_GRACE_MS;
  const sinceBlur = lockedAt - target.blurredAt;
  // A Single form still needs evidence that its blur happened around lock.
  if (
    oldChartBlur(anchor) ||
    (target.blurredAt !== undefined &&
      !(sinceBlur >= 0 && sinceBlur <= LOCK_FOCUS_GRACE_MS))
  )
    return outsideGrace;

  let focus;
  if (tab.windowFocused) focus = 'focused';
  else if (anchor.focused === true && performance.now() <= observation.until)
    focus = 'chart_focused';
  else if (chartBlurNearLock(anchor, lockedAt)) focus = 'chart_blur';
  else if (target.blurredAt !== undefined) focus = 'recent_blur';
  if (focus) return { target, result: 'matched', focus };

  // Windows can report the lock before Chrome or the document reports blur.
  // Check the same selected document once more within the existing boundary.
  await waitForLockFocusLoss(observation);
  if (!isScannerLockWitnessCurrent(observation, target))
    return { result: 'foreground_changed' };
  const [current, newAnchor] = await Promise.all([
    getFocusedScannerTab({ allowUnfocused: true }),
    readLockedScanAnchor(target)
  ]);
  if (!sameForeground(current) || current.windowFocused)
    return { result: 'foreground_changed' };
  if (!newAnchor) return { result: 'anchor_unavailable' };
  if (oldChartBlur(newAnchor)) return outsideGrace;
  if (newAnchor.focused === true) return { result: 'foreground_changed' };
  if (chartBlurNearLock(newAnchor, lockedAt)) focus = 'chart_blur';
  else if (observation.lateLoss) focus = 'late_blur';
  if (focus) return { target, result: 'matched', focus };
  return newAnchor.blurredAt === undefined
    ? { result: 'focus_lost', focus: 'blur_missing' }
    : outsideGrace;
}

let pendingScannerLockWitness;

function cancelScannerLockWitness() {
  pendingScannerLockWitness?.wake?.();
  pendingScannerLockWitness = null;
}

function forgetScannerForeground() {
  scannerForegroundChanges++;
  void saveScannerResumeWitness(null);
}

function handleScannerIdleStateChanged(state) {
  let observation;
  if (state === 'locked' && lastScannerIdleState !== 'locked') {
    const lockedAt = Date.now();
    observation = {
      until: performance.now() + LOCK_FOCUS_EVENT_WAIT_MS,
      isCurrent: () => pendingScannerLockWitness === observation
    };
    pendingScannerLockWitness = observation;
    observation.witness = observeScannerLockWitness(
      observation,
      lockedAt
    ).catch(() => ({ result: 'anchor_unavailable' }));
    forgetScannerForeground();
    invalidateScannerChartRoute();
  } else if (state !== 'locked') cancelScannerLockWitness();
  lastScannerIdleState = normalizeMachineIdleState(state);
  void updateScannerLockState(state, observation)
    .catch((error) => {
      console.warn('Could not update scanner lock state:', error);
    })
    .finally(() => {
      if (pendingScannerLockWitness === observation)
        pendingScannerLockWitness = null;
    });
}

function initializeScannerLockMonitoring() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === 'local' &&
      (changes[WORKFLOW_MODE_KEY] ||
        changes[GRID_SCAN_AUTOFILL_KEY]?.newValue === false)
    )
      void forgetWaitingGrid();
  });
  chrome.tabs.onActivated?.addListener(({ windowId, tabId }) => {
    cancelScannerLockWitness();
    forgetScannerForeground();
    invalidateScannerChartRoute();
    clearChangedGridResumeTarget(windowId, tabId);
  });
  chrome.windows?.onFocusChanged?.addListener((windowId) => {
    // The focus loss caused by locking can arrive on either side of the
    // idle event. A switch to a tab or window cannot supply that evidence.
    if (windowId >= 0) {
      const observation = pendingScannerLockWitness;
      if (observation) {
        if (
          observation.focusedWindowId !== undefined &&
          observation.focusedWindowId !== windowId
        )
          cancelScannerLockWitness();
        else {
          observation.focusedWindowId = windowId;
          observation.wake?.();
        }
      }
      forgetScannerForeground();
      clearChangedGridResumeTarget(windowId);
    } else {
      scannerForegroundChanges++;
      void saveScannerResumeWitness(null, Date.now());
      if (
        pendingScannerLockWitness &&
        performance.now() <= pendingScannerLockWitness.until
      ) {
        pendingScannerLockWitness.lateLoss = true;
        pendingScannerLockWitness.wake?.();
      }
    }
    invalidateScannerChartRoute();
  });
  chrome.idle?.onStateChanged?.addListener(handleScannerIdleStateChanged);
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
