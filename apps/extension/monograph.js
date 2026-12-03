import { findProductMonograph } from './popup/product-monograph.js';

const { monographIdentifiers } = globalThis.VaxLinkMonographProduct;
const params = new URLSearchParams(location.search);
const product = monographIdentifiers(params.get('din'), params.getAll('code'));
const status = document.getElementById('monographStatus');

try {
  const url = product && (await findProductMonograph(product));
  if (url) location.replace(url);
  else
    status.textContent =
      'The National Vaccine Catalogue has no matching product monograph link for this vaccine.';
} catch {
  status.textContent =
    'Could not load the product monograph. Refresh this tab to try again.';
}
