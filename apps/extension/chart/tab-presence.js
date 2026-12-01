let multiplePanoramaTabs = false;
let panoramaTabNoticeDismissed = false;
let panoramaTabWarningRevision = 0;

function applyPanoramaTabWarning(multiple) {
  if (typeof multiple !== 'boolean') return;
  multiplePanoramaTabs = multiple;
  if (!multiple) panoramaTabNoticeDismissed = false;
  updatePanoramaTabNotice();
}

function updatePanoramaTabNotice() {
  if (
    !multiplePanoramaTabs ||
    panoramaTabNoticeDismissed ||
    activeWorkflowMode !== 'immunization' ||
    !document.body ||
    !isHandsFreeSupportedPage()
  ) {
    toastPanoramaTabSlot?.replaceChildren();
    return;
  }
  ensureToastHost();
  if (toastPanoramaTabSlot.firstElementChild) return;

  const notice = document.createElement('div');
  notice.className = 'vl-toast expiring persistent show';
  notice.setAttribute('data-panorama-tab-warning', '');
  notice.setAttribute('data-vl-notice', 'multiple_panorama_tabs');
  const detail = document.createElement('div');
  detail.setAttribute('role', 'status');
  detail.textContent = MULTIPLE_PANORAMA_TABS_WARNING;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'vl-toast-dismiss';
  button.textContent = 'Dismiss';
  button.addEventListener('click', () => {
    panoramaTabNoticeDismissed = true;
    notice.remove();
  });
  notice.append(detail, button);
  toastPanoramaTabSlot.appendChild(notice);
}

function monitorChartTabPresence() {
  if (!isHandsFreeSupportedPage()) return;
  let supported = true;
  const reportTab = async () => {
    supported = isHandsFreeSupportedPage();
    const revision = ++panoramaTabWarningRevision;
    updatePanoramaTabNotice();
    try {
      const result = await chrome.runtime.sendMessage({
        action: 'getPanoramaTabWarning'
      });
      if (revision === panoramaTabWarningRevision)
        applyPanoramaTabWarning(result?.multiple);
    } catch (_) {
      // This chart can outlive the extension that injected the script.
    }
  };
  void reportTab();
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) void reportTab();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void reportTab();
  });
  window.navigation?.addEventListener('currententrychange', () => {
    if (supported !== isHandsFreeSupportedPage()) void reportTab();
  });
}

function handleChartTabMessage(request, sender, sendResponse) {
  if (request.action === 'isSupportedPanoramaTab') {
    if (isScannerWorkerSender(sender))
      sendResponse({ supported: isHandsFreeSupportedPage() });
    return false;
  }
  if (request.action === 'panoramaTabWarningChanged') {
    if (isScannerWorkerSender(sender)) {
      panoramaTabWarningRevision += 1;
      applyPanoramaTabWarning(request.multiple);
    }
    return false;
  }
}
