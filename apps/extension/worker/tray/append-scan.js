// A hardware scanner can fire twice on one vial (issue #25). Inventory mode is
// exempt: repeated identical scans there are legitimate stock counting.
//
// The window must stay short: vaccine barcodes carry no per-unit serial, so two
// patients vaccinated back-to-back from the same lot scan as identical
// barcodes. 3s catches scanner double-fires (content.js additionally suppresses
// identical scans under 1.5s) without swallowing a deliberate next-patient scan.
const DUPLICATE_SCAN_WINDOW_MS = 3000;
function scanIdentityKey(record) {
  if (!record || typeof record !== 'object') return '';
  const raw = String(record.raw_barcode || '').trim();
  if (raw) return `raw:${raw}`;
  const gtin = String(record.gtin || '').trim();
  const lot = String(record.lot || '')
    .trim()
    .toUpperCase();
  const serial = String(record.serial || '').trim();
  if (!gtin && !lot) return '';
  return `ids:${gtin}|${lot}|${serial}`;
}

function findRecentDuplicateQueueRow(rows, record, nowMs) {
  const key = scanIdentityKey(record);
  if (!key) return null;
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i];
    if (scanIdentityKey(row) !== key) continue;
    const scannedAt = Date.parse(row && row.scanned_at);
    if (!Number.isFinite(scannedAt)) continue;
    if (Math.abs(nowMs - scannedAt) <= DUPLICATE_SCAN_WINDOW_MS) return row;
  }
  return null;
}

async function appendQueueRecordNow(storageKey, record, options = {}) {
  if (!storageKey) {
    throw new Error('Missing queue storage key');
  }
  if (!record || typeof record !== 'object') {
    throw new Error('Missing queue record');
  }
  const stored = await getStorage([storageKey]);
  const rows =
    stored && Array.isArray(stored[storageKey])
      ? stored[storageKey].slice()
      : [];

  if (storageKey === MULTIPLE_INJECT_QUEUE_KEY) {
    record = defaultChartDose(record);
  }

  if (
    storageKey === MULTIPLE_INJECT_QUEUE_KEY &&
    options.preserveEveryScan !== true
  ) {
    const recordScannedAt = Date.parse(record.scanned_at);
    const nowMs = Number.isFinite(recordScannedAt)
      ? recordScannedAt
      : Date.now();
    const duplicate = findRecentDuplicateQueueRow(rows, record, nowMs);
    if (duplicate) {
      return {
        ...record,
        duplicate_ignored: true,
        duplicate_of: duplicate.id || '',
        queueSizeAfter: rows.length
      };
    }
  }

  if (record.grid_pause) {
    const id = record.grid_pause.id;
    const order =
      rows.reduce(
        (last, row) =>
          row?.grid_pause?.id === id
            ? Math.max(last, row.grid_pause.order || 0)
            : last,
        0
      ) + 1;
    record.grid_pause = { ...record.grid_pause, order };
  }
  // Long-range writes already run in frame order. Other lookups can finish
  // out of order, so use their receipt times to place records.
  const capturedAt = Date.parse(record.scanned_at);
  const laterIndex = options.inReceiptOrder
    ? -1
    : rows.findIndex((row) => Date.parse(row?.scanned_at) > capturedAt);
  if (laterIndex < 0) rows.push(record);
  else rows.splice(laterIndex, 0, record);
  await setStorage({
    [storageKey]: rows,
    ...(await invalidateVerifiedTrayDeductions(storageKey, [record.id]))
  });
  if (options.rememberScan)
    await rememberTrayScans([record]).catch(() => undefined);
  return {
    ...record,
    queueSizeAfter: rows.length
  };
}

function appendQueueRecord(storageKey, record, options = {}) {
  return queueTrayWrite(() =>
    appendQueueRecordNow(storageKey, record, options)
  );
}
