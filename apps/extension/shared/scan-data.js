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
      'gtin_supplement',
      'lot_correction',
      'gtin_lot'
    ],
    nvc_lot_source: ['lot_correction', 'lot_addition'],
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
  const resolutionKeys = [
    ...Object.keys(statusValues),
    ...identityFields,
    'nvc_candidate_codes',
    'nvc_passive_immunizing_agent'
  ];
  const extensionDates = ['nvc_original_expiry', 'nvc_extension_approved'];
  const lookupTextFields = [
    ...productFields,
    'name',
    'drug_code',
    'nvc_catalogue_version',
    'nvc_lot_expiry',
    'lookup_error',
    'lookup_error_category'
  ];

  function hasResolutionEvidence(data) {
    return !!data && resolutionKeys.some((field) => Object.hasOwn(data, field));
  }

  function resolutionFields(data) {
    const fields = {};
    for (const [field, values] of Object.entries(statusValues)) {
      if (values.includes(data?.[field])) fields[field] = data[field];
    }
    // Keep an explicit block when an imported record has incomplete fields.
    if (hasResolutionEvidence(data)) {
      fields.nvc_product_status ??= 'unidentified';
      fields.nvc_lot_status ??= 'unavailable';
    }
    for (const field of identityFields) {
      if (validIdentifier(data?.[field])) fields[field] = data[field];
    }
    const passive = data?.nvc_passive_immunizing_agent;
    if (
      fields.nvc_product_status === 'resolved' &&
      Object.hasOwn(data, 'nvc_passive_immunizing_agent')
    ) {
      fields.nvc_passive_immunizing_agent =
        typeof passive === 'boolean' ? passive : null;
    }
    if (Array.isArray(data?.nvc_candidate_codes)) {
      fields.nvc_candidate_codes = [
        ...new Set(
          data.nvc_candidate_codes.slice(0, 32).filter(validIdentifier)
        )
      ].sort();
    }
    if (
      fields.nvc_product_status === 'resolved' &&
      fields.nvc_lot_status === 'matched'
    ) {
      for (const field of extensionDates) {
        if (
          typeof data[field] === 'string' &&
          root.VaxLinkExpiryDate.parseDateToLocal(data[field])
        )
          fields[field] = data[field];
      }
    }
    return fields;
  }

  function conflictingExpiryDates(data) {
    const dates = new Map();
    for (const [label, value] of [
      ['Barcode expiry', data.barcode_expiry],
      ['Catalogue expiry', data.nvc_lot_expiry],
      ['Recorded expiry', data.expiry],
      ['Recorded expiry', data.inventory_expiry]
    ]) {
      const date = root.VaxLinkExpiryDate.formatExpiryDate(value);
      if (date && !dates.has(date)) dates.set(date, label);
    }
    return dates.size > 1
      ? [...dates]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([date, label]) => `${label} ${date}`)
          .join(' · ')
      : '';
  }

  function expiryExtensionNotice(data, today = new Date()) {
    if (
      !data?.nvc_original_expiry ||
      !data.lot ||
      data.nvc_lot_status !== 'matched' ||
      data.nvc_product_status !== 'resolved'
    )
      return '';
    const { parseDateToLocal, formatExpiryDate, daysUntil } =
      root.VaxLinkExpiryDate;
    const approved = parseDateToLocal(data.nvc_extension_approved);
    const original = parseDateToLocal(data.nvc_original_expiry);
    const current = parseDateToLocal(data.nvc_lot_expiry);
    if (
      !original ||
      !current ||
      daysUntil(current, today) < 0 ||
      current <= original
    )
      return '';
    const catalogue = data.nvc_catalogue_version
      ? `National Vaccine Catalogue ${data.nvc_catalogue_version}`
      : 'The vaccine catalogue used for this lookup';
    const previous = formatExpiryDate(data.nvc_original_expiry);
    const revised = formatExpiryDate(data.nvc_lot_expiry);
    const printed = formatExpiryDate(data.barcode_expiry);
    const update =
      approved && daysUntil(approved, today) <= 0
        ? 'an approved expiry extension'
        : 'a revised expiry';
    const printedDetail = printed ? ` Barcode expiry ${printed}.` : '';
    return `${catalogue} listed ${update} for lot ${data.lot}. Original catalogue expiry ${previous}. Revised catalogue expiry ${revised}.${printedDetail}`;
  }

  function validIdentifier(value) {
    return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,32}$/.test(value);
  }

  function productUseIssue(data) {
    if (data?.barcode_lot_missing === true)
      return 'This barcode has no lot number. Scan the 2D barcode with the lot number before entering it.';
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
    if (hasResolutionEvidence(data) && !hasUsableProductIdentity(data))
      return 'The saved vaccine details are incomplete. Verify the vaccine and lot before entering it.';
    return '';
  }

  function hasUsableProductIdentity(data) {
    if (
      data.nvc_product_status !== 'resolved' ||
      !statusValues.nvc_product_source.includes(data.nvc_product_source) ||
      !['matched', 'missing'].includes(data.nvc_lot_status) ||
      ![data.tradename, data.generic_name].some(
        (value) => typeof value === 'string' && value.trim()
      )
    )
      return false;
    // Equivalent catalogue concepts can share one clinical identity without
    // claiming that the barcode identified a particular tradename concept.
    return (
      validIdentifier(data.nvc_concept_code) ||
      (validIdentifier(data.nvc_generic_code) &&
        Array.isArray(data.nvc_candidate_codes) &&
        new Set(data.nvc_candidate_codes.slice(0, 32).filter(validIdentifier))
          .size > 1)
    );
  }

  function applyScannerLookup(parsed, result) {
    if (!result) return;
    for (const field of extensionDates) delete parsed[field];
    if (hasResolutionEvidence(result)) {
      for (const field of resolutionKeys) delete parsed[field];
    }
    const evidence = resolutionFields(result);
    Object.assign(parsed, evidence);
    parsed.nvc_catalogue_version =
      result.nvc_catalogue_version ?? result.catalogueVersion;
    parsed.nvc_lot_expiry =
      !evidence.nvc_lot_status || evidence.nvc_lot_status === 'matched'
        ? result.lot_expiry
        : '';
    parsed.lookup_error = result.error || '';
    parsed.lookup_error_category = result.errorCategory || '';
    parsed.nvc_lot_matched = evidence.nvc_lot_status
      ? evidence.nvc_lot_status === 'matched'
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
      if (
        typeof value === 'string' &&
        (field === 'barcode_expiry' || value.trim()) &&
        value.length <= 240
      )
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
    return safeVaccineFields(data, lookupTextFields);
  }

  function verifiedVaccineFields(data) {
    const fields = safeVaccineFields(data, [
      ...lookupTextFields,
      'lot',
      'gtin',
      'scanned_at',
      'barcode_expiry',
      'inventory_expiry',
      'expiry',
      'expiry_source'
    ]);
    if (data?.barcode_lot_missing === true) fields.barcode_lot_missing = true;
    return fields;
  }

  function queueRecordVaccineFields(data, fallbackName) {
    const evidence = resolutionFields(data);
    return {
      ...(data.barcode_lot_missing === true && { barcode_lot_missing: true }),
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
      nvc_lot_matched: evidence.nvc_lot_status
        ? evidence.nvc_lot_status === 'matched'
        : data.nvc_lot_matched === true,
      ...evidence
    };
  }

  function buildQueueRecord(
    data,
    rawBarcode,
    { id = root.crypto.randomUUID(), fallbackName = data.din, ...context } = {}
  ) {
    const { positiveDoseCount } = root.VaxLinkTrayDoses;
    const totalDoses = positiveDoseCount(data.total_doses);
    const barcodeExpiry = data.barcode_expiry ?? data.expiry ?? '';
    const expiry = root.VaxLinkExpiryDate.getVaccineExpiryStatus(data);
    return {
      id,
      scanned_at: data.scanned_at || new Date().toISOString(),
      raw_barcode: rawBarcode || '',
      ...queueRecordVaccineFields(data, fallbackName),
      barcode_expiry: barcodeExpiry,
      inventory_expiry:
        data.inventory_expiry ||
        barcodeExpiry ||
        data.expiry ||
        data.nvc_lot_expiry ||
        '',
      nvc_lot_expiry: data.nvc_lot_expiry || '',
      expiry_flag: data.expiry_flag === 'expired' ? 'expired' : expiry.flag,
      expiry_days_remaining: expiry.daysRemaining ?? '',
      expiry_source:
        data.expiry_source ||
        (barcodeExpiry ? 'barcode' : data.nvc_lot_expiry ? 'nvc' : 'none'),
      total_doses: totalDoses,
      remaining_doses:
        data.remaining_doses === 0
          ? 0
          : (positiveDoseCount(data.remaining_doses) ?? totalDoses),
      ...context
    };
  }

  function barcodeHelp(status, reason) {
    const title =
      status !== 'missing_lot'
        ? 'This barcode could not be read'
        : reason === 'packaging_component'
          ? 'This packaging barcode has no lot number'
          : 'This barcode has no lot number';
    return {
      title,
      detail:
        'Scan the 2D package barcode that includes the lot number. Look on the vaccine vial, prefilled syringe, or carton. You can also verify the lot on the label and enter it in Panorama.'
    };
  }

  root.VaxLinkScanData = Object.freeze({
    applyScannerLookup,
    expiryExtensionNotice,
    conflictingExpiryDates,
    productUseIssue,
    scannerLookupSnapshot,
    verifiedVaccineFields,
    queueRecordVaccineFields,
    buildQueueRecord,
    barcodeHelp
  });
})(globalThis);
