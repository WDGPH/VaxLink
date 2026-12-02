// Embed the preview bitmap once. Every placement uses the same dimensions
// and top-left coordinates as the print view, including partially used sheets.
export async function stickerPdf(canvas, layout, pages) {
  const pixels = canvas
    .getContext('2d')
    .getImageData(0, 0, canvas.width, canvas.height).data;
  const gray = new Uint8Array(pixels.length / 4);
  for (let i = 0; i < gray.length; i++) gray[i] = pixels[i * 4];
  const stream = new Blob([gray])
    .stream()
    .pipeThrough(new CompressionStream('deflate'));
  const image = new Uint8Array(await new Response(stream).arrayBuffer());
  const chunks = [],
    offsets = [0];
  let length = 0;
  function append(value) {
    const bytes =
      typeof value === 'string' ? new TextEncoder().encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  }
  function object(...parts) {
    offsets.push(length);
    append(offsets.length - 1 + ' 0 obj\n');
    parts.forEach(append);
    append('\nendobj\n');
  }
  append('%PDF-1.4\n');
  object('<< /Type /Catalog /Pages 2 0 R >>');
  const kids = pages.map((_, i) => 4 + i * 2 + ' 0 R').join(' ');
  object('<< /Type /Pages /Count ' + pages.length + ' /Kids [' + kids + '] >>');
  object(
    '<< /Type /XObject /Subtype /Image /ColorSpace /DeviceGray /BitsPerComponent 8 /Width ' +
      canvas.width +
      ' /Height ' +
      canvas.height +
      ' /Filter /FlateDecode /Length ' +
      image.length +
      ' >>\nstream\n',
    image,
    '\nendstream'
  );
  pages.forEach((positions, i) => {
    object(
      '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Label 3 0 R >> >> /Contents ' +
        (5 + i * 2) +
        ' 0 R >>'
    );
    const commands = positions
      .map(({ x, y }) =>
        [
          'q',
          layout.width,
          0,
          0,
          layout.height,
          x,
          792 - y - layout.height,
          'cm /Label Do Q\n'
        ].join(' ')
      )
      .join('');
    object(
      '<< /Length ' + commands.length + ' >>\nstream\n' + commands + 'endstream'
    );
  });
  const xref = length;
  append('xref\n0 ' + offsets.length + '\n0000000000 65535 f \n');
  offsets
    .slice(1)
    .forEach((n) => append(String(n).padStart(10, '0') + ' 00000 n \n'));
  append(
    'trailer\n<< /Size ' +
      offsets.length +
      ' /Root 1 0 R >>\nstartxref\n' +
      xref +
      '\n%%EOF\n'
  );
  return new Blob(chunks, { type: 'application/pdf' });
}
