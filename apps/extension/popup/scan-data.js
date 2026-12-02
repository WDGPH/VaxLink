import { writeOutput, sendRuntimeMessage } from './browser.js';
import { recordPopupEvent } from './activity.js';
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
  let result;
  try {
    const parsed = globalThis.VaxLinkGS1Parser.isRetailBarcode(raw)
      ? {}
      : parseInputData(raw);
    if (String(parsed.lot || '').trim()) return parsed;
    result = 'missing_lot';
  } catch (_) {
    result = 'malformed';
  }
  recordPopupEvent('barcode', { result }, { workflow, source });
  showBarcodeHelp(result);
  return null;
}

async function lookupVaccineInfo(data, popupMode, startedAt) {
  const { lot, gtin, expiry } = data;
  const message = {
    action: 'lookupVaccineInfo',
    lot,
    popupMode,
    startedAt,
    waitForDownload: popupMode !== 'inventory'
  };
  if (gtin) {
    message.gtin = gtin;
  }
  if (data.barcode_input) message.barcodeIdentifiers = { lot, gtin, expiry };
  return sendRuntimeMessage(message);
}

async function enrichParsedData(
  baseData,
  mode,
  { startedAt = Date.now(), rawBarcode } = {}
) {
  const merged = {
    ...baseData,
    barcode_expiry: baseData.barcode_input ? baseData.expiry || '' : ''
  };
  if (!baseData.lot && baseData.gtin) merged.barcode_lot_missing = true;
  const productOnly =
    mode === 'inventory' &&
    globalThis.VaxLinkGS1Parser.isProductOnlyBarcode(rawBarcode, baseData);
  const hasLot = Boolean(String(baseData.lot || '').trim());
  let vaccineInfo = null;

  if (hasLot || productOnly) {
    try {
      vaccineInfo = await lookupVaccineInfo(baseData, mode, startedAt);
    } catch (error) {
      vaccineInfo = {
        error: error.message || 'Lookup failed',
        errorCategory: 'unavailable'
      };
    }
  }
  const { applyScannerLookup } = globalThis.VaxLinkScanData;
  applyScannerLookup(merged, vaccineInfo);
  const expiryStatus =
    globalThis.VaxLinkExpiryDate.getVaccineExpiryStatus(merged);
  merged.inventory_expiry = merged.expiry || merged.nvc_lot_expiry || null;
  merged.expiry_flag = expiryStatus.flag;
  merged.expiry_days_remaining = expiryStatus.daysRemaining;
  merged.expiry_source = merged.barcode_expiry
    ? 'barcode'
    : baseData.expiry
      ? 'manual'
      : merged.nvc_lot_expiry
        ? 'nvc'
        : 'none';
  // This counter measures batch lookups, including failures for a scanned lot.
  if (hasLot) {
    const observation = globalThis.VaxLinkActivityEvents.lookupObservation(
      vaccineInfo,
      merged
    );
    recordPopupEvent('nvc_lookup', observation, {
      workflow: mode,
      source: 'popup_lookup',
      startedAt,
      vaccineLabel: merged.tradename || merged.generic_name || '',
      manufacturer: merged.manufacturer || '',
      expiryFlag: expiryStatus.flag
    });
  }
  return merged;
}

export { showBarcodeHelp, enrichParsedData, parseImmunizationInput };
