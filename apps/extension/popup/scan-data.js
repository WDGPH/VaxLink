import { writeOutput, sendRuntimeMessage } from './browser.js';
import { logAnalyticsEvent } from './activity.js';
import { parseInputData } from '../popup-parser.js';
import '../shared/scan-data.js';

function showBarcodeHelp(status) {
  const message =
    status === 'missing_lot'
      ? 'This barcode has no lot number.'
      : 'This barcode could not be read.';
  writeOutput(
    `${message} Scan the 2D barcode with the lot number on the package, vial, or prefilled syringe.`,
    'error'
  );
}

function parseImmunizationInput(raw, workflow, source) {
  let status;
  try {
    const parsed = globalThis.VaxLinkGS1Parser.isRetailBarcode(raw)
      ? {}
      : parseInputData(raw);
    if (String(parsed.lot || '').trim()) return parsed;
    status = 'missing_lot';
  } catch (_) {
    status = 'parse_error';
  }
  logAnalyticsEvent(status === 'missing_lot' ? 'barcode_missing_lot' : status, {
    workflow,
    source
  });
  showBarcodeHelp(status);
  return null;
}

async function lookupVaccineInfo(lot, gtin, waitForDownload) {
  const message = { action: 'lookupVaccineInfo', lot, waitForDownload };
  if (gtin) {
    message.gtin = gtin;
  }
  return sendRuntimeMessage(message);
}

async function enrichParsedData(baseData, mode) {
  const merged = { ...baseData, barcode_expiry: baseData.expiry || '' };
  if (!baseData.lot && baseData.gtin) merged.barcode_lot_missing = true;
  let vaccineInfo = null;

  if (baseData.lot) {
    try {
      vaccineInfo = await lookupVaccineInfo(
        baseData.lot,
        baseData.gtin,
        mode !== 'inventory'
      );
    } catch (error) {
      vaccineInfo = {
        error: error.message || 'Lookup failed',
        errorCategory: 'unavailable'
      };
    }
  }
  const { applyScannerLookup, productUseIssue } = globalThis.VaxLinkScanData;
  applyScannerLookup(merged, vaccineInfo);
  const expiryStatus =
    globalThis.VaxLinkExpiryDate.getVaccineExpiryStatus(merged);
  merged.inventory_expiry = merged.expiry || merged.nvc_lot_expiry || null;
  merged.expiry_flag = expiryStatus.flag;
  merged.expiry_days_remaining = expiryStatus.daysRemaining;
  merged.expiry_source = merged.barcode_expiry
    ? 'barcode'
    : merged.nvc_lot_expiry
      ? 'nvc'
      : 'none';

  const event = merged.nvc_lot_matched
    ? 'lookup_success'
    : merged.lookup_error || (merged.lot && productUseIssue(merged))
      ? 'lookup_error'
      : '';
  if (event) {
    logAnalyticsEvent(event, {
      workflow: mode,
      source: 'popup_lookup',
      vaccineLabel: merged.tradename || merged.generic_name || '',
      manufacturer: merged.manufacturer || '',
      expiryFlag: expiryStatus.flag
    });
  }
  return merged;
}

export { showBarcodeHelp, enrichParsedData, parseImmunizationInput };
