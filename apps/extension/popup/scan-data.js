import { writeOutput, sendRuntimeMessage } from './browser.js';
import { logAnalyticsEvent } from './activity.js';
import { getExpiryStatus, parseInputData } from '../popup-parser.js';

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
  const lotKey = String(lot || '')
    .trim()
    .toLowerCase();
  if (!lotKey) {
    return { error: 'No lot number provided' };
  }
  const message = { action: 'lookupVaccineInfo', lot, waitForDownload };
  if (gtin) {
    message.gtin = gtin;
  }
  return sendRuntimeMessage(message);
}

function mergeVaccineInfoIntoParsedData(
  baseData,
  vaccineInfo,
  expiryStatus,
  expirySource
) {
  const merged = { ...baseData };
  if (vaccineInfo && !vaccineInfo.error) {
    merged.nvc_lot_matched = true;
    merged.tradename = vaccineInfo.tradename || merged.tradename || null;
    merged.generic_name =
      vaccineInfo.generic_name || merged.generic_name || null;
    merged.disease = vaccineInfo.disease || merged.disease || null;
    merged.antigen = vaccineInfo.antigen || merged.antigen || null;
    merged.manufacturer =
      vaccineInfo.manufacturer || merged.manufacturer || null;
    merged.din = vaccineInfo.din || merged.din || null;
    merged.route = vaccineInfo.route || merged.route || null;
    merged.strength = vaccineInfo.strength || merged.strength || null;
    merged.dose_value = vaccineInfo.dose_value || merged.dose_value || null;
    merged.dose_unit = vaccineInfo.dose_unit || merged.dose_unit || null;
    merged.drug_code = vaccineInfo.din || merged.drug_code || null;
    merged.name =
      merged.name ||
      vaccineInfo.generic_name ||
      vaccineInfo.tradename ||
      vaccineInfo.din ||
      null;
  }
  merged.nvc_lot_expiry =
    vaccineInfo?.lot_expiry || merged.nvc_lot_expiry || '';
  merged.nvc_catalogue_version = vaccineInfo?.catalogueVersion || '';
  merged.lookup_error_category = vaccineInfo?.errorCategory || '';
  merged.inventory_expiry = merged.expiry || merged.nvc_lot_expiry || null;
  merged.expiry_flag = expiryStatus.flag;
  merged.expiry_days_remaining = expiryStatus.daysRemaining;
  merged.expiry_source = expirySource;
  merged.lookup_error = vaccineInfo?.error || '';
  return merged;
}

async function enrichParsedData(baseData, mode) {
  let vaccineInfo = null;
  let lookupAttempted = false;

  if (baseData.lot) {
    try {
      lookupAttempted = true;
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

  const chosenExpiry = baseData.expiry || vaccineInfo?.lot_expiry || null;
  const expiredDate = globalThis.VaxLinkExpiryDate.expiredVaccineDate({
    ...baseData,
    nvc_lot_expiry: vaccineInfo?.lot_expiry
  });
  const expiryStatus = getExpiryStatus(expiredDate || chosenExpiry);
  const expirySource = baseData.expiry
    ? 'barcode'
    : vaccineInfo?.lot_expiry
      ? 'nvc'
      : 'none';
  if (lookupAttempted) {
    logAnalyticsEvent(
      vaccineInfo && !vaccineInfo.error ? 'lookup_success' : 'lookup_error',
      {
        workflow: mode,
        source: 'popup_lookup',
        vaccineLabel: vaccineInfo?.tradename || vaccineInfo?.generic_name || '',
        manufacturer: vaccineInfo?.manufacturer || '',
        expiryFlag: expiryStatus.flag
      }
    );
  }
  return mergeVaccineInfoIntoParsedData(
    baseData,
    vaccineInfo,
    expiryStatus,
    expirySource
  );
}

export { showBarcodeHelp, enrichParsedData, parseImmunizationInput };
