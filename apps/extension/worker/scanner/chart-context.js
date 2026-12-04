const SCANNER_CHART_ROUTE_KEY = 'vaxlink_scanner_chart_route_v1';
let scannerChartRoute;

const SCANNER_CHART_RESPONSE_MS = 10000;

function tabMayBeSupportedChart(tab) {
  if (!tab || tab.id === undefined) return false;
  if (!tab.url) return true;
  return isSupportedChartUrl(tab.url);
}

async function getFocusedScannerTab({ allowUnfocused = false } = {}) {
  try {
    const window = await chrome.windows.getLastFocused({ populate: true });
    if ((!window.focused && !allowUnfocused) || window.state === 'minimized')
      return null;
    const tab = window.tabs?.find(
      (tab) => tab.active && tabMayBeSupportedChart(tab)
    );
    return allowUnfocused && tab
      ? { ...tab, windowFocused: window.focused }
      : tab || null;
  } catch (_) {
    return null;
  }
}

function isScannerChartRoute(route) {
  return (
    typeof route?.epoch === 'string' &&
    !!route.epoch &&
    Number.isSafeInteger(route.generation) &&
    route.generation >= 0
  );
}

function sameScannerChartRoute(route, current) {
  return (
    !!current &&
    route?.epoch === current.epoch &&
    route.generation === current.generation
  );
}

async function saveScannerChartRoute(route) {
  await chrome.storage.session.set({ [SCANNER_CHART_ROUTE_KEY]: route });
  return route;
}

function observeScannerChartRoute() {
  scannerChartRoute ??= chrome.storage.session
    .get(SCANNER_CHART_ROUTE_KEY)
    .then(({ [SCANNER_CHART_ROUTE_KEY]: route }) =>
      isScannerChartRoute(route)
        ? route
        : saveScannerChartRoute({ epoch: newWorkerId(), generation: 0 })
    )
    .catch(() => null);
  return scannerChartRoute;
}

function invalidateScannerChartRoute({ freshEpoch = false } = {}) {
  // Replace the snapshot immediately so an in-flight check cannot accept it.
  // Save changes in order so a replacement worker also sees the latest route.
  scannerChartRoute = observeScannerChartRoute()
    .then((route) =>
      saveScannerChartRoute(
        !freshEpoch && route && route.generation < Number.MAX_SAFE_INTEGER
          ? { epoch: route.epoch, generation: route.generation + 1 }
          : { epoch: newWorkerId(), generation: 0 }
      )
    )
    .catch(async () => {
      await chrome.storage.session
        .remove(SCANNER_CHART_ROUTE_KEY)
        .catch(() => {});
      return null;
    });
  return scannerChartRoute;
}

async function getActiveScannerChartRoute(tabId, route, windowId) {
  const snapshot = observeScannerChartRoute();
  const [idle, tab, current, destination] = await Promise.all([
    queryScannerIdleState(),
    getFocusedScannerTab(),
    snapshot,
    getExclusivePanoramaTab(tabId)
  ]);
  if (idle === 'unknown' || idle === 'unavailable')
    return {
      success: false,
      reason: idle === 'unavailable' ? 'lock_unavailable' : 'lock_unknown'
    };
  if (
    idle === 'locked' ||
    tab?.id !== tabId ||
    (windowId !== undefined && tab.windowId !== windowId)
  )
    return { success: false, reason: 'inactive_chart' };
  if (!destination.success) return destination;
  if (tab.windowId !== destination.tab.windowId)
    return { success: false, reason: 'panorama_changed' };
  if (!current) return { success: false, reason: 'route_unavailable' };
  if (
    snapshot !== scannerChartRoute ||
    (route !== undefined && !sameScannerChartRoute(route, current))
  )
    return { success: false, reason: 'route_changed' };
  return {
    success: true,
    scannerRoute: current,
    panoramaRoute: destination.panoramaRoute
  };
}

function matchesScannerChartBuild(build) {
  return (
    !!build &&
    ['version', 'versionName', 'name', 'fingerprint'].every(
      (key) => (build[key] || '') === (workstationBuildAtLoad[key] || '')
    )
  );
}

function getScannerDestinationContext(tabId) {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(null), 1000);
    chrome.tabs.sendMessage(
      tabId,
      { action: 'getPanoramaIntegration' },
      { frameId: 0 },
      (reply) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError || reply?.supported !== true)
          return resolve(null);
        const contextToken =
          typeof reply.contextToken === 'string' ? reply.contextToken : null;
        resolve({
          contextToken,
          focused: reply.focused,
          resumingGrid: reply.resumingGrid === true,
          ready: !!contextToken && reply.ready === true,
          stale: !matchesScannerChartBuild(reply.buildAtLoad),
          formContext: reply.formContext
        });
      }
    );
  });
}

function probeLockedScanAnchor(target) {
  return new Promise((resolve) => {
    const timer = setTimeout(
      () => resolve({ success: false, reason: 'anchor_timeout' }),
      1000
    );
    chrome.tabs.sendMessage(
      target.tabId,
      { action: 'getLockedScanAnchor' },
      { documentId: target.documentId },
      (reply) => {
        clearTimeout(timer);
        if (chrome.runtime.lastError || !reply)
          return resolve({ success: false, reason: 'anchor_unreachable' });
        if (!matchesScannerChartBuild(reply.buildAtLoad))
          return resolve({ success: false, reason: 'anchor_stale' });
        if (reply.anchor !== target.anchor || reply.kind !== target.kind)
          return resolve({ success: false, reason: 'anchor_changed' });
        if (reply.ready !== true)
          return resolve({
            success: false,
            reason: 'anchor_busy',
            anchor: reply
          });
        resolve({ success: true, anchor: reply });
      }
    );
  });
}

async function readLockedScanAnchor(target) {
  return (await probeLockedScanAnchor(target)).anchor ?? null;
}

async function matchesLockedScanAnchor(target) {
  return (await readLockedScanAnchor(target))?.ready === true;
}

function sendScanToTab(tabId, message) {
  return new Promise((resolve) => {
    // Resolve once. A late reply cannot replace an uncertain outcome.
    const timer = setTimeout(() => resolve(null), SCANNER_CHART_RESPONSE_MS);
    chrome.tabs.sendMessage(tabId, message, { frameId: 0 }, (response) => {
      clearTimeout(timer);
      resolve(chrome.runtime.lastError ? null : response);
    });
  });
}
