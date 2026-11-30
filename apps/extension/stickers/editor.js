import { drawSticker, layouts, sheetPositions, stickerData } from './sheet.js';
import { stickerPdf } from './pdf.js';

const el = (id) => document.getElementById(id);
const productOnly = () => el('mode').value === 'product';
let sheet,
  searchVersion = 0;

function refresh() {
  sheet = null;
  el('preview').replaceChildren();
  el('sheets').replaceChildren();
  const layout = layouts[el('layout').value];
  el('first').max = layout.count;
  try {
    const data = stickerData({
      name: el('name').value,
      lot: el('lot').value,
      expiry: el('expiry').value,
      gtin: el('gtin').value.trim(),
      productOnly: productOnly()
    });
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
    sheet = { canvas, layout, pages, image };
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

function clearSearch() {
  searchVersion++;
  el('matches').textContent = '';
  el('results').replaceChildren();
}

el('query').addEventListener('input', clearSearch);
el('search').addEventListener('submit', async (event) => {
  event.preventDefault();
  clearSearch();
  const version = searchVersion,
    query = el('query').value.trim();
  if (!query) {
    el('matches').textContent = 'Enter a search term.';
    return;
  }
  el('matches').textContent = 'Searching…';
  try {
    const result = await chrome.runtime.sendMessage({
      action: 'findStickerProducts',
      query,
      productOnly: productOnly()
    });
    if (version !== searchVersion) return;
    if (!result?.rows) throw Error(result?.error || 'NVC lookup unavailable.');
    el('matches').textContent = !result.total
      ? 'No matches. You can enter the package details below.'
      : 'Select a match (' + result.rows.length + ' of ' + result.total + ').';
    for (const row of result.rows) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = [
        row.name,
        row.lot,
        row.expiry?.slice(0, 10),
        row.din && 'DIN ' + row.din
      ]
        .filter(Boolean)
        .join(' · ');
      button.onclick = () => {
        el('name').value = row.name;
        el('lot').value = row.lot || '';
        el('expiry').value = VaxLinkExpiryDate.parseDateToLocal(row.expiry)
          ? row.expiry.slice(0, 10)
          : '';
        el('gtin').value = '';
        clearSearch();
        el('matches').textContent = row.scanName
          ? 'This lot is shared. A VaxLink lot lookup returns ' +
            row.scanName +
            '. Verify the presentation when scanning.'
          : 'Check the selected details against the package.';
        if (row.scanExpiry)
          el('matches').textContent +=
            ' VaxLink’s scan lookup reports a different expiry (' +
            row.scanExpiry.slice(0, 10) +
            '). Confirm the date before printing.';
        refresh();
        el('name').focus();
      };
      item.append(button);
      el('results').append(item);
    }
  } catch (error) {
    if (version === searchVersion) el('matches').textContent = error.message;
  }
});

el('mode').addEventListener('input', () => {
  clearSearch();
  el('batch').hidden =
    el('textOption').hidden =
    el('optional').hidden =
      productOnly();
  el('query').placeholder = productOnly()
    ? 'Product name or DIN'
    : 'Product name or lot number';
  el('gtinHint').textContent = productOnly()
    ? 'Use the GTIN for the unit being labelled.'
    : 'Use the GTIN for the unit being labelled. Leave blank for a VaxLink lot sticker.';
});
document.querySelector('main').addEventListener('input', (e) => {
  if (e.target !== el('query')) refresh();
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
  try {
    const pdf = await stickerPdf(current.canvas, current.layout, current.pages);
    if (sheet !== current) return;
    const link = document.createElement('a');
    link.href = URL.createObjectURL(pdf);
    link.download = 'vaxlink-stickers-' + el('layout').value + '.pdf';
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  } catch {
    el('message').textContent =
      'PDF could not be saved. Try again or choose Print stickers.';
  }
};
refresh();
