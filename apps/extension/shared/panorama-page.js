const MULTIPLE_PANORAMA_TABS_WARNING =
  'Multiple Panorama tabs are open. Close the extra tabs before scanning into a chart.';
const PANORAMA_TAB_IDS_KEY = 'vaxlink_panorama_tab_ids';
const PANORAMA_TAB_ROUTE_KEY = 'vaxlink_panorama_tab_route_v1';
const PANORAMA_CHART_HOSTS = [
  'panorama.prod.ehealthontario.ca',
  'www.panorama.prod.ehealthontario.ca',
  'trpanoramadhir.prod.ehealthontario.ca'
];

function isSupportedChartUrl(value) {
  try {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      PANORAMA_CHART_HOSTS.includes(url.hostname) &&
      /^\/(?:phsdsm\/)?ImmsWeb\/pages\/recordImms\//.test(url.pathname)
    );
  } catch {
    return false;
  }
}
