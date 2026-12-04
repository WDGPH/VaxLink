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

  function normalizeGS1BarcodeText(value) {
    let input = String(value || '')
      .trim()
      .replace(/[\t\r\n]/g, GS);
    // Human-readable AI markers are explicit boundaries. A scanner payload
    // starts with a bare AI or AIM prefix and must use a group separator.
    if (/^\(\d{2,4}\)/.test(input) && input.includes('(243)')) {
      input = input.replace(/\((\d{2,4})\)/g, (_, ai, offset) =>
        offset ? GS + ai : ai
      );
    }
    let scan = input
      // AIM symbology identifier: "]" + letter + digit, such as ]C1, ]d2,
      // ]Q3, or ]e0. Lot-only barcodes have no "01" to re-anchor on, so strip
      // the prefix generically.
      .replace(/^\][A-Za-z]\d/, '')
      .replace(/\(/g, '')
      .replace(/\)/g, '')
      .replace(/[^\x20-\x7E\x1D]/g, '');

    if (!scan.startsWith('01') && !scan.startsWith('243')) {
      // Re-anchor on embedded AI(01) only when a full 14-digit GTIN follows.
      // Otherwise lot-only values containing "01" can be truncated to garbage.
      const first01 = scan.indexOf('01');
      if (first01 > 0 && /^\d{14}/.test(scan.substring(first01 + 2))) {
        scan = scan.substring(first01);
      }
    }
    return scan;
  }

  function isLikelyAIStart(scan, idx) {
    if (idx < 0 || idx > scan.length - 2) return false;
    const ai = scan.substring(idx, idx + 2);
    if (ai === '17') {
      if (idx + 8 > scan.length) return false;
      return /^\d{6}$/.test(scan.substring(idx + 2, idx + 8));
    }
    return ai === '10' || ai === '21';
  }

  function canParseTailNoGS(scan, idx, memo) {
    if (idx >= scan.length) return true;
    if (memo.has(idx)) return memo.get(idx);

    let ok = false;
    const ai = scan.substring(idx, idx + 2);
    if (ai === '17') {
      ok =
        idx + 8 <= scan.length &&
        /^\d{6}$/.test(scan.substring(idx + 2, idx + 8)) &&
        canParseTailNoGS(scan, idx + 8, memo);
    } else if (ai === '10' || ai === '21') {
      const valueStart = idx + 2;
      if (valueStart < scan.length) {
        const next = findNextAINoGS(scan, valueStart, memo, ai);
        ok =
          next === -1
            ? true
            : next > valueStart && canParseTailNoGS(scan, next, memo);
      }
    }

    memo.set(idx, ok);
    return ok;
  }

  function findNextAINoGS(scan, startIdx, memo, currentVariableAI = null) {
    for (let i = startIdx + 1; i < scan.length - 1; i += 1) {
      if (!isLikelyAIStart(scan, i)) continue;
      const candidateAI = scan.substring(i, i + 2);
      if (currentVariableAI && candidateAI === currentVariableAI) continue;
      if (canParseTailNoGS(scan, i, memo)) {
        return i;
      }
    }
    return -1;
  }

  function findNextAI(scan, startIdx, separator, currentVariableAI = null) {
    // AI(10) is variable-length: embedded "21" or "17" belongs to the lot.
    // A following field requires a separator; a final lot consumes the tail.
    // Do not guess a boundary from the lot text (e.g. AHAVC219AC, Z012217).
    if (currentVariableAI === '10') {
      return separator ? scan.indexOf(separator, startIdx) : -1;
    }

    if (
      separator &&
      scan.includes(separator) &&
      scan.substring(startIdx).includes(separator)
    ) {
      const ais = ['17', '10', '21'];
      for (let i = startIdx; i < scan.length - 1; i += 1) {
        const twoChar = scan.substring(i, i + 2);
        if (
          (ais.includes(twoChar) || scan.startsWith('243', i)) &&
          i > 0 &&
          scan.charAt(i - 1) === separator
        ) {
          return i;
        }
      }
    }

    const memo = new Map();
    return findNextAINoGS(scan, startIdx, memo, currentVariableAI);
  }

  function parseError(reason, message) {
    return Object.assign(new Error(message), { barcodeReason: reason });
  }

  function parseGS1Barcode(rawScan) {
    const scan = normalizeGS1BarcodeText(rawScan);
    if (!scan) {
      throw parseError('empty_payload', 'Empty scan payload');
    }

    const data = { gtin: null, expiry: null, lot: null, serial: null };
    let idx = 0;
    if (scan.startsWith('01')) {
      if (scan.length < 16) {
        throw parseError('incomplete_gtin', 'AI(01) GTIN incomplete');
      }
      data.gtin = scan.substring(2, 16);
      if (!/^\d{14}$/.test(data.gtin))
        throw parseError('invalid_gtin', 'AI(01) GTIN is invalid');
      idx = 16;
    } else if (
      !scan.startsWith('17') &&
      !scan.startsWith('243') &&
      !isLikelyAIStart(scan, 0)
    ) {
      throw parseError(
        'unrecognized_ai',
        'Expected a GS1 AI sequence (01/17/10/21/243)'
      );
    }

    while (idx < scan.length) {
      if (scan.charAt(idx) === GS) {
        idx += 1;
        continue;
      }

      const currentAI = scan.substring(idx, idx + 2);
      if (currentAI === '17') {
        if (scan.length < idx + 8) {
          throw parseError(
            'incomplete_expiry',
            'AI(17) expiry date incomplete'
          );
        }
        data.expiry = formatDate(scan.substring(idx + 2, idx + 8));
        if (!data.expiry)
          throw parseError('invalid_expiry', 'AI(17) expiry date is invalid');
        idx += 8;
      } else if (currentAI === '10') {
        idx += 2;
        let lotEnd = findNextAI(scan, idx, GS, '10');
        if (lotEnd === -1) {
          lotEnd = scan.length;
        }
        data.lot = scan.substring(idx, lotEnd).replace(/\x1d/g, '');
        idx = lotEnd;
      } else if (currentAI === '21') {
        idx += 2;
        let serialEnd = findNextAI(scan, idx, GS, '21');
        if (serialEnd === -1) {
          serialEnd = scan.length;
        }
        data.serial = scan.substring(idx, serialEnd).replace(/\x1d/g, '');
        idx = serialEnd;
      } else if (scan.startsWith('243', idx)) {
        // The variable-length packaging component number may contain AI-like
        // text. Only a group separator can introduce a following field.
        const end = scan.indexOf(GS, idx + 3);
        data.packagingComponent = true;
        idx = end === -1 ? scan.length : end;
      } else {
        const nextKnownAI = findNextAI(scan, idx, GS, null);
        if (nextKnownAI > idx) {
          idx = nextKnownAI;
          continue;
        }
        break;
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

  // Saved input can also be manual text. Only use barcode fields in a draft
  // when the input starts with a GS1 identifier or scanner symbology prefix.
  function readBarcodeInput(raw) {
    if (
      !/^(?:\][A-Za-z]\d|\(?(?:01|10|17|21|243))/.test(String(raw || '').trim())
    )
      return;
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
    readBarcodeInput,
    isRetailBarcode,
    isProductOnlyBarcode,
    missingLotReason
  });
})(globalThis);
