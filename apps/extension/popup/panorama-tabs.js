export function watchPopupPanoramaTabs(warning, isImmunizationMode) {
  if (!warning) return;
  warning.textContent = MULTIPLE_PANORAMA_TABS_WARNING;
  let multipleTabs = false;
  let updateReceived = false;
  const render = () => {
    warning.hidden = !multipleTabs || !isImmunizationMode();
  };
  const apply = (ids) => {
    multipleTabs = Array.isArray(ids) && ids.length > 1;
    render();
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session' || !(PANORAMA_TAB_IDS_KEY in changes)) return;
    updateReceived = true;
    apply(changes[PANORAMA_TAB_IDS_KEY].newValue);
  });
  void chrome.storage.session.get(PANORAMA_TAB_IDS_KEY).then(
    (stored) => {
      if (!updateReceived) apply(stored[PANORAMA_TAB_IDS_KEY]);
    },
    () => {}
  );
  return render;
}
