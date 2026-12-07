setupMessageListener();
initHandsFreeScanner();
registerPanoramaInstallation();
window.addEventListener('focus', refreshNoticeCountdowns);
window.addEventListener('blur', refreshNoticeCountdowns);
document.addEventListener('visibilitychange', refreshNoticeCountdowns);

function startChartDisplay() {
  if (isHandsFreeSupportedPage()) {
    watchRepeatedGridAgents();
    watchScannerCaptureWarning();
  }
  watchPanoramaInstallations();
  initHud();
  monitorChartTabPresence();
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', startChartDisplay);
else startChartDisplay();
