(function attachScanData(root) {
  const productFields = [
    'tradename',
    'generic_name',
    'disease',
    'antigen',
    'manufacturer',
    'din',
    'route',
    'strength',
    'dose_value',
    'dose_unit'
  ];
  const statusValues = {
    nvc_product_status: [
      'resolved',
      'ambiguous',
      'unidentified',
      'unavailable'
    ],
    nvc_product_source: [
      'gtin',
      'lot',
      'gtin_correction',
      'lot_correction',
      'gtin_lot'
    ],
    nvc_lot_status: [
      'matched',
      'missing',
      'ambiguous',
      'conflict',
      'unavailable'
    ]
  };
  const identityFields = [
    'nvc_concept_code',
    'nvc_generic_code',
    'nvc_gtin_din'
  ];

  function resolutionFields(data) {
    const fields = {};
    for (const [field, values] of Object.entries(statusValues)) {
      if (values.includes(data?.[field])) fields[field] = data[field];
    }
    for (const field of identityFields) {
      if (validIdentifier(data?.[field])) fields[field] = data[field];
    }
    if (Array.isArray(data?.nvc_candidate_codes)) {
      fields.nvc_candidate_codes = [
        ...new Set(
          data.nvc_candidate_codes.slice(0, 32).filter(validIdentifier)
        )
      ].sort();
    }
    return fields;
  }

  function validIdentifier(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(value);
  }

  function productUseIssue(data) {
    if (data?.nvc_lot_status === 'conflict')
      return 'The barcode product and catalogue lot disagree. Verify the vaccine and lot before entering it.';
    if (data?.nvc_product_status === 'ambiguous')
      return 'The catalogue could not determine the vaccine presentation. Verify the vaccine before entering it.';
    if (data?.nvc_lot_status === 'ambiguous')
      return 'More than one catalogue record could match this lot. Verify the vaccine and lot before entering it.';
    if (data?.nvc_product_status === 'unavailable')
      return 'The vaccine catalogue is unavailable. Verify the vaccine before entering it.';
    if (data?.nvc_product_status === 'unidentified')
      return 'The catalogue could not identify this vaccine. Verify the vaccine before entering it.';
    if (
      data?.nvc_product_status === 'resolved' &&
      !String(data.lot || '').trim()
    )
      return 'This barcode has no lot number. Scan the 2D barcode with the lot number before entering it.';
    return '';
  }

  function applyScannerLookup(parsed, result) {
    if (!result) return;
    if (result.nvc_product_status) {
      for (const field of [
        ...Object.keys(statusValues),
        ...identityFields,
        'nvc_candidate_codes'
      ])
        delete parsed[field];
    }
    Object.assign(parsed, resolutionFields(result));
    parsed.nvc_catalogue_version =
      result.nvc_catalogue_version ?? result.catalogueVersion;
    parsed.nvc_lot_expiry =
      !result.nvc_lot_status || result.nvc_lot_status === 'matched'
        ? result.lot_expiry
        : '';
    parsed.lookup_error = result.error || '';
    parsed.lookup_error_category = result.errorCategory || '';
    parsed.nvc_lot_matched = result.nvc_lot_status
      ? result.nvc_lot_status === 'matched'
      : !result.error;
    if (result.error && !result.nvc_product_status) return;
    for (const field of productFields) parsed[field] = result[field] || '';
    parsed.drug_code = parsed.din;
    parsed.nvc_override = result.nvc_override || null;
    parsed.name =
      parsed.generic_name ||
      parsed.tradename ||
      parsed.din ||
      result.name ||
      '';
  }

  function safeVaccineFields(data, fields) {
    const result = resolutionFields(data);
    for (const field of fields) {
      const value = data?.[field];
      if (typeof value === 'string' && value.trim() && value.length <= 240)
        result[field] = value.trim();
    }
    if (result.nvc_lot_status) {
      result.nvc_lot_matched = result.nvc_lot_status === 'matched';
      if (!result.nvc_lot_matched) delete result.nvc_lot_expiry;
    } else if (typeof data?.nvc_lot_matched === 'boolean')
      result.nvc_lot_matched = data.nvc_lot_matched;
    return result;
  }

  function scannerLookupSnapshot(data) {
    return safeVaccineFields(data, [
      ...productFields,
      'name',
      'drug_code',
      'nvc_catalogue_version',
      'nvc_lot_expiry',
      'lookup_error',
      'lookup_error_category'
    ]);
  }

  function verifiedVaccineFields(data) {
    return {
      ...scannerLookupSnapshot(data),
      ...safeVaccineFields(data, [
        'lot',
        'gtin',
        'scanned_at',
        'inventory_expiry',
        'expiry',
        'expiry_source'
      ]),
      ...(typeof data?.barcode_expiry === 'string' &&
        data.barcode_expiry.length <= 240 && {
          barcode_expiry: data.barcode_expiry
        })
    };
  }

  function queueRecordVaccineFields(data, fallbackName) {
    return {
      name:
        data.name || data.generic_name || data.tradename || fallbackName || '',
      tradename: data.tradename || '',
      generic_name: data.generic_name || '',
      disease: data.disease || '',
      antigen: data.antigen || '',
      manufacturer: data.manufacturer || '',
      gtin: data.gtin || '',
      lot: data.lot || '',
      serial: data.serial || '',
      route: data.route || '',
      strength: data.strength || '',
      dose_value: data.dose_value || '',
      dose_unit: data.dose_unit || '',
      dose_tracking: data.dose_tracking || 'manual',
      din: data.din || '',
      drug_code: data.drug_code || data.din || '',
      lookup_error: data.lookup_error || '',
      lookup_error_category: data.lookup_error_category || '',
      nvc_catalogue_version: data.nvc_catalogue_version || '',
      nvc_lot_matched: data.nvc_lot_status
        ? data.nvc_lot_status === 'matched'
        : data.nvc_lot_matched === true,
      ...resolutionFields(data)
    };
  }

  root.VaxLinkScanData = Object.freeze({
    applyScannerLookup,
    productUseIssue,
    scannerLookupSnapshot,
    verifiedVaccineFields,
    queueRecordVaccineFields
  });
})(globalThis);
