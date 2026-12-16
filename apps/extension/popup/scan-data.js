import { writeOutput, sendRuntimeMessage } from './browser.js';
import { recordPopupEvent } from './activity.js';
import { parseInputData } from '../popup-parser.js';
import { buildQueueRecord } from '../popup-inventory.js';

function showBarcodeHelp(status, reason) {
  const { title, detail } = globalThis.VaxLinkScanData.barcodeHelp(
    status,
    reason
  );
  writeOutput(`${title}. ${detail}`, 'error');
}

function parseImmunizationInput(raw, workflow, source, onInvalid) {
  let result;
  let reason;
  try {
    const parser = globalThis.VaxLinkGS1Parser;
    const parsed = parser.isRetailBarcode(raw) ? {} : parseInputData(raw);
    if (String(parsed.lot || '').trim()) return parsed;
    result = 'missing_lot';
    reason = parser.missingLotReason(raw, parsed);
  } catch (_) {
    result = 'malformed';
  }
  recordPopupEvent('barcode', { result }, { workflow, source });
  const { title, detail } = globalThis.VaxLinkScanData.barcodeHelp(
    result,
    reason
  );
  onInvalid(`${title}. ${detail}`);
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

async function preparePopupQueueRecord(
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
  if (baseData.expiry && !baseData.barcode_input)
    merged.expiry_source = 'manual';
  const record = buildQueueRecord(merged, rawBarcode, {
    chartDose: mode === 'multiple'
  });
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
      expiryFlag: record.expiry_flag
    });
  }
  return record;
}

export { showBarcodeHelp, preparePopupQueueRecord, parseImmunizationInput };
