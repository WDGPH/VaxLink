// Leave the original batch entry available for retry. Decode only the text
// that goes to the barcode parser.
export function readBarcodeBatch(draft) {
  const quoted = /[ \t]*"((?:[^"]|"")*)"(?=[ \t]*(?:[,\r\n]|$))/y;
  // The popup also accepts manual JSON input. A whole object can contain commas.
  const manual =
    /[ \t]*({(?:[^\r\n"{}]|"(?:[^"\\]|\\.)*")*})(?=[ \t]*(?:[,\r\n]|$))/y;
  const separator = /[ \t]*(?:\r\n|[,\r\n]|$)/y;
  const malformedQuote = /[ \t]*"[^\r\n]*/y;
  const plain = /[^,\r\n]*/y;
  const entries = [];

  let offset = 0;
  while (offset < draft.length) {
    quoted.lastIndex =
      manual.lastIndex =
      malformedQuote.lastIndex =
      plain.lastIndex =
        offset;
    const escaped = quoted.exec(draft);
    // Commas in a malformed quoted field cannot establish the start of
    // another barcode. Resume only at the next line.
    const match =
      escaped ||
      manual.exec(draft) ||
      malformedQuote.exec(draft) ||
      plain.exec(draft);
    separator.lastIndex = offset + match[0].length;
    offset = separator.lastIndex + separator.exec(draft)[0].length;
    const entry = match[0].trim();
    if (!entry) continue;
    entries.push({
      entry,
      barcode: escaped ? escaped[1].replaceAll('""', '"') : entry,
      incompleteQuote: !escaped && entry.startsWith('"')
    });
  }
  return entries;
}
