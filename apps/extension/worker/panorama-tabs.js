let panoramaTabIds;
let panoramaTabUpdate = Promise.resolve();

function updatePanoramaTabs(update) {
  const result = panoramaTabUpdate.then(async () => {
    if (!panoramaTabIds) {
      const stored = await chrome.storage.session.get(PANORAMA_TAB_IDS_KEY);
      panoramaTabIds = new Set(stored[PANORAMA_TAB_IDS_KEY]);
    }
    const before = panoramaTabIds;
    const wasMultiple = before.size > 1;
    const after = new Set(before);
    await update?.(after);
    const multiple = after.size > 1;
    if (
      before.size !== after.size ||
      [...before].some((id) => !after.has(id))
    ) {
      // Tab IDs survive a worker restart. Chart URLs and form state stay out
      // of the registry, and the browser clears it at the end of the session.
      await chrome.storage.session.set({
        [PANORAMA_TAB_IDS_KEY]: [...after]
      });
      panoramaTabIds = after;
    }
    if (multiple !== wasMultiple) {
      const notice = { action: 'panoramaTabWarningChanged', multiple };
      for (const id of after) {
        chrome.tabs.sendMessage(
          id,
          notice,
          { frameId: 0 },
          () => void chrome.runtime.lastError
        );
      }
    }
    return { multiple };
  });
  panoramaTabUpdate = result.catch(() => {});
  return result;
}

function tabHasPanoramaContent(tabId) {
  return new Promise((resolve) => {
    const timeout = setTimeout(() => resolve(null), 1000);
    chrome.tabs.sendMessage(
      tabId,
      { action: 'isSupportedPanoramaTab' },
      { frameId: 0 },
      (reply) => {
        clearTimeout(timeout);
        // A background tab can be frozen. Keep its last known state until
        // Chrome reports a navigation or the content script reports again.
        const error = chrome.runtime.lastError?.message;
        resolve(
          error && !/Receiving end does not exist|No tab with id/i.test(error)
            ? null
            : reply?.supported === true
        );
      }
    );
  });
}

async function refreshSupportedPanoramaTab(ids, id) {
  const supported = await tabHasPanoramaContent(id);
  if (supported === true) ids.add(id);
  if (supported === false && ids.has(id)) {
    // Let the close or replacement event handle a missing tab. A loading or
    // discarded document may temporarily have no content script to answer.
    const tab = await chrome.tabs.get(id).catch(() => null);
    if (tab?.status === 'complete' && !tab.discarded) ids.delete(id);
  }
}

function monitorPanoramaTabs() {
  chrome.tabs.onRemoved.addListener((id) => {
    discardVerifiedTrayDeductionsForTab(id);
    void updatePanoramaTabs((ids) => ids.delete(id));
  });
  chrome.tabs.onUpdated?.addListener((id, change, tab) => {
    if (change.status !== 'complete' || tab?.discarded) return;
    void updatePanoramaTabs(async (ids) => {
      // With the existing permissions Chrome hides non-extension tab URLs.
      // Probe only the previously registered tab whose navigation finished.
      if (ids.has(id)) await refreshSupportedPanoramaTab(ids, id);
    });
  });
  chrome.tabs.onReplaced?.addListener((addedId, removedId) => {
    discardVerifiedTrayDeductionsForTab(removedId);
    void updatePanoramaTabs(async (ids) => {
      if (!ids.delete(removedId)) return;
      // Discarding swaps the tab ID without changing the page it points to.
      const replacement = await chrome.tabs.get(addedId).catch(() => null);
      if (
        replacement?.discarded ||
        (await tabHasPanoramaContent(addedId)) === true
      )
        ids.add(addedId);
    });
  });
}

function handlePanoramaTabMessage(request, sender, sendResponse) {
  if (request.action !== 'getPanoramaTabWarning') return;
  if (Object.keys(request).length !== 1) return false;
  if (
    sender.id !== chrome.runtime.id ||
    sender.frameId !== 0 ||
    !Number.isInteger(sender.tab?.id) ||
    (sender.documentLifecycle && sender.documentLifecycle !== 'active')
  )
    return false;
  const id = sender.tab.id;
  return sendAsyncReply(
    sendResponse,
    updatePanoramaTabs(async (ids) => {
      // A closed or replaced chart can have a message already in flight.
      if (ids.has(id) || isChartMessageSender(sender))
        await refreshSupportedPanoramaTab(ids, id);
    })
  );
}
