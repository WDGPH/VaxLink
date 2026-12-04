export function watchPopupPanoramaTabs(warning, isImmunizationMode) {
  if (!warning) return;
  let multipleTabs;
  let accessBlocked;
  const render = () => {
    warning.textContent = accessBlocked
      ? 'Allow VaxLink site access for Panorama in Chrome to scan into a chart.'
      : MULTIPLE_PANORAMA_TABS_WARNING;
    warning.hidden = (!accessBlocked && !multipleTabs) || !isImmunizationMode();
  };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'session') return;
    if (changes[PANORAMA_TAB_IDS_KEY])
      multipleTabs = changes[PANORAMA_TAB_IDS_KEY].newValue?.length > 1;
    if (changes[PANORAMA_TAB_ROUTE_KEY])
      accessBlocked =
        changes[PANORAMA_TAB_ROUTE_KEY].newValue?.access === false;
    if (changes[PANORAMA_TAB_IDS_KEY] || changes[PANORAMA_TAB_ROUTE_KEY])
      render();
  });
  void chrome.storage.session
    .get([PANORAMA_TAB_IDS_KEY, PANORAMA_TAB_ROUTE_KEY])
    .then(
      (stored) => {
        multipleTabs ??= stored[PANORAMA_TAB_IDS_KEY]?.length > 1;
        accessBlocked ??= stored[PANORAMA_TAB_ROUTE_KEY]?.access === false;
        render();
      },
      () => {}
    );
  return render;
}
