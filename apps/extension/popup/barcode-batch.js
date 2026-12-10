function* readBarcodeBatchFields(draft) {
  const quoted = /[ \t]*"((?:[^"]|"")*)"(?=[ \t]*(?:[,\r\n]|$))/y;
  // The popup also accepts manual JSON input. A whole object can contain commas.
  const manual =
    /[ \t]*({(?:[^\r\n"{}]|"(?:[^"\\]|\\.)*")*})(?=[ \t]*(?:[,\r\n]|$))/y;
  const separator = /[ \t]*(\r\n|[,\r\n]|$)/y;
  const malformedQuote = /[ \t]*"[^\r\n]*/y;
  const plain = /[^,\r\n]*/y;

  let offset = 0;
  while (offset <= draft.length) {
    const start = offset;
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
    const [tail, delimiter] = separator.exec(draft);
    offset += match[0].length + tail.length;
    yield {
      start,
      end: offset - delimiter.length,
      text: match[0],
      quotedText: escaped?.[1]
    };
    if (!delimiter) break;
  }
}

// Leave the original batch entry available for retry. Decode only the text
// that goes to the barcode parser.
export function readBarcodeBatch(draft) {
  const entries = [];
  for (const { text, quotedText } of readBarcodeBatchFields(draft)) {
    const entry = text.trim();
    if (!entry) continue;
    entries.push({
      entry,
      barcode:
        quotedText === undefined ? entry : quotedText.replaceAll('""', '"'),
      incompleteQuote: quotedText === undefined && entry.startsWith('"')
    });
  }
  return entries;
}

export function canReplaceBarcodeEntries(draft, start, end) {
  const spaces = /^[ \t]*$/;
  let beginsEntry = false;
  let endsEntry = false;
  for (const field of readBarcodeBatchFields(draft)) {
    beginsEntry ||=
      start >= field.start &&
      start <= field.end &&
      spaces.test(draft.slice(field.start, start));
    endsEntry ||=
      end >= field.start &&
      end <= field.end &&
      spaces.test(draft.slice(end, field.end));
    if (beginsEntry && endsEntry) return true;
  }
  return false;
}
