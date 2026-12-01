setupMessageListener();
initHandsFreeScanner();
registerPanoramaInstallation();
function startChartDisplay() {
  if (isHandsFreeSupportedPage()) watchRepeatedGridAgents();
  watchPanoramaInstallations();
  initHud();
  monitorChartTabPresence();
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', startChartDisplay);
else startChartDisplay();
