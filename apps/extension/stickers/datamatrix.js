// ECC 200, one 26 × 26 symbol. Its 44 data codewords fit a GTIN, expiry
// and a 20-character lot in ASCII mode, followed by 28 error codewords.
function multiply(a, b) {
  let result = 0;
  while (b) {
    if (b & 1) result ^= a;
    a <<= 1;
    if (a & 256) a ^= 0x12d;
    b >>= 1;
  }
  return result;
}

function codewords(payload) {
  const data = [232]; // FNC1 in the first position.
  for (let i = 0; i < payload.length; i++) {
    const pair = payload.slice(i, i + 2);
    if (/^\d{2}$/.test(pair)) {
      data.push(130 + Number(pair));
      i++;
    } else if (payload[i] === '\x1d')
      data.push(232); // GS1 field separator.
    else data.push(payload.charCodeAt(i) + 1);
  }
  if (data.length > 44)
    throw Error('Barcode data exceeds the sticker capacity.');
  if (data.length < 44) data.push(129);
  while (data.length < 44) {
    const pad = 130 + ((149 * (data.length + 1)) % 253);
    data.push(pad > 254 ? pad - 254 : pad);
  }
  let generator = [1];
  let root = 1;
  for (let i = 0; i < 28; i++) {
    root = multiply(root, 2);
    const next = [...generator, 0];
    generator.forEach((v, j) => {
      next[j + 1] ^= multiply(v, root);
    });
    generator = next;
  }
  const remainder = [...data, ...Array(28).fill(0)];
  for (let i = 0; i < data.length; i++) {
    const factor = remainder[i];
    generator.forEach((v, j) => {
      remainder[i + j] ^= multiply(v, factor);
    });
  }
  return [...data, ...remainder.slice(44)];
}

export function dataMatrix(payload) {
  const words = codewords(payload);
  const size = 24; // Interior of the single data region.
  const cells = Array.from({ length: size }, () => Array(size));
  let index = 0;
  function place(coords) {
    const word = words[index++];
    coords.forEach(([y, x], bit) => {
      // For this region size the ECC 200 wrap offset is zero on both axes.
      cells[(y + size) % size][(x + size) % size] = (word >> (7 - bit)) & 1;
    });
  }
  function utah(y, x) {
    place([
      [y - 2, x - 2],
      [y - 2, x - 1],
      [y - 1, x - 2],
      [y - 1, x - 1],
      [y - 1, x],
      [y, x - 2],
      [y, x - 1],
      [y, x]
    ]);
  }
  let y = 4;
  let x = 0;
  do {
    do {
      if (y < size && x >= 0 && cells[y][x] === undefined) utah(y, x);
      y -= 2;
      x += 2;
    } while (y >= 0 && x < size);
    y++;
    x += 3;
    do {
      if (y >= 0 && x < size && cells[y][x] === undefined) utah(y, x);
      y += 2;
      x -= 2;
    } while (y < size && x >= 0);
    y += 3;
    x++;
  } while (y < size || x < size);
  return Array.from({ length: 26 }, (_, row) =>
    Array.from({ length: 26 }, (_, col) => {
      if (row === 0) return 1 - (col % 2);
      if (col === 0 || row === 25) return 1;
      if (col === 25) return row % 2;
      return cells[row - 1][col - 1];
    })
  );
}
