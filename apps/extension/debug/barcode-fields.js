(() => {
  const choices =
    (...values) =>
    (value) =>
      values.includes(value);
  const malformedReason = choices(
    'empty_payload',
    'incomplete_gtin',
    'invalid_gtin',
    'incomplete_expiry',
    'invalid_expiry',
    'unrecognized_ai',
    'no_recognized_fields',
    'unreadable'
  );
  const missingLotReason = choices(
    'packaging_component',
    'gtin_only',
    'retail_barcode',
    'missing_lot'
  );
  const catalogueVersion = (value) =>
    value === null ||
    (typeof value === 'string' &&
      /^\d+(?:\.\d+)*$/.test(value) &&
      value.length <= 32);
  const identifierFields = {
    gtin: /^(?:\d{8}|\d{12,14})$/,
    lot: /^[A-Za-z0-9!"%&'()*+,./:;<=>?_-]{1,20}$/,
    expiry: /^\d{2}\/\d{2}\/20\d{2}$/
  };
  const validIdentifier = (value, shape) =>
    typeof value === 'string' && shape.test(value);
  const identifiers = (data) =>
    Object.fromEntries(
      Object.entries(identifierFields).map(([key, shape]) => [
        key,
        validIdentifier(data?.[key], shape) ? data[key] : null
      ])
    );
  const validIdentifiers = (data) =>
    data &&
    Object.keys(data).length === Object.keys(identifierFields).length &&
    Object.entries(identifierFields).every(
      ([key, shape]) =>
        Object.hasOwn(data, key) &&
        (data[key] === null || validIdentifier(data[key], shape))
    );

  const validBarcode = (value) =>
    typeof value === 'string' &&
    value.length <= 128 &&
    /^(?:01\d{14}|17\d{6}|10[!-~]|21[!-~])[!-~\x1d]*$/.test(value);

  function completeParsedBarcode(raw, parsed) {
    const normalized = globalThis.VaxLinkGS1Parser.normalizeGS1BarcodeText(raw);
    if (
      parsed.packagingComponent ||
      !validBarcode(normalized) ||
      !validIdentifier(parsed.lot, identifierFields.lot) ||
      (parsed.serial && !validIdentifier(parsed.serial, identifierFields.lot))
    )
      return '';

    // Parsing can recover by skipping unknown fields. Keep the barcode only
    // when all its non-separator characters belong to recognized fields.
    const fixedLength = (parsed.gtin ? 16 : 0) + (parsed.expiry ? 8 : 0);
    const lotLength = 2 + parsed.lot.length;
    const serialLength = parsed.serial === null ? 0 : 2 + parsed.serial.length;
    return normalized.replace(/\x1d/g, '').length ===
      fixedLength + lotLength + serialLength
      ? normalized
      : '';
  }

  function barcode(raw, result, parsed, error) {
    if (result === 'parsed')
      return {
        result,
        identifiers: identifiers(parsed),
        barcode: completeParsedBarcode(raw, parsed)
      };

    const input = String(raw ?? '');
    const scanner = globalThis.VaxLinkGS1Parser;
    const payload = input.trim().replace(/^\][A-Za-z]\d/, '');
    // The parser can recover from surrounding junk. In an unreadable scan,
    // only take fixed fields that start at an explicit leading AI boundary.
    const [, gtin, expiry] =
      /^(?:(?:\(01\)|01)(\d{14})[\x1d\t\r\n]*)?(?:(?:\(17\)|17)(\d{6}))?/.exec(
        payload
      );
    const reason =
      result === 'missing_lot'
        ? scanner.missingLotReason(input, parsed)
        : malformedReason(error?.barcodeReason)
          ? error.barcodeReason
          : 'unreadable';
    return {
      result,
      reason,
      inputLength: input.length,
      identifiers: identifiers({
        gtin:
          reason === 'retail_barcode'
            ? payload
            : scanner.isRetailBarcode(gtin)
              ? gtin
              : null,
        expiry: scanner.formatDate(expiry)
      })
    };
  }

  function lookup(
    parsed,
    response,
    result = globalThis.VaxLinkActivityEvents.lookupResult(response)
  ) {
    const version = response?.catalogueVersion;
    const ruleIndexes =
      response?.nvc_product_status === 'resolved'
        ? globalThis.VaxLinkPanoramaAgentMapping.evaluate(response).ruleIndexes
        : [];
    return {
      result,
      catalogueVersion: catalogueVersion(version) ? version : null,
      identifiers: identifiers(parsed),
      ...lookupEvidence(response),
      ...(ruleIndexes.length && { ruleIndexes })
    };
  }

  // Keep the catalogue evidence on the lookup event that already belongs to this
  // scan. Older saved Debug events can omit these fields.
  const conceptCode = (value) =>
    typeof value === 'string' && /^\d{6,18}$/.test(value);
  const evidenceFields = {
    overlayVersion: (value) => value !== null && catalogueVersion(value),
    nvc_product_status: choices(
      'resolved',
      'ambiguous',
      'unidentified',
      'unavailable'
    ),
    nvc_lot_status: choices(
      'matched',
      'missing',
      'conflict',
      'ambiguous',
      'unavailable'
    ),
    nvc_product_source: choices(
      'gtin',
      'lot',
      'gtin_correction',
      'gtin_supplement',
      'lot_correction',
      'lot_addition',
      'gtin_lot'
    ),
    nvc_lot_source: choices('lot_correction', 'lot_addition'),
    nvc_concept_code: conceptCode,
    nvc_generic_code: conceptCode,
    nvc_gtin_din: (value) => typeof value === 'string' && /^\d{8}$/.test(value),
    nvc_candidate_codes: (value) =>
      Array.isArray(value) &&
      value.length > 0 &&
      value.length <= 16 &&
      value.every(conceptCode)
  };
  function lookupEvidence(response) {
    return Object.fromEntries(
      Object.entries(evidenceFields)
        .filter(([key, accepts]) => accepts(response?.[key]))
        .map(([key]) => [key, response[key]])
    );
  }

  function barcodeEventFields(row) {
    const parsed = row.result === 'parsed';
    return {
      result: choices('parsed', 'malformed', 'missing_lot'),
      identifiers: (data) =>
        validIdentifiers(data) &&
        (parsed ||
          (data.lot === null &&
            (data.gtin === null ||
              globalThis.VaxLinkGS1Parser.isRetailBarcode(data.gtin)))),
      ...(parsed
        ? { barcode: (value) => value === '' || validBarcode(value) }
        : {
            reason:
              row.result === 'missing_lot' ? missingLotReason : malformedReason,
            // JavaScript string length is measured in UTF-16 code units.
            inputLength: (value) => Number.isSafeInteger(value) && value >= 0
          })
    };
  }

  const requiredLookupFields = {
    result: choices(
      'found',
      'product_only',
      'ambiguous',
      'conflict',
      'not_found',
      'incomplete',
      'initializing',
      'invalid',
      'unavailable',
      'not_attempted',
      'no_lot',
      'skipped_expired'
    ),
    catalogueVersion,
    identifiers: validIdentifiers
  };

  function lookupEventFields(row) {
    return {
      ...requiredLookupFields,
      ...Object.fromEntries(
        Object.entries(evidenceFields).filter(([key]) =>
          Object.hasOwn(row, key)
        )
      ),
      ...(Object.hasOwn(row, 'ruleIndexes') && {
        ruleIndexes: (values) =>
          Array.isArray(values) &&
          values.length > 0 &&
          values.length <= globalThis.VAXLINK_PANORAMA_AGENT_RULES.length &&
          Array.from(values).every(
            (value, index) =>
              Number.isInteger(value) &&
              value >= 0 &&
              value < globalThis.VAXLINK_PANORAMA_AGENT_RULES.length &&
              (!index || value > values[index - 1])
          )
      })
    };
  }

  const scanRouting = {
    workflow: choices('immunization', 'inventory'),
    form: choices(
      null,
      'unknown',
      'provider_single',
      'non_provider_single',
      'multiple_grid',
      'multiple_detail'
    ),
    formBlockedBy: choices(
      null,
      'form_missing_or_ambiguous',
      'conflicting_controls',
      'detail_controls_not_visible',
      'conflicting_titles',
      'unrecognized_title',
      'controls_unavailable',
      'agent_control_unavailable',
      'date_control_unavailable',
      'panorama_busy',
      'no_grid_rows',
      'already_has_vaccine'
    ),
    chartReady: choices(true, false),
    formReady: choices(true, false),
    singleAutofill: choices(true, false),
    gridAutofill: choices(true, false)
  };

  const scanResponseOutcomes = [
    'missing_lot',
    'parse_error',
    'expired',
    'grid_added'
  ];
  const validScanOutcome = choices(
    ...scanResponseOutcomes,
    'duplicate_ignored',
    'tray_saved',
    'awaiting_verification'
  );

  function scanOutcome(response, savedToTray = false) {
    if (response?.duplicate_ignored) return 'duplicate_ignored';
    if (response?.pending) return 'awaiting_verification';
    if (scanResponseOutcomes.includes(response?.status)) return response.status;
    if (savedToTray) return 'tray_saved';
  }

  globalThis.VaxLinkBarcodeDebug = Object.freeze({
    scanRouting,
    scanOutcome,
    validScanOutcome,
    barcode,
    lookup,
    barcodeEventFields,
    lookupEventFields
  });
})();
