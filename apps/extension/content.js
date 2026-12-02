setupMessageListener();
initHandsFreeScanner();
registerPanoramaInstallation();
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
