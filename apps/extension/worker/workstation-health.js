const workstationBuildAtLoad = (() => {
  const manifest = chrome.runtime.getManifest();
  return {
    version: manifest.version || '',
    versionName: manifest.version_name || '',
    name: manifest.name || '',
    fingerprint: globalThis.VAXLINK_BUILD_ID || null
  };
})();

async function getWorkstationHealth(tabId) {
  const result = {
    success: true,
    skippedDoseArchiveVersion: 1,
    scanner: { state: 'unknown', captureSource: 'unknown', lastCaptureAt: '' },
    nvc: { state: 'unknown' },
    chart: { state: 'unknown' }
  };
  try {
    const scanner = await readScannerStatus();
    result.scanner = {
      state: !scanner.status.profileId
        ? 'unconfigured'
        : scanner.source !== 'live'
          ? 'unknown'
          : scanner.status.state === SCANNER_STATUS_STATES.CONNECTED
            ? 'connected'
            : 'disconnected',
      captureSource:
        scanner.status.lastCaptureAt || scanner.status.lastKnownCaptureAt
          ? scanner.captureSource
          : 'none',
      lastCaptureAt:
        scanner.source === 'live' && scanner.status.lastCaptureAt
          ? scanner.status.lastCaptureAt
          : scanner.status.lastKnownCaptureAt || ''
    };
  } catch (_) {
    /* Leave the category unknown. */
  }
  try {
    const nvc = await getNVCUpdateStatus();
    const age = Date.now() - Date.parse(nvc.lastCheckAt || '');
    result.nvc.state = !nvc.usable
      ? 'unavailable'
      : nvc.freshnessDegraded ||
          !Number.isFinite(age) ||
          age < 0 ||
          age > 24 * 60 * 60 * 1000
        ? 'degraded'
        : 'ready';
  } catch (_) {
    /* Leave the category unknown. */
  }
  try {
    if (!Number.isSafeInteger(tabId) || tabId < 0) return result;
    const tab = (await queryTabs({})).find((item) => item.id === tabId);
    if (!tab || (tab.url && !isSupportedChartUrl(tab.url))) {
      result.chart.state = 'missing';
      return result;
    }
    const reply = await new Promise((resolve) => {
      const timer = setTimeout(() => resolve({ unknown: true }), 1000);
      chrome.tabs.sendMessage(
        tabId,
        { action: 'getPanoramaIntegration' },
        { frameId: 0 },
        (response) => {
          clearTimeout(timer);
          const error = chrome.runtime.lastError;
          resolve(
            error
              ? /Receiving end does not exist/i.test(error.message || '')
                ? { supported: false }
                : { unknown: true }
              : response || { unknown: true }
          );
        }
      );
    });
    if (reply.unknown) result.chart.state = 'unknown';
    else if (!reply.supported) result.chart.state = 'missing';
    else if (!reply.buildAtLoad) result.chart.state = 'unknown';
    else if (
      ['version', 'versionName', 'name'].some(
        (key) =>
          reply.buildAtLoad[key] &&
          reply.buildAtLoad[key] !== workstationBuildAtLoad[key]
      ) ||
      (workstationBuildAtLoad.fingerprint &&
        reply.buildAtLoad.fingerprint &&
        reply.buildAtLoad.fingerprint !== workstationBuildAtLoad.fingerprint)
    )
      result.chart.state = 'stale';
    // Unpacked source can change without a version change. Only fingerprints
    // can establish that the page and running extension use the same files.
    else if (
      ['version', 'versionName', 'name'].some(
        (key) => !reply.buildAtLoad[key]
      ) ||
      !workstationBuildAtLoad.fingerprint ||
      !reply.buildAtLoad.fingerprint
    )
      result.chart.state = 'unknown';
    else
      result.chart.state =
        reply.ready === true &&
        reply.initialized?.listener === true &&
        reply.initialized?.settings === true
          ? 'ready'
          : 'not_ready';
  } catch (_) {
    /* Leave the category unknown. */
  }
  return result;
}

function handleWorkstationHealthMessage(request, sender, sendResponse) {
  if (request.action === 'getWorkstationHealth') {
    getWorkstationHealth(request.tabId)
      .then(sendResponse)
      .catch(() => sendResponse({ success: false }));
    return true;
  }
}
