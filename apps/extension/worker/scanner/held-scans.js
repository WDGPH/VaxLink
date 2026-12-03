let pendingInboxWriteQueue = Promise.resolve();

const PENDING_SCAN_INBOX_KEY = 'vaxlink_pending_scan_inbox_v1';

const PENDING_SCAN_INBOX_LIMIT = 250;
const PENDING_SCAN_INBOX_MAX_BYTES = 1024 * 1024;

function mutatePendingInbox(action) {
  const result = pendingInboxWriteQueue.catch(() => undefined).then(action);
  pendingInboxWriteQueue = result;
  return result;
}

function enqueuePendingScan(scan) {
  return mutatePendingInbox(async () => {
    const stored = await getStorage([PENDING_SCAN_INBOX_KEY]);
    const rows = Array.isArray(stored && stored[PENDING_SCAN_INBOX_KEY])
      ? stored[PENDING_SCAN_INBOX_KEY]
      : [];
    const nextRows = [...rows, scan];
    if (
      nextRows.length > PENDING_SCAN_INBOX_LIMIT ||
      new TextEncoder().encode(JSON.stringify(nextRows)).length >
        PENDING_SCAN_INBOX_MAX_BYTES
    ) {
      throw new Error(
        'Held scans are full. Inspect them in the VaxLink popup before scanning again.'
      );
    }
    await setStorage({ [PENDING_SCAN_INBOX_KEY]: nextRows });
    return nextRows.length;
  });
}

async function getHeldScannerScans() {
  const stored = await getStorage([PENDING_SCAN_INBOX_KEY]);
  return Array.isArray(stored?.[PENDING_SCAN_INBOX_KEY])
    ? stored[PENDING_SCAN_INBOX_KEY]
    : [];
}

async function dismissHeldCatalogueNotice(id) {
  return mutatePendingInbox(async () => {
    const rows = await getHeldScannerScans();
    const matches = rows.filter((scan) => scan?.captureId === id);
    if (matches.length > 1)
      throw new Error('The scan changed. Check Recent Scans and try again.');
    const [row] = matches;
    const report = globalThis.VaxLinkNvcLotReport;
    const data = report.heldReportData(
      row,
      globalThis.VaxLinkGS1Parser.readBarcodeInput(row?.rawText)
    );
    if (
      !row ||
      row.catalogue_notice_dismissed ||
      (!report.showCatalogueMiss(data) &&
        !report.showProductSupport(data) &&
        row.reviewState !== 'checking_chart')
    )
      return;
    await setStorage({
      [PENDING_SCAN_INBOX_KEY]: rows.map((scan) =>
        scan === row ? { ...scan, catalogue_notice_dismissed: true } : scan
      )
    });
  });
}

async function prepareHeldScannerScan(scan) {
  const prepared = await prepareScannerQueueRecord(scan, 'inventory', {
    reviewOnly: true,
    fromReview: true,
    lookupSnapshot:
      scan.vaccine &&
      globalThis.VaxLinkScanData.scannerLookupSnapshot(scan.vaccine)
  });
  if (scan.reviewState === 'expired') prepared.record.expiry_flag = 'expired';
  return prepared;
}

function sameHeldScan(current, selection) {
  return selection.captureId
    ? current.captureId === selection.captureId &&
        current.rawText === selection.rawText &&
        current.capturedAt === selection.capturedAt
    : JSON.stringify(current) === JSON.stringify(selection);
}

async function actOnHeldScannerScans({ operation, scans, destination }) {
  if (
    !['clear', 'move', 'export'].includes(operation) ||
    !Array.isArray(scans) ||
    !scans.length ||
    scans.length > PENDING_SCAN_INBOX_LIMIT ||
    scans.some(
      (scan) =>
        !scan ||
        typeof scan.rawText !== 'string' ||
        (scan.captureId !== undefined && typeof scan.captureId !== 'string')
    ) ||
    (operation === 'move' && !['inventory', 'multiple'].includes(destination))
  )
    throw new Error('Select the pending scans again.');

  const stored = operation === 'clear' ? [] : await getHeldScannerScans();
  const prepared = await Promise.all(
    scans.map(async (selection) => {
      const current = stored.find((row) => sameHeldScan(row, selection));
      return current
        ? { current, ...(await prepareHeldScannerScan(current)) }
        : null;
    })
  );
  if (operation === 'export')
    return { records: prepared.filter(Boolean).map(({ record }) => record) };

  const update = () =>
    mutatePendingInbox(async () => {
      const rows = await getHeldScannerScans();
      const processed = new Set();
      const moved = [];
      const storageKey = getQueueStorageKeyForWorkflow(destination);
      for (const [index, scan] of scans.entries()) {
        // Match each legacy snapshot once, even when it has an identical copy.
        const position = rows.findIndex(
          (row, i) => !processed.has(i) && sameHeldScan(row, scan)
        );
        if (position < 0) continue;
        if (operation === 'move') {
          const entry = prepared[index];
          const current = rows[position];
          if (
            !entry ||
            entry.rejection ||
            current.reviewState === 'checking_chart' ||
            current.reviewState !== scan.reviewState ||
            JSON.stringify(current.vaccine) !==
              JSON.stringify(entry.current.vaccine)
          )
            continue;
          const { record } = entry;
          const immunization = destination === 'multiple';
          if (immunization && record.barcode_lot_missing) continue;
          if (
            current.catalogue_notice_dismissed &&
            (globalThis.VaxLinkNvcLotReport.showCatalogueMiss(record) ||
              globalThis.VaxLinkNvcLotReport.showProductSupport(record))
          )
            record.catalogue_notice_dismissed = true;
          if (
            record.expiry_flag === 'expired' &&
            (immunization ||
              !globalThis.VaxLinkExpiryDate.isExpiredVaccine(record))
          )
            record.reference_only = true;
          moved.push(immunization ? defaultChartDose(record) : record);
        }
        processed.add(position);
      }
      if (processed.size) {
        const next = {
          [PENDING_SCAN_INBOX_KEY]: rows.filter((_, i) => !processed.has(i))
        };
        if (moved.length) {
          const stored = await getStorage([storageKey]);
          const tray = Array.isArray(stored[storageKey])
            ? stored[storageKey]
            : [];
          next[storageKey] = [...tray, ...moved];
        }
        // Keep both writers held through the single storage update.
        await setStorage(next);
        for (const position of processed)
          activeScannerDeliveries.delete(rows[position].captureId);
      }
      return { count: processed.size };
    });

  return operation === 'clear' ? update() : queueTrayWrite(update);
}

function handleHeldScannerMessage(request, sender, sendResponse) {
  if (request.action === 'dismissHeldCatalogueNotice') {
    if (
      (!isPopupMessageSender(sender) && !isChartMessageSender(sender)) ||
      typeof request.id !== 'string' ||
      !request.id.trim()
    ) {
      sendResponse({ success: false });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      dismissHeldCatalogueNotice(request.id).then(() => ({ success: true }))
    );
  }
  if (
    request.action === 'getHeldScannerScans' ||
    request.action === 'actOnHeldScannerScans'
  ) {
    if (!isPopupMessageSender(sender)) {
      sendResponse({ success: false });
      return false;
    }
    const result =
      request.action === 'getHeldScannerScans'
        ? getHeldScannerScans().then((scans) => ({
            success: true,
            scans: scans.map(({ acknowledgedDelivery, ...scan }) => scan)
          }))
        : actOnHeldScannerScans(request).then((data) => ({
            success: true,
            ...data
          }));
    return sendAsyncReply(sendResponse, result);
  }
}
