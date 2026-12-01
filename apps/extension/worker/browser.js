const {
  WORKFLOW_MODE_KEY,
  SINGLE_SCAN_AUTOFILL_KEY,
  GRID_SCAN_AUTOFILL_KEY,
  GRID_DETAIL_AUTOFILL_KEY,
  normalizeWorkflowMode
} = globalThis.VaxLinkWorkflow;

function getStorage(keys) {
  const read = () =>
    new Promise((resolve, reject) =>
      chrome.storage.local.get(keys, (stored) => {
        if (chrome.runtime.lastError)
          reject(new Error(chrome.runtime.lastError.message));
        else resolve(stored);
      })
    );
  return storageUpgrade ? storageUpgrade.then(read) : read();
}

function setStorage(values) {
  const write = () =>
    new Promise((resolve, reject) =>
      chrome.storage.local.set(values, () => {
        const error = chrome.runtime.lastError;
        if (error) reject(new Error(error.message));
        else resolve();
      })
    );
  return storageUpgrade ? storageUpgrade.then(write) : write();
}

function queryTabs(queryInfo) {
  return new Promise((resolve) => {
    chrome.tabs.query(queryInfo, (tabs) => {
      if (chrome.runtime.lastError) {
        resolve([]);
        return;
      }
      resolve(Array.isArray(tabs) ? tabs : []);
    });
  });
}

function newWorkerId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function isChartMessageSender(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.frameId === 0 &&
    Number.isInteger(sender.tab?.id) &&
    isSupportedChartUrl(sender.url) &&
    (!sender.tab.url || isSupportedChartUrl(sender.tab.url))
  );
}

function isPopupMessageSender(sender) {
  return (
    sender.id === chrome.runtime.id &&
    sender.url === chrome.runtime.getURL('popup.html')
  );
}
