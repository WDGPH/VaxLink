// Register each isolated copy on the shared chart once. The marker contains
// only public extension IDs. Read-only checks never claim the chart.
function registerPanoramaInstallation() {
  if (registeredChart || !isHandsFreeSupportedPage()) return;
  const chart = document.documentElement;
  if (!chart) return;
  registeredChart = chart;
  const ids = readPanoramaInstallations(chart);
  const id = chrome.runtime.id;
  if (!ids.includes(id)) {
    chart.setAttribute(CHART_INSTALLATIONS_ATTRIBUTE, [...ids, id].join(' '));
  }
}

function readPanoramaInstallations(chart) {
  return (chart.getAttribute(CHART_INSTALLATIONS_ATTRIBUTE) || '')
    .split(/\s+/)
    .filter(Boolean);
}

function panoramaEntryBlockReason() {
  const chart = document.documentElement;
  if (!chart || registeredChart !== chart) {
    return 'Refresh the chart to load VaxLink before filling.';
  }
  const ids = readPanoramaInstallations(chart);
  if (ids.some((id) => id !== chrome.runtime.id)) {
    return MULTIPLE_INSTALLATIONS_WARNING;
  }
  if (!ids.includes(chrome.runtime.id)) {
    return 'Refresh the chart to load VaxLink before filling.';
  }
  const isPackagedBuild =
    !!contentBuildAtLoad.fingerprint &&
    ['VaxLink', 'VaxLink Alpha'].includes(contentBuildAtLoad.name);
  if (!isPackagedBuild && location.hostname !== PANORAMA_TRAINING_HOST) {
    return 'VaxLink development copies fill training charts only.';
  }
  return '';
}

function warnPanoramaEntryBlocked(warning) {
  if (document.body) showVaxlinkToast({ _entryWarning: warning });
}

function watchPanoramaInstallations() {
  registerPanoramaInstallation();
  if (!registeredChart) return;
  const check = () => {
    const reason = panoramaEntryBlockReason();
    if (reason !== MULTIPLE_INSTALLATIONS_WARNING) return;
    cancelPanoramaAutofill();
    warnPanoramaEntryBlocked(reason);
  };
  check();
  new MutationObserver(check).observe(registeredChart, {
    attributes: true,
    attributeFilter: [CHART_INSTALLATIONS_ATTRIBUTE]
  });
}
