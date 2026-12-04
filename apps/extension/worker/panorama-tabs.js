const PANORAMA_CHART_ORIGINS = PANORAMA_CHART_HOSTS.map(
  (host) => `https://${host}/*`
);
let panoramaTabs;
let panoramaTabUpdate = Promise.resolve();
let panoramaTabChanges = 0;
let savedPanoramaTabChanges = 0;

function isApplicablePanoramaTab(tab) {
  return (
    Number.isInteger(tab?.id) &&
    (isSupportedChartUrl(tab.url) || isSupportedChartUrl(tab.pendingUrl))
  );
}

function panoramaTabAddress(url) {
  return isSupportedChartUrl(url) ? url.split('#', 1)[0] : undefined;
}

function updatePanoramaTabs() {
  const result = panoramaTabUpdate.then(async () => {
    const revision = panoramaTabChanges;
    const [stored, allTabs, granted] = await Promise.all([
      panoramaTabs
        ? null
        : chrome.storage.session.get([
            PANORAMA_TAB_IDS_KEY,
            PANORAMA_TAB_ROUTE_KEY
          ]),
      chrome.tabs.query({}).catch(() => null),
      chrome.permissions
        .contains({ origins: PANORAMA_CHART_ORIGINS })
        .catch(() => false)
    ]);
    const before = panoramaTabs?.ids ?? new Set(stored?.[PANORAMA_TAB_IDS_KEY]);
    const previous = panoramaTabs?.saved ?? stored?.[PANORAMA_TAB_ROUTE_KEY];
    const tabs = (allTabs || []).filter(isApplicablePanoramaTab);
    const ids = new Set(tabs.map(({ id }) => id));
    const addresses = new Map(
      tabs.map(({ id, url }) => [id, panoramaTabAddress(url)])
    );
    const access = granted && Array.isArray(allTabs);
    const idsChanged =
      ids.size !== before.size || [...before].some((id) => !ids.has(id));
    const validRoute = isScannerChartRoute(previous?.route);
    const eventChanged = revision !== savedPanoramaTabChanges;
    if (
      validRoute &&
      !eventChanged &&
      (idsChanged || access !== previous.access)
    )
      void invalidateScannerChartRoute();

    if (
      !validRoute ||
      eventChanged ||
      idsChanged ||
      access !== previous.access
    ) {
      const route =
        validRoute && previous.route.generation < Number.MAX_SAFE_INTEGER
          ? {
              epoch: previous.route.epoch,
              generation: previous.route.generation + 1
            }
          : { epoch: newWorkerId(), generation: 0 };
      const saved = { route, access };
      try {
        // Store only IDs and the route revision. Addresses stay in memory.
        await chrome.storage.session.set({
          [PANORAMA_TAB_IDS_KEY]: [...ids],
          [PANORAMA_TAB_ROUTE_KEY]: saved
        });
      } catch (error) {
        panoramaTabs = null;
        await chrome.storage.session
          .remove(PANORAMA_TAB_ROUTE_KEY)
          .catch(() => {});
        throw error;
      }
      panoramaTabs = { ids, saved, addresses };
      savedPanoramaTabChanges = revision;
    } else {
      panoramaTabs = { ids, saved: previous, addresses };
    }

    const multiple = ids.size > 1;
    if (multiple !== before.size > 1) {
      for (const id of ids) {
        chrome.tabs.sendMessage(
          id,
          { action: 'panoramaTabWarningChanged', multiple },
          { frameId: 0 },
          () => void chrome.runtime.lastError
        );
      }
    }
    return {
      multiple,
      tabs,
      access,
      revision,
      route: panoramaTabs.saved.route
    };
  });
  panoramaTabUpdate = result.catch(() => {});
  return result;
}

async function getExclusivePanoramaTab(tabId, expected) {
  try {
    const { access, tabs, revision, route } = await updatePanoramaTabs();
    if (!access) return { success: false, reason: 'panorama_access' };
    if (revision !== panoramaTabChanges)
      return { success: false, reason: 'panorama_changed' };
    if (tabs.length > 1) return { success: false, reason: 'panorama_multiple' };
    const [tab] = tabs;
    if (!tab) return { success: false, reason: 'panorama_missing' };
    if (
      (tabId !== undefined && tab.id !== tabId) ||
      tab.status === 'loading' ||
      (tab.pendingUrl && tab.pendingUrl !== tab.url) ||
      (expected !== undefined && !sameScannerChartRoute(expected, route))
    )
      return { success: false, reason: 'panorama_changed' };
    return { success: true, tab, panoramaRoute: route };
  } catch (_) {
    return { success: false, reason: 'panorama_access' };
  }
}

function reportPanoramaTabChange(id, tab, accessChanged = false) {
  const relevant =
    accessChanged || panoramaTabs?.ids.has(id) || isApplicablePanoramaTab(tab);
  if (relevant) {
    // Invalidate before any wait. A tab can open and close before the query.
    panoramaTabChanges += 1;
    void invalidateScannerChartRoute();
  }
  if (relevant || !panoramaTabs) void updatePanoramaTabs().catch(() => {});
}

function monitorPanoramaTabs() {
  chrome.tabs.onCreated.addListener((tab) =>
    reportPanoramaTabChange(tab.id, tab)
  );
  chrome.tabs.onRemoved.addListener((id) => {
    discardVerifiedTrayDeductionsForTab(id);
    reportPanoramaTabChange(id);
  });
  chrome.tabs.onUpdated.addListener((id, change, tab) => {
    const previousAddress = panoramaTabs?.addresses.get(id);
    if (
      (change.status === 'loading' &&
        (change.url === undefined ||
          (previousAddress &&
            previousAddress !== panoramaTabAddress(change.url)))) ||
      change.discarded
    ) {
      reportPanoramaTabChange(id, tab);
      return;
    }
    if (change.status !== 'complete' && change.url === undefined) return;
    // Chromium reports native fragment navigation as loading with a URL.
    // The chart verifies the document, form and expected detail transition.
    if (!panoramaTabs) void updatePanoramaTabs().catch(() => {});
    else if (panoramaTabs.ids.has(id) !== isApplicablePanoramaTab(tab))
      reportPanoramaTabChange(id, tab);
  });
  chrome.tabs.onReplaced.addListener((addedId, removedId) => {
    discardVerifiedTrayDeductionsForTab(removedId);
    reportPanoramaTabChange(removedId);
    void chrome.tabs.get(addedId).then(
      (tab) => reportPanoramaTabChange(addedId, tab),
      () => {}
    );
  });
  chrome.tabs.onDetached.addListener((id) => reportPanoramaTabChange(id));
  chrome.tabs.onAttached.addListener((id) => reportPanoramaTabChange(id));
  for (const event of [
    chrome.permissions.onAdded,
    chrome.permissions.onRemoved
  ])
    event.addListener(() =>
      reportPanoramaTabChange(undefined, undefined, true)
    );
  void updatePanoramaTabs().catch(() => {});
}

function handlePanoramaTabMessage(request, sender, sendResponse) {
  if (request.action !== 'getPanoramaTabWarning') return;
  if (Object.keys(request).length !== 1 || !isChartMessageSender(sender))
    return false;
  return sendAsyncReply(
    sendResponse,
    updatePanoramaTabs().then(({ multiple }) => ({ multiple }))
  );
}
