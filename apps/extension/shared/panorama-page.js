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
