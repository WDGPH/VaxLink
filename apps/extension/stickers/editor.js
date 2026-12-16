import { drawSticker, layouts, sheetPositions, stickerData } from './sheet.js';
import { stickerPdf } from './pdf.js';

const el = (id) => document.getElementById(id);
const productOnly = () => el('mode').value === 'product';
let sheet,
  searchVersion = 0,
  selected,
  preflight;

function bindNotice(statusId, buttonId, focusId) {
  const status = el(statusId);
  const close = el(buttonId);
  const show = (message, dismissible = Boolean(message)) => {
    status.textContent = message;
    close.hidden = !dismissible;
  };
  close.addEventListener('click', () => {
    show('');
    el(focusId).focus();
  });
  return show;
}

const showSearchNotice = bindNotice(
  'matches',
  'dismissSearchNoticeBtn',
  'query'
);
const showSaveNotice = bindNotice('saveNotice', 'dismissSaveNoticeBtn', 'save');

function packageLabel(choice) {
  return [
    choice.gtin,
    choice.source === 'correction' && 'WDGPH review',
    choice.description,
    choice.packageLevel && 'Package level ' + choice.packageLevel
  ]
    .filter(Boolean)
    .join(' · ');
}

function showPackages() {
  const forCurrentBatch = productOnly()
    ? !selected?.lot
    : selected?.lot === el('lot').value;
  const choices = forCurrentBatch ? selected?.packages || [] : [];
  const input = el('package');
  el('packages').hidden = !choices.length;
  input.replaceChildren(new Option('Choose a package GTIN', ''));
  for (const choice of choices)
    input.add(new Option(packageLabel(choice), choice.gtin));
  input.value = choices.some(({ gtin }) => gtin === el('gtin').value.trim())
    ? el('gtin').value.trim()
    : '';
  return choices.length > 1 && !el('gtin').value.trim();
}

function checkPayload(data) {
  const selection = selected && { code: selected.code, din: selected.din };
  const key = JSON.stringify([data.payload, selection]);
  if (preflight?.key !== key) {
    const pending = { key };
    preflight = pending;
    chrome.runtime
      .sendMessage({
        action: 'preflightSticker',
        payload: data.payload,
        selected: selection
      })
      .catch(() => null)
      .then((result) => {
        if (preflight !== pending) return;
        pending.result = result?.productStatus
          ? result
          : {
              productStatus: 'unavailable',
              lotStatus: 'unavailable'
            };
        refresh();
      });
  }
  if (!preflight.result) {
    el('manual').disabled = true;
    return { message: 'Checking this barcode against the catalogue…' };
  }
  const {
    productStatus,
    lotStatus,
    localLotNotice,
    identity,
    name,
    compatibleExpiry,
    unverifiedGtin
  } = preflight.result;
  const product = {
    resolved: 'Product identified as ' + name + '.',
    ambiguous: 'The barcode could refer to more than one vaccine presentation.',
    unidentified:
      'The catalogue could not identify the product from this barcode.',
    unavailable: 'Catalogue verification is unavailable.'
  }[productStatus];
  const lot = productOnly()
    ? ''
    : {
        matched: 'Catalogue lot matched.',
        missing: localLotNotice || 'Printed lot is missing from the catalogue.',
        ambiguous:
          'More than one catalogue record could match the printed lot.',
        conflict: 'The barcode product and the printed lot disagree.'
      }[lotStatus];
  const expiry = compatibleExpiry?.slice(0, 10);
  const mismatch = identity === 'mismatch';
  const mismatchMessage = mismatch
    ? 'The barcode identifies a different product from the selected presentation.'
    : selected && productStatus === 'resolved' && identity === 'unverified'
      ? 'The barcode does not verify the selected DIN.'
      : '';
  const contradiction = mismatch || lotStatus === 'conflict';
  el('manual').disabled = Boolean(selected && contradiction);
  return {
    allowed:
      !selected ||
      (identity === 'match' && !contradiction && lotStatus !== 'ambiguous'),
    message: [
      selected ? '' : 'Manual details are unverified.',
      product,
      lot,
      mismatchMessage,
      unverifiedGtin &&
        lotStatus === 'matched' &&
        'The lot identifies the product. The printed GTIN is unverified.',
      expiry &&
        expiry !== data.expiry &&
        'Printed expiry ' +
          data.expiry +
          ' · Compatible catalogue expiry ' +
          expiry +
          '.'
    ]
      .filter(Boolean)
      .join(' ')
  };
}

