const nvcOrigin = 'https://nvc-cnv.canada.ca';
const healthCanadaOrigin = 'https://health-products.canada.ca';

export function monographProduct(row) {
  if (
    row.nvc_product_status !== 'resolved' ||
    !['matched', 'missing'].includes(row.nvc_lot_status) ||
    typeof row.din !== 'string' ||
    !/^\d{8}$/.test(row.din)
  )
    return null;

  // The resolver can identify one product shared by two tradename concepts.
  const codes = row.nvc_concept_code
    ? [row.nvc_concept_code]
    : row.nvc_candidate_codes;
  if (
    !Array.isArray(codes) ||
    !codes.length ||
    codes.length > 2 ||
    !codes.every((code) => typeof code === 'string' && /^\d{1,18}$/.test(code))
  )
    return null;
  return { din: row.din, codes };
}

async function readMonographLink(code, din) {
  const response = await fetch(`${nvcOrigin}/en/tradename/${code}`, {
    credentials: 'omit',
    redirect: 'error',
    signal: AbortSignal.timeout(10_000)
  });
  if (!response.ok) throw new Error('NVC tradename page unavailable');
  const template = document.createElement('template');
  template.innerHTML = await response.text();
  const links = template.content.querySelectorAll(
    `tr[id="hc-din-${din}"] a[href]`
  );
  const monographs = new Set();
  for (const link of links) {
    if (link.textContent.trim() !== 'Product Monograph') continue;
    let url;
    try {
      url = new URL(link.getAttribute('href'));
    } catch {
      continue;
    }
    if (
      url.origin === healthCanadaOrigin &&
      url.pathname === '/dpd-bdpp/info' &&
      !url.username &&
      !url.password &&
      /^\d+$/.test(url.searchParams.get('code') || '')
    ) {
      monographs.add(url.href);
    }
  }
  return monographs.size === 1 ? [...monographs][0] : null;
}

export async function openProductMonograph(product) {
  const links = await Promise.all(
    product.codes.map((code) => readMonographLink(code, product.din))
  );
  const [url] = links;
  if (!url || !links.every((link) => link === url)) return false;
  await chrome.tabs.create({ url });
  return true;
}
