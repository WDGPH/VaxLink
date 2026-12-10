const WAITING_GRID_KEY = 'vaxlink_waiting_grid_v1';
let waitingGrid;
const undispatchedGridScans = new Set();

function readWaitingGrid() {
  waitingGrid ??= chrome.storage.session
    .get(WAITING_GRID_KEY)
    .then((values) => values[WAITING_GRID_KEY] ?? null)
    .catch(() => null);
  return waitingGrid;
}

function sameWaitingGrid(grid, target, pauseAnchor, panoramaRoute) {
  return (
    grid &&
    grid.anchor === target.anchor &&
    grid.pauseAnchor === pauseAnchor &&
    grid.tabId === target.tabId &&
    grid.windowId === target.windowId &&
    grid.documentId === target.documentId &&
    sameScannerChartRoute(grid.panoramaRoute, panoramaRoute)
  );
}

function rememberWaitingGrid(
  target,
  pauseAnchor,
  panoramaRoute,
  current = () => true
) {
  waitingGrid = readWaitingGrid()
    .then(async (previous) => {
      if (!current()) return previous;
      if (sameWaitingGrid(previous, target, pauseAnchor, panoramaRoute))
        return previous;
      if (!pauseAnchor && !previous) return null;
      // A new row or a second Panorama tab ends the old offer, even if staff return.
      const next = pauseAnchor && {
        ...target,
        pauseAnchor,
        panoramaRoute,
        id: newWorkerId()
      };
      await chrome.storage.session.set({ [WAITING_GRID_KEY]: next || null });
      return next || null;
    })
    .catch(async () => {
      await chrome.storage.session.remove(WAITING_GRID_KEY).catch(() => {});
      return null;
    });
  return waitingGrid;
}

function forgetWaitingGrid() {
  return rememberWaitingGrid({}, null, null);
}

// Read the destination at receipt. A later lookup must not move a saved scan to
// a grid that became eligible while the lookup was running.
async function gridWaitingAtReceipt(witness, chartAtReceipt, workflow, lock) {
  const grid = await witness;
  if (!grid) return null;
  const [chart, mode, { idleState, lockSession }] = await Promise.all([
    chartAtReceipt,
    workflow,
    lock
  ]);
  if (
    mode !== 'immunization' ||
    chart.preferences[GRID_SCAN_AUTOFILL_KEY] === false ||
    !['active', 'idle', 'locked'].includes(idleState)
  )
    return null;
  const [exclusive, settings] = await Promise.all([
    getExclusivePanoramaTab(grid.tabId, grid.panoramaRoute),
    getStorage([MULTIPLE_INJECT_QUEUE_KEY])
  ]);
  if (!exclusive.success || exclusive.tab.windowId !== grid.windowId)
    return null;
  if (
    chart.destination?.id === grid.tabId &&
    chart.chart?.ready &&
    chart.chart.formContext?.ready &&
    chart.chart.formContext.kind !== 'multiple_grid'
  )
    return null;
  const waiting = (settings[MULTIPLE_INJECT_QUEUE_KEY] || []).some(
    (row) =>
      row?.grid_pause?.id === grid.id &&
      eligibleResumeDose(row) &&
      isRecentTrayScan(row) &&
      (!row.grid_pause.dispatch ||
        (lockSession && undispatchedGridScans.has(row.id)))
  );
  if (lockSession) {
    // Only an earlier, untouched manual dose puts this lock capture behind Resume.
    if (
      !waiting ||
      (lockSession.resumeTarget &&
        !sameResumeTarget(grid, lockSession.resumeTarget))
    )
      return null;
  } else if (
    chart.destination?.id === grid.tabId &&
    !waiting &&
    chart.chart?.focused !== false &&
    !chart.chart?.resumingGrid
  ) {
    if (
      !chart.chart?.ready ||
      chart.chart.stale ||
      !chart.chart.formContext?.ready ||
      chart.chart.formContext.kind !== 'multiple_grid'
    )
      return null;
    return { grid, dispatch: true };
  }
  return { grid, dispatch: false };
}

async function holdUndispatchedScan(id, grid, onlyBehindEarlier = false) {
  // Only this receipt can promote its row, and only before sending a fill.
  // Use, a quantity edit, or a transfer removes the original association.
  return queueTrayWrite(async () => {
    const stored = await getStorage([MULTIPLE_INJECT_QUEUE_KEY]);
    const rows = stored[MULTIPLE_INJECT_QUEUE_KEY] || [];
    const row = rows.find((item) => item.id === id);
    if (row?.grid_pause?.id !== grid.id || !row.grid_pause.dispatch)
      return true;
    if (
      onlyBehindEarlier &&
      !eligibleResumeScans(rows, grid.id, true).some(
        (earlier) => earlier.grid_pause.order < row.grid_pause.order
      )
    )
      return false;
    delete row.grid_pause.dispatch;
    await setStorage({ [MULTIPLE_INJECT_QUEUE_KEY]: rows });
    recordTrayMutation(
      MULTIPLE_INJECT_QUEUE_KEY,
      'add',
      'scanner',
      'waiting_grid',
      id
    );
    return true;
  });
}
