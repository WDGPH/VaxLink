setupMessageListener();
initHandsFreeScanner();
registerPanoramaInstallation();
function startChartDisplay() {
  if (isHandsFreeSupportedPage()) watchRepeatedGridAgents();
  watchPanoramaInstallations();
  initHud();
}

if (document.readyState === 'loading')
  document.addEventListener('DOMContentLoaded', startChartDisplay);
else startChartDisplay();
