function normalizeScanEvent(scan) {
  const rawText = String(scan?.rawText || '').trim();
  if (!rawText) {
    throw new Error('Scan event missing raw text');
  }
  return {
    type: 'vaxlink.scan',
    rawText,
    source: scan?.source || 'unknown',
    device: scan?.device || null,
    rawBytesHex: String(scan?.rawBytesHex || ''),
    capturedAt: scan?.capturedAt || new Date().toISOString()
  };
}

function getQueueStorageKeyForWorkflow(mode) {
  if (mode === 'multiple') return MULTIPLE_INJECT_QUEUE_KEY;
  if (mode === 'inventory') return INVENTORY_BATCH_KEY;
  return '';
}

function getPositiveInt(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback;
  const parsed = Number.parseInt(String(value).trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function mergeVaccineInfoIntoParsed(parsed, vaccineInfo) {
  if (!parsed || !vaccineInfo) return;
  parsed.nvc_lot_matched = true;
  parsed.tradename = vaccineInfo.tradename;
  parsed.generic_name = vaccineInfo.generic_name;
  parsed.disease = vaccineInfo.disease;
  parsed.antigen = vaccineInfo.antigen;
  parsed.manufacturer = vaccineInfo.manufacturer;
  parsed.nvc_lot_expiry = vaccineInfo.lot_expiry;
  parsed.din = vaccineInfo.din;
  parsed.route = vaccineInfo.route;
  parsed.strength = vaccineInfo.strength;
  parsed.dose_value = vaccineInfo.dose_value;
  parsed.dose_unit = vaccineInfo.dose_unit;
  parsed.drug_code = vaccineInfo.din;
  parsed.nvc_override = vaccineInfo.nvc_override || null;
  parsed.name =
    vaccineInfo.generic_name || vaccineInfo.tradename || vaccineInfo.din;

  if (!parsed.lot && vaccineInfo.lot_number) {
    parsed.lot = vaccineInfo.lot_number;
  }
  if (!parsed.expiry && vaccineInfo.lot_expiry) {
    parsed.expiry = vaccineInfo.lot_expiry || parsed.expiry;
  }
}

function buildQueueRecordFromParsed(data, rawBarcode, context = {}) {
  const totalDoses = getPositiveInt(data.total_doses, null);
  const fallbackDose = getPositiveInt(totalDoses, null);
  const inventoryExpiry =
    data.inventory_expiry || data.expiry || data.nvc_lot_expiry || '';
  const expiryStatus =
    globalThis.VaxLinkExpiryDate.getExpiryStatus(inventoryExpiry);
  const barcodeExpiry = data.barcode_expiry ?? data.expiry ?? '';
  const expirySource = barcodeExpiry
    ? 'barcode'
    : data.nvc_lot_expiry
      ? 'nvc'
      : data.expiry_source || 'none';

  return {
    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    scanned_at: data.scanned_at || new Date().toISOString(),
    raw_barcode: rawBarcode || '',
    name: data.name || data.generic_name || data.tradename || data.din || '',
    tradename: data.tradename || '',
    generic_name: data.generic_name || '',
    disease: data.disease || '',
    antigen: data.antigen || '',
    manufacturer: data.manufacturer || '',
    gtin: data.gtin || '',
    lot: data.lot || '',
    serial: data.serial || '',
    barcode_expiry: barcodeExpiry,
    inventory_expiry: inventoryExpiry,
    nvc_lot_expiry: data.nvc_lot_expiry || '',
    expiry_flag: expiryStatus.flag || '',
    expiry_days_remaining: expiryStatus.daysRemaining ?? '',
    expiry_source: expirySource,
    route: data.route || '',
    strength: data.strength || '',
    dose_value: data.dose_value || '',
    dose_unit: data.dose_unit || '',
    total_doses: totalDoses,
    remaining_doses: getPositiveInt(data.remaining_doses, fallbackDose),
    dose_tracking: data.dose_tracking || 'manual',
    din: data.din || '',
    drug_code: data.drug_code || data.din || '',
    lookup_error: data.lookup_error || '',
    lookup_error_category: data.lookup_error_category || '',
    nvc_catalogue_version: data.nvc_catalogue_version || '',
    nvc_lot_matched: data.nvc_lot_matched === true,
    ...context
  };
}

async function prepareScannerQueueRecord(scan, mode, options) {
  const parser = globalThis.VaxLinkGS1Parser;
  if (!parser || typeof parser.parseGS1Barcode !== 'function') {
    throw new Error('VaxLink GS1 parser is not loaded');
  }

  const immunization = mode === 'multiple' && options.inventoryCapture !== true;
  const requireLot = immunization || options.reviewOnly === true;
  let parsed;
  let status;
  try {
    const retail = requireLot && parser.isRetailBarcode(scan.rawText);
    parsed =
      retail && !options.fromReview ? {} : parser.parseGS1Barcode(scan.rawText);
    if (requireLot && (retail || !String(parsed.lot || '').trim()))
      status = 'missing_lot';
  } catch (error) {
    if (!requireLot && scan.device?.profileId !== LIVE_SSI_PROFILE_ID)
      throw error;
    status = 'parse_error';
  }
  if (status && !options.fromReview) {
    void logAnalyticsEvent(
      status === 'missing_lot' ? 'barcode_missing_lot' : status,
      { workflow: mode, source: scan.source }
    ).catch(() => {});
    return { rejection: { status } };
  }

  parsed ??= {};
  parsed.scanned_at = scan.capturedAt || new Date().toISOString();

  parsed.barcode_expiry = parsed.expiry || '';
  if (
    parsed.lot &&
    !(immunization && globalThis.VaxLinkExpiryDate.isExpiredVaccine(parsed))
  ) {
    const vaccineInfo = await lookupVaccineInfo(parsed.lot, {
      gtin: parsed.gtin,
      waitForDownload: immunization && options.reviewOnly !== true
    });
    parsed.nvc_catalogue_version = vaccineInfo.catalogueVersion;
    if (!vaccineInfo.error) {
      mergeVaccineInfoIntoParsed(parsed, vaccineInfo);
    } else {
      parsed.lookup_error = vaccineInfo.error;
      parsed.lookup_error_category = vaccineInfo.errorCategory;
      parsed.nvc_lot_expiry = vaccineInfo.lot_expiry;
    }
  }

  const draft = buildQueueRecordFromParsed(
    parsed,
    scan.rawText,
    options.fromReview ? { scanned_at: scan.capturedAt || '' } : options.context
  );
  const expiry = globalThis.VaxLinkExpiryDate.expiredVaccineDate(draft);
  if (expiry) draft.expiry_flag = 'expired';
  return {
    record: draft,
    ...(status && { rejection: { status } }),
    ...(immunization &&
      expiry && {
        rejection: { status: 'expired', lot: draft.lot, expiry }
      })
  };
}

async function saveScannerScanToWorkflowQueue(scan, mode, options = {}) {
  const storageKey = getQueueStorageKeyForWorkflow(mode);
  if (!storageKey) return null;
  const prepared = await prepareScannerQueueRecord(scan, mode, options);
  if (!prepared.record) return prepared;
  const record = prepared.rejection
    ? prepared.record
    : await appendQueueRecord(storageKey, prepared.record, {
        preserveEveryScan: options.preserveEveryScan === true,
        inReceiptOrder: options.reviewOnly === true
      });
  // Usage counts can finish independently of the scanner acknowledgement.
  const expiryFlag = record.expiry_flag;
  const activity = {
    workflow: mode,
    source: scan.source || 'web-serial',
    vaccineLabel: globalThis.vaxlinkVaccineLabel(record),
    manufacturer: record.manufacturer || '',
    expiryFlag
  };
  void logAnalyticsEvent('scan_captured', activity).catch(() => {});
  if (!prepared.rejection && !record.duplicate_ignored) {
    void logAnalyticsEvent('queue_saved', {
      ...activity,
      queue: mode === 'inventory' ? 'inventory' : 'multiple',
      queueSizeAfter: record.queueSizeAfter || 0
    }).catch(() => {});
  }

  if (prepared.rejection) return { rejection: prepared.rejection };
  return {
    queuedToWorkflow: true,
    workflow: mode,
    storageKey,
    record
  };
}