function refresh() {
  showSaveNotice('');
  sheet = null;
  el('preview').replaceChildren();
  el('sheets').replaceChildren();
  el('verification').textContent = '';
  el('manual').disabled = false;
  const layout = layouts[el('layout').value];
  el('first').max = layout.count;
  try {
    if (showPackages())
      throw Error('Choose the GTIN shown on the source package.');
    const data = stickerData({
      name: el('name').value,
      lot: el('lot').value,
      expiry: el('expiry').value,
      gtin: el('gtin').value.trim(),
      productOnly: productOnly()
    });
    const check = checkPayload(data);
    el('verification').textContent = check.message;
    const pages = sheetPositions(
      layout,
      el('first').valueAsNumber,
      el('quantity').valueAsNumber
    );
    const canvas = drawSticker(data, layout, el('showLot').checked);
    const image = new Image();
    image.src = canvas.toDataURL();
    image.width = (layout.width * 4) / 3;
    image.alt = [
      data.name,
      data.lot && 'Lot ' + data.lot,
      data.expiry,
      data.gtin && 'GTIN ' + data.gtin
    ]
      .filter(Boolean)
      .join(', ');
    el('preview').append(image);
    if (check.allowed) sheet = { canvas, layout, pages, image };
    el('message').textContent =
      pages.length +
      (pages.length === 1 ? ' sheet' : ' sheets') +
      ' · ' +
      (productOnly()
        ? 'Product identifier only. Immunization scans require a lot.'
        : data.gtin
          ? 'GS1 DataMatrix with GTIN, lot and expiry.'
          : 'VaxLink lot and expiry barcode.');
  } catch (error) {
    el('message').textContent = error.message;
  }
  el('print').disabled = el('save').disabled = !sheet;
}

function setSelection(row) {
  selected = row;
  preflight = null;
  el('name').readOnly = Boolean(row);
  el('manual').hidden = !row;
  el('selection').textContent = row
    ? ['Catalogue selection', row.formulation, row.din && 'DIN ' + row.din]
        .filter(Boolean)
        .join(' · ')
    : '';
  if (row) {
    el('name').value = row.name;
    el('lot').value = row.lot || '';
    el('expiry').value = VaxLinkExpiryDate.parseDateToLocal(row.expiry)
      ? row.expiry.slice(0, 10)
      : '';
    el('gtin').value = row.packages.length === 1 ? row.packages[0].gtin : '';
  }
  refresh();
}

function clearSearch() {
  searchVersion++;
  showSearchNotice('');
  el('results').replaceChildren();
}

el('query').addEventListener('input', clearSearch);
el('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  clearSearch();
  const version = searchVersion,
    query = el('query').value.trim();
  if (!query) {
    showSearchNotice('Enter a search term.');
    return;
  }
  showSearchNotice('Searching…', false);
  try {
    const result = await chrome.runtime.sendMessage({
      action: 'findStickerProducts',
      query,
      productOnly: productOnly()
    });
    if (version !== searchVersion) return;
    if (!result?.rows) throw Error(result?.error || 'NVC lookup unavailable.');
    showSearchNotice(
      !result.total
        ? 'No matches. You can enter the package details below.'
        : 'Select a match (' +
            result.rows.length +
            ' of ' +
            result.total +
            ').',
      !result.total
    );
    for (const row of result.rows) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = [
        row.name,
        row.formulation,
        row.lot,
        row.expiry?.slice(0, 10),
        row.din && 'DIN ' + row.din
      ]
        .filter(Boolean)
        .join(' · ');
      button.onclick = () => {
        clearSearch();
        setSelection(row);
        el(row.packages.length ? 'package' : 'gtin').focus();
      };
      item.append(button);
      el('results').append(item);
    }
  } catch (error) {
    if (version === searchVersion) showSearchNotice(error.message);
  }
});

el('mode').addEventListener('input', () => {
  clearSearch();
  el('batch').hidden =
    el('textOption').hidden =
    el('optional').hidden =
      productOnly();
  el('query').placeholder = productOnly()
    ? 'Product name, DIN or GTIN'
    : 'Product name, DIN, GTIN or lot';
  el('gtinHint').textContent = productOnly()
    ? 'Copy the identifier from the source package you are labelling.'
    : 'Match the identifier to the source package. Leave it blank for a lot-only sticker.';
});
el('package').addEventListener('input', () => {
  el('gtin').value = el('package').value;
});
el('manual').addEventListener('click', () => {
  setSelection(null);
  el('name').focus();
});
document.querySelector('main').addEventListener('input', (e) => {
  if (e.target !== el('query')) {
    if (['mode', 'lot', 'expiry', 'gtin', 'package'].includes(e.target.id))
      preflight = null;
    refresh();
  }
});

window.addEventListener('beforeprint', () => {
  el('sheets').replaceChildren();
  if (!sheet) return;
  for (const positions of sheet.pages) {
    const page = document.createElement('div');
    page.className = 'sheet';
    for (const { x, y } of positions) {
      const image = sheet.image.cloneNode();
      Object.assign(image.style, {
        left: x + 'pt',
        top: y + 'pt',
        width: sheet.layout.width + 'pt',
        height: sheet.layout.height + 'pt'
      });
      page.append(image);
    }
    el('sheets').append(page);
  }
});
window.addEventListener('afterprint', () => el('sheets').replaceChildren());
el('print').onclick = async () => {
  const current = sheet;
  if (!current) return;
  await current.image.decode();
  if (sheet === current) window.print();
};
el('save').onclick = async () => {
  const current = sheet;
  if (!current) return;
  showSaveNotice('');
  try {
    const pdf = await stickerPdf(current.canvas, current.layout, current.pages);
    if (sheet !== current) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pdf);
    link.download = 'vaxlink-stickers-' + el('layout').value + '.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch {
    showSaveNotice(
      'PDF could not be saved. Try again or choose Print stickers.'
    );
  }
};
refresh();
