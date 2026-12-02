import { dataMatrix } from './datamatrix.js';

// US Letter stock, measured in PDF points (72 points per inch).
export const layouts = {
  5160: {
    width: 189,
    height: 72,
    left: 13.5,
    pitch: 198,
    columns: 3,
    count: 30
  },
  5163: {
    width: 288,
    height: 144,
    left: 11.25,
    pitch: 301.5,
    columns: 2,
    count: 10
  },
  'S-16991': {
    width: 144,
    height: 90,
    left: 18,
    pitch: 144,
    columns: 4,
    count: 32
  },
  'S-15183': {
    width: 126,
    height: 36,
    left: 19.5,
    top: 37.5,
    pitch: 147.75,
    columns: 4,
    count: 80,
    flag: true
  }
};

export function sheetPositions(layout, first, quantity) {
  if (
    !Number.isInteger(first) ||
    first < 1 ||
    first > layout.count ||
    !Number.isInteger(quantity) ||
    quantity < 1 ||
    quantity > 300
  )
    throw Error('Check the sticker count and first position.');
  const pages = [];
  for (let i = first - 1; i < first - 1 + quantity; i++) {
    const slot = i % layout.count;
    if (!pages.length || !slot) pages.push([]);
    pages.at(-1).push({
      x: layout.left + (slot % layout.columns) * layout.pitch,
      y: (layout.top ?? 36) + Math.floor(slot / layout.columns) * layout.height
    });
  }
  return pages;
}

export function stickerData({ name, gtin, lot, expiry, productOnly }) {
  if (!name.trim()) throw Error('Enter a product name or select an NVC match.');
  if (
    gtin &&
    (!/^(?:\d{8}|\d{12,14})$/.test(gtin) ||
      /^0+$/.test(gtin) ||
      !VaxLinkGS1Parser.isRetailBarcode(gtin))
  )
    throw Error('Enter the package GTIN with its valid check digit.');
  if (productOnly && !gtin)
    throw Error('Enter the package GTIN for a product-only barcode.');
  const identifier = gtin && gtin.padStart(14, '0');
  let payload = identifier ? '01' + identifier : '';
  if (!productOnly) {
    // Parentheses are removed by the workstation scanner parser. Reject
    // those characters instead of printing a lot that scans differently.
    if (!/^[A-Za-z0-9!"%&'*+,./:;<=>?_-]{1,20}$/.test(lot))
      throw Error(
        'Enter a lot of 1–20 GS1 characters, without spaces or parentheses.'
      );
    if (
      !/^20\d{2}-\d{2}-\d{2}$/.test(expiry) ||
      !VaxLinkExpiryDate.parseDateToLocal(expiry)
    )
      throw Error('Enter the full expiry date, including the day.');
    const dateField = '17' + expiry.slice(2).replaceAll('-', '');
    payload += dateField + '10' + lot;
    // Without an AIM prefix, a short numeric lot can make the entire scan
    // look like a retail GTIN. Delimit the lot explicitly in that case.
    if (
      !identifier &&
      (VaxLinkGS1Parser.isRetailBarcode(payload) ||
        VaxLinkGS1Parser.normalizeGS1BarcodeText(payload) !== payload)
    )
      payload = '10' + lot + VaxLinkGS1Parser.GS + dateField;
    if (
      VaxLinkGS1Parser.normalizeGS1BarcodeText(payload) !== payload ||
      VaxLinkGS1Parser.parseGS1Barcode(payload).lot !== lot
    )
      throw Error(
        'This lot cannot be read back exactly by VaxLink. Include the package GTIN.'
      );
  }
  return {
    name: name.trim(),
    gtin: identifier,
    lot: productOnly ? '' : lot,
    expiry: productOnly ? '' : expiry,
    payload
  };
}

export function drawSticker(data, layout, showLot) {
  const canvas = document.createElement('canvas');
  const scale = 4;
  canvas.width = layout.width * scale;
  canvas.height = layout.height * scale;
  const ctx = canvas.getContext('2d');
  ctx.scale(scale, scale);
  ctx.fillStyle = 'white';
  ctx.fillRect(0, 0, layout.width, layout.height);
  ctx.fillStyle = 'black';
  // Put the symbol near the free tip. The middle can wrap around the barrel.
  const moduleSize = layout.flag ? 1 : 1.25;
  const symbolTop = (layout.height - 26 * moduleSize) / 2;
  dataMatrix(data.payload).forEach((row, y) =>
    row.forEach((dark, x) => {
      if (dark)
        ctx.fillRect(
          (layout.flag ? 2 : 8) + x * moduleSize,
          symbolTop + y * moduleSize,
          moduleSize,
          moduleSize
        );
    })
  );
  const x = layout.flag ? layout.width / 2 + 2 : 48,
    width = layout.width - x - (layout.flag ? 2 : 7);
  // Wrap the full product name. A strength or presentation can be at the end.
  const details = [];
  if (showLot && data.lot)
    details.push('Lot  ' + data.lot, 'Expiry  ' + data.expiry);
  if (data.gtin) details.push('GTIN  ' + data.gtin);
  let lines, font;
  const detailSpacing = layout.flag ? 7 : 9;
  for (font = layout.flag ? 8 : 10; font >= 6; font--) {
    ctx.font = 'bold ' + font + 'px Arial';
    lines = [''];
    for (const word of data.name.split(/\s+/)) {
      const line = (lines.at(-1) + ' ' + word).trim();
      if (lines.at(-1) && ctx.measureText(line).width > width) lines.push(word);
      else lines[lines.length - 1] = line;
    }
    if (
      lines.length * (font + 1) + details.length * detailSpacing <=
      layout.height - (layout.flag ? 2 : 10)
    )
      break;
  }
  if (font < 6)
    throw Error('Choose a larger sticker or shorten the product name.');
  let y =
    (layout.height -
      (lines.length * (font + 1) + details.length * detailSpacing)) /
      2 +
    font;
  for (const line of lines) {
    ctx.fillText(line, x, y, width);
    y += font + 1;
  }
  ctx.font = layout.flag ? '6.5px Arial' : '8px Arial';
  for (const line of details) {
    ctx.fillText(line, x, y, width);
    y += detailSpacing;
  }
  return canvas;
}
