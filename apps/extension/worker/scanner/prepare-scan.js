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

function buildQueueRecordFromParsed(data, rawBarcode, context = {}) {
  const { queueRecordVaccineFields } = globalThis.VaxLinkScanData;
  const { positiveDoseCount } = globalThis.VaxLinkTrayDoses;
  const totalDoses = positiveDoseCount(data.total_doses);
  const inventoryExpiry =
    data.inventory_expiry || data.expiry || data.nvc_lot_expiry || '';
  const expiryStatus =
    globalThis.VaxLinkExpiryDate.getVaccineExpiryStatus(data);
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
    ...queueRecordVaccineFields(data, data.din),
    barcode_expiry: barcodeExpiry,
    inventory_expiry: inventoryExpiry,
    nvc_lot_expiry: data.nvc_lot_expiry || '',
    expiry_flag: expiryStatus.flag || '',
    expiry_days_remaining: expiryStatus.daysRemaining ?? '',
    expiry_source: expirySource,
    total_doses: totalDoses,
    remaining_doses:
      positiveDoseCount(data.remaining_doses) ?? positiveDoseCount(totalDoses),
    ...context
  };
}

async function prepareScannerQueueRecord(scan, mode, options) {
  const parser = globalThis.VaxLinkGS1Parser;
  if (!parser || typeof parser.parseGS1Barcode !== 'function') {
    throw new Error('VaxLink GS1 parser is not loaded');
  }

  const immunization = mode === 'multiple';
  const review = immunization || options.reviewOnly === true;
  const diagnostics = globalThis.VaxLinkBarcodeDebug;
  let parsed;
  let status;
  let invalid;
  let productOnly = false;
  try {
    const retail = review && parser.isRetailBarcode(scan.rawText);
    parsed =
      retail && !options.fromReview ? {} : parser.parseGS1Barcode(scan.rawText);
    productOnly =
      !immunization && parser.isProductOnlyBarcode(scan.rawText, parsed);
    if (
      (review || parsed.packagingComponent) &&
      !productOnly &&
      (retail || !String(parsed.lot || '').trim())
    ) {
      status = 'missing_lot';
      invalid = diagnostics.barcode(scan.rawText, 'missing_lot', parsed);
    }
  } catch (error) {
    invalid = diagnostics.barcode(scan.rawText, 'malformed', null, error);
    if (!review && scan.device?.profileId !== LIVE_SSI_PROFILE_ID) {
      recordScannerQueueLookup(
        mode,
        diagnostics.lookup(invalid.identifiers, null, 'not_attempted'),
        invalid
      );
      throw error;
    }
    status = 'parse_error';
  }
  const recordLookup = (response, result, usage) =>
    recordScannerQueueLookup(
      mode,
      diagnostics.lookup(
        parsed?.lot ? parsed : (invalid?.identifiers ?? parsed),
        response,
        result
      ),
      invalid,
      usage
    );
  const rejection = status
    ? {
        status,
        ...(status === 'missing_lot' && { barcodeReason: invalid.reason })
      }
    : null;
  if (rejection && !options.fromReview) {
    recordLookup(null, status === 'missing_lot' ? 'no_lot' : 'not_attempted', {
      workflow: mode,
      source: scan.source
    });
    return { rejection };
  }

  parsed ??= {};
  parsed.scanned_at = scan.capturedAt || new Date().toISOString();

  parsed.barcode_expiry = parsed.expiry || '';
  if (!parsed.lot && parsed.gtin) parsed.barcode_lot_missing = true;
  const barcodeExpired =
    immunization && VaxLinkExpiryDate.isExpiredVaccine(parsed);
  if (
    options.lookupSnapshot?.nvc_product_status ||
    (options.lookupSnapshot && !productOnly)
  ) {
    Object.assign(parsed, options.lookupSnapshot);
  } else if (!parsed.lot && !productOnly) {
    recordLookup(null, status === 'parse_error' ? 'not_attempted' : 'no_lot');
  } else {
    let vaccineInfo;
    try {
      vaccineInfo = await lookupVaccineInfo(parsed.lot, {
        gtin: parsed.gtin,
        // An expired barcode only needs catalogue information for feedback.
        waitForDownload:
          immunization && options.reviewOnly !== true && !barcodeExpired
      });
    } catch (error) {
      if (!barcodeExpired) throw error;
    } finally {
      recordLookup(vaccineInfo);
    }
    globalThis.VaxLinkScanData.applyScannerLookup(parsed, vaccineInfo);
  }

  const draft = buildQueueRecordFromParsed(
    parsed,
    scan.rawText,
    options.fromReview ? { scanned_at: scan.capturedAt || '' } : options.context
  );
  const expiry = globalThis.VaxLinkExpiryDate.expiredVaccineDate(draft);
  const { expiryExtensionNotice, verifiedVaccineFields } =
    globalThis.VaxLinkScanData;
  if (expiry) draft.expiry_flag = 'expired';
  return {
    record: draft,
    ...(rejection && { rejection }),
    ...(immunization &&
      expiry && {
        rejection: {
          status: 'expired',
          lot: draft.lot,
          expiry,
          ...((draft.nvc_product_status === 'resolved' ||
            expiryExtensionNotice(draft)) && {
            vaccine: verifiedVaccineFields(draft)
          })
        }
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
        inReceiptOrder: options.reviewOnly === true,
        rememberScan: !options.fromReview && !options.context?.lock_session_id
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
