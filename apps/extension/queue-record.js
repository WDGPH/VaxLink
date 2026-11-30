import { getExpiryStatus } from './popup-parser.js';
import './shared/scan-data.js';
import './shared/tray-doses.js';

const { queueRecordVaccineFields } = globalThis.VaxLinkScanData;
const { positiveDoseCount } = globalThis.VaxLinkTrayDoses;

function createId() {
  if (globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function normalizeNonNegativeInt(value, fallback = 0) {
  if (value === null || value === undefined || value === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(value).trim(), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }
  return parsed;
}

function buildExpiryFields(data, inventoryExpiry) {
  const status = data?.expiry_flag
    ? {
        flag: data.expiry_flag,
        daysRemaining: data.expiry_days_remaining ?? null
      }
    : getExpiryStatus(inventoryExpiry);

  return {
    barcode_expiry: data?.barcode_expiry || data?.expiry || '',
    inventory_expiry: inventoryExpiry,
    nvc_lot_expiry: data?.nvc_lot_expiry || '',
    expiry_flag: status.flag || '',
    expiry_days_remaining: status.daysRemaining ?? '',
    expiry_source:
      data?.expiry_source ||
      (data?.expiry ? 'barcode' : data?.nvc_lot_expiry ? 'nvc' : 'none')
  };
}

function normalizeQueueRecord(data = {}) {
  const totalDoses = positiveDoseCount(data.total_doses);
  const remainingDoses = normalizeNonNegativeInt(
    data.remaining_doses,
    totalDoses ?? 1
  );
  const inventoryExpiry =
    data.inventory_expiry ||
    data.barcode_expiry ||
    data.expiry ||
    data.nvc_lot_expiry ||
    '';

  return {
    id: String(data.id || createId()),
    scanned_at: data.scanned_at || new Date().toISOString(),
    raw_barcode: data.raw_barcode || '',
    ...queueRecordVaccineFields(data, data.lot),
    ...buildExpiryFields(data, inventoryExpiry),
    total_doses: totalDoses,
    remaining_doses: remainingDoses
  };
}

export function buildLegacyQueueRecord(data = {}, rawBarcode = '') {
  return normalizeQueueRecord({
    ...data,
    raw_barcode: rawBarcode || data?.raw_barcode || ''
  });
}
