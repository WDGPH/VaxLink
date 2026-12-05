(function attachVaxLinkGS1Parser(root) {
  const GS = String.fromCharCode(0x1d);

  function formatDate(yymmdd) {
    if (!/^\d{6}$/.test(yymmdd || '')) return null;
    const yy = yymmdd.substring(0, 2);
    const mm = yymmdd.substring(2, 4);
    let dd = yymmdd.substring(4, 6);
    if (Number(mm) < 1 || Number(mm) > 12) return null;
    // GS1 allows day "00" meaning "last day of the month"; resolve it here so
    // downstream date math doesn't roll back into the previous month.
    if (dd === '00') {
      const lastDay = new Date(Number(`20${yy}`), Number(mm), 0).getDate();
      dd = String(lastDay).padStart(2, '0');
    }
    const date = new Date(Number(`20${yy}`), Number(mm) - 1, Number(dd));
    if (date.getMonth() !== Number(mm) - 1 || date.getDate() !== Number(dd))
      return null;
    return `${mm}/${dd}/20${yy}`;
  }

  const parenthesizedAI = /^\((\d{2,4})\)/;

  function scannerText(value) {
    return String(value || '')
      .trim()
      .replace(/^\][A-Za-z]\d/, '')
      .replace(/[\t\r\n]/g, GS)
      .replace(/[^\x20-\x7E\x1D]/g, '');
  }

  function normalizedFields(input) {
    // Parenthesized AIs are field markers only in the parenthesized format.
    if (parenthesizedAI.test(input)) {
      return input.replace(/\(\d{2,4}\)/g, (marker, offset) =>
        offset ? GS + marker : marker
      );
    }

    const scan = input.replace(/[()]/g, '');
    // Keep the legacy junk-prefix recovery, but never re-anchor inside a field.
    if (/^\d{2}/.test(scan)) return scan;
    const first01 = scan.indexOf('01');
    return first01 > 0 && /^\d{14}/.test(scan.substring(first01 + 2))
      ? scan.substring(first01)
      : scan;
  }

  function normalizeGS1BarcodeText(value) {
    return normalizedFields(scannerText(value)).replace(/[()]/g, '');
  }

  function parseError(reason, message) {
    return Object.assign(new Error(message), { barcodeReason: reason });
  }

  function parseGS1Barcode(rawScan) {
    const input = scannerText(rawScan);
    const markedFields = parenthesizedAI.test(input);
    const scan = normalizedFields(input);
    if (!scan) {
      throw parseError('empty_payload', 'Empty scan payload');
    }
    if (!markedFields && !/^(?:01|17|10|21|243|\d{2}[^\x1D]*\x1D)/.test(scan)) {
      throw parseError(
        'unrecognized_ai',
        'Expected a GS1 AI sequence (01/17/10/21/243)'
      );
    }

    const data = { gtin: null, expiry: null, lot: null, serial: null };
    let idx = 0;
    while (idx < scan.length) {
      if (scan.charAt(idx) === GS) {
        idx += 1;
        continue;
      }

      const marker = markedFields && parenthesizedAI.exec(scan.slice(idx));
      const ai = markedFields
        ? marker?.[1]
        : scan.startsWith('243', idx)
          ? '243'
          : scan.substring(idx, idx + 2);
      const start =
        idx + (markedFields ? (marker?.[0].length ?? 0) : ai.length);
      const fixedLength = ai === '01' ? 14 : ai === '17' ? 6 : 0;
      const separator = scan.indexOf(GS, start);
      const boundary = separator === -1 ? scan.length : separator;
      // A variable-length or unknown field consumes its entire value. AI-like
      // digits inside it are not evidence of a lot or a new field.
      const end =
        !markedFields && fixedLength
          ? Math.min(start + fixedLength, boundary)
          : boundary;
      const value = scan.substring(start, end).replace(/[()]/g, '');
      idx = end;

      if (ai === '01') {
        if (value.length < fixedLength)
          throw parseError('incomplete_gtin', 'AI(01) GTIN incomplete');
        if (!/^\d{14}$/.test(value))
          throw parseError('invalid_gtin', 'AI(01) GTIN is invalid');
        if (data.gtin && data.gtin !== value)
          throw parseError('invalid_gtin', 'Scan contains two different GTINs');
        data.gtin = value;
      } else if (ai === '17') {
        if (value.length < fixedLength)
          throw parseError(
            'incomplete_expiry',
            'AI(17) expiry date incomplete'
          );
        data.expiry = formatDate(value);
        if (!data.expiry)
          throw parseError('invalid_expiry', 'AI(17) expiry date is invalid');
      } else if (ai === '10') {
        data.lot = value;
      } else if (ai === '21') {
        data.serial = value;
      } else if (ai === '243') {
        data.packagingComponent = true;
      }
    }

    if (
      !data.gtin &&
      !data.expiry &&
      !data.lot &&
      !data.serial &&
      !data.packagingComponent
    ) {
      throw parseError(
        'no_recognized_fields',
        'No recognized GS1 fields found'
      );
    }

    return data;
  }

  function isRetailBarcode(value) {
    const digits = String(value || '')
      .trim()
      .replace(/^\]E\d/i, '');
    if (!/^(?:\d{8}|\d{12,14})$/.test(digits)) return false;
    let sum = 0;
    for (let i = digits.length - 1; i >= 0; i--) {
      sum += Number(digits[i]) * ((digits.length - 1 - i) % 2 ? 3 : 1);
    }
    return sum % 10 === 0;
  }

  function startsWithBarcodeAI(raw) {
    return /^(?:\][A-Za-z]\d|\(\d{2,4}\)|01|10|17|21|243)/.test(
      String(raw || '').trim()
    );
  }

  // Saved input can also be manual text. Only use barcode fields in a draft
  // when the input starts with a GS1 identifier or scanner symbology prefix.
  function readBarcodeInput(raw) {
    if (!startsWithBarcodeAI(raw)) return;
    try {
      return { ...parseGS1Barcode(raw), barcode_input: true };
    } catch {
      // An incomplete scan can still be shown for review.
    }
  }

  function isProductOnlyBarcode(raw, parsed) {
    const gtin = parsed?.gtin;
    return (
      /^\d{14}$/.test(gtin || '') &&
      !/^0+$/.test(gtin) &&
      isRetailBarcode(gtin) &&
      normalizeGS1BarcodeText(raw) === '01' + gtin
    );
  }

  function missingLotReason(raw, parsed) {
    if (parsed?.packagingComponent) return 'packaging_component';
    if (isRetailBarcode(raw)) return 'retail_barcode';
    if (isProductOnlyBarcode(raw, parsed)) return 'gtin_only';
    return 'missing_lot';
  }

  root.VaxLinkGS1Parser = Object.freeze({
    GS,
    formatDate,
    normalizeGS1BarcodeText,
    parseGS1Barcode,
    startsWithBarcodeAI,
    readBarcodeInput,
    isRetailBarcode,
    isProductOnlyBarcode,
    missingLotReason
  });
})(globalThis);
