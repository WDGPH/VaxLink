import '../shared/monograph-product.js';

export const { bookIcon, monographProduct } =
  globalThis.VaxLinkMonographProduct;

const nvcOrigin = 'https://nvc-cnv.canada.ca';
const healthCanadaOrigin = 'https://health-products.canada.ca';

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

export async function findProductMonograph(product) {
  const links = await Promise.all(
    product.codes.map((code) => readMonographLink(code, product.din))
  );
  const [url] = links;
  return url && links.every((link) => link === url) ? url : null;
}

export async function openProductMonograph(product) {
  const url = await findProductMonograph(product);
  if (!url) return false;
  await chrome.tabs.create({ url });
  return true;
}
