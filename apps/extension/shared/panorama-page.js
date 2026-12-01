const MULTIPLE_PANORAMA_TABS_WARNING =
  'Multiple Panorama tabs are open. Select the chart you intend to fill before scanning.';
const PANORAMA_TAB_IDS_KEY = 'vaxlink_panorama_tab_ids';

function isSupportedChartUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      [
        'panorama.prod.ehealthontario.ca',
        'www.panorama.prod.ehealthontario.ca',
        'trpanoramadhir.prod.ehealthontario.ca'
      ].includes(url.hostname) &&
      /^\/(?:phsdsm\/)?ImmsWeb\/pages\/recordImms\//.test(url.pathname)
    );
  } catch {
    return false;
  }
}
