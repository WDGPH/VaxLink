const RECENT_CHART_LOTS_KEY = 'vaxlink_recent_chart_lots_v1';

async function getRecentChartLots() {
  const { [RECENT_CHART_LOTS_KEY]: rows } = await chrome.storage.session.get(
    RECENT_CHART_LOTS_KEY
  );
  return Array.isArray(rows)
    ? rows.filter((row) => row && typeof row.id === 'string')
    : [];
}

async function discardRecentScan(id, archived) {
  const { [RECENT_CHART_LOTS_KEY]: recent = [] } =
    await chrome.storage.session.get(RECENT_CHART_LOTS_KEY);
  const { [SKIPPED_DOSE_HISTORY_KEY]: skipped = [] } = await getStorage([
    SKIPPED_DOSE_HISTORY_KEY
  ]);
  const matches = (archived ? skipped : recent).filter((row) => row?.id === id);
  if (
    matches.length !== 1 ||
    (!archived &&
      skipped.some((dose) => dose?.id && dose.id === matches[0].sourceRecordId))
  )
    return { success: false };

  // A skipped dose hides its original history entry. Remove that entry first
  // so discarding the dose cannot expose another way to restore it.
  const kept = recent.filter((row) =>
    archived ? row?.sourceRecordId !== id : row?.id !== id
  );
  if (kept.length !== recent.length)
    await chrome.storage.session.set({ [RECENT_CHART_LOTS_KEY]: kept });
  if (archived)
    await setStorage({
      [SKIPPED_DOSE_HISTORY_KEY]: skipped.filter((dose) => dose?.id !== id)
    });
  return { success: true };
}

function recentLotKey(vaccine) {
  const product =
    vaccine.gtin ||
    vaccine.nvc_concept_code ||
    vaccine.din ||
    vaccine.tradename ||
    vaccine.generic_name ||
    vaccine.name;
  const identity = [product, vaccine.lot].map((value) =>
    String(value || '')
      .trim()
      .toUpperCase()
  );

  const { getVaccineExpiryStatus, formatExpiryDate } =
    globalThis.VaxLinkExpiryDate;
  const barcode = formatExpiryDate(vaccine.barcode_expiry);
  const inventory = formatExpiryDate(vaccine.inventory_expiry);
  const catalogue = formatExpiryDate(vaccine.nvc_lot_expiry);
  // Keep printed and independently recorded evidence if a catalogue date
  // currently controls chart eligibility but is later revised.
  const recorded = getVaccineExpiryStatus({
    expiry: vaccine.expiry,
    inventory_expiry:
      inventory === catalogue || inventory === barcode ? '' : inventory
  });
  return JSON.stringify([
    ...identity,
    formatExpiryDate(getVaccineExpiryStatus(vaccine).date),
    barcode,
    formatExpiryDate(recorded.date)
  ]);
}

async function rememberVerifiedChartLot(data) {
  if (
    !data ||
    data.reference_only ||
    globalThis.VaxLinkScanData.productUseIssue(data)
  )
    return;
  await rememberRecentLots([data], true);
}

async function rememberTrayScans(records) {
  const { blocksChartUse } = globalThis.VaxLinkExpiryDate;
  const { productUseIssue } = globalThis.VaxLinkScanData;
  const scans = records.filter(
    (record) =>
      !blocksChartUse(record) &&
      !productUseIssue(record) &&
      originalRecentBarcode(record)
  );
  if (!scans.length) return;
  await rememberRecentLots(scans);
}

function originalRecentBarcode({ raw_barcode, lot, gtin }) {
  const parsed = globalThis.VaxLinkGS1Parser.readBarcodeInput(raw_barcode);
  return parsed?.lot &&
    parsed.lot === lot &&
    (!parsed.gtin || parsed.gtin === gtin)
    ? raw_barcode
    : '';
}

// All callers hold the tray writer so a clear and a history write have one
// order. Keep an original only when it matches this reusable lot.
async function rememberRecentLots(records, chartVerified = false) {
  let rows;
  for (const data of records) {
    const vaccine = recentLotVaccine(data);
    if (!vaccine) continue;
    rows ??= await getRecentChartLots();
    const key = recentLotKey(vaccine);
    const existing = rows.find((row) => recentLotKey(row) === key);
    const wasVerified = existing?.chartVerified === true;
    const keepVerified = wasVerified && !chartVerified;
    const evidence = keepVerified
      ? recentLotVaccine(existing) || vaccine
      : vaccine;
    const sourceRecordId = keepVerified ? existing.sourceRecordId : data.id;
    const original =
      (keepVerified && existing.raw_barcode) ||
      originalRecentBarcode(data) ||
      existing?.raw_barcode;
    rows = [
      {
        ...evidence,
        ...(original && { raw_barcode: original }),
        id: existing?.id || crypto.randomUUID(),
        ...(typeof sourceRecordId === 'string' && { sourceRecordId }),
        chartVerified: chartVerified || wasVerified
      },
      ...rows.filter((row) => recentLotKey(row) !== key)
    ].slice(0, 20);
  }
  if (rows) await chrome.storage.session.set({ [RECENT_CHART_LOTS_KEY]: rows });
}

function recentLotVaccine(data) {
  const vaccine = globalThis.VaxLinkScanData.verifiedVaccineFields(data);
  if (
    !vaccine.lot ||
    !globalThis.vaxlinkVaccineLabel({ ...vaccine, drug_code: data.drug_code })
  )
    return null;

  const expiry = [
    vaccine.inventory_expiry,
    vaccine.barcode_expiry,
    vaccine.expiry
  ]
    .map(globalThis.VaxLinkExpiryDate.formatExpiryDate)
    .find(Boolean);
  if (expiry) vaccine.inventory_expiry = expiry;
  if (data.expiry_flag === 'expired') vaccine.expiry_flag = 'expired';
  return vaccine;
}

async function addRecentLotToTray(storageKey, rows, payload) {
  if (
    typeof payload.id !== 'string' ||
    !payload.id ||
    payload.confirmed !== true
  )
    throw new Error('Confirm adding the recent lot to the tray.');
  const vaccine = (await getRecentChartLots()).find(
    (row) => row.id === payload.id
  );
  if (!vaccine) throw new Error('This lot is no longer in Recent Scans.');

  const toImmunization = storageKey === MULTIPLE_INJECT_QUEUE_KEY;
  const expired = globalThis.VaxLinkExpiryDate.blocksChartUse(vaccine);
  if (toImmunization && expired && payload.confirmExpired !== true)
    throw new Error('Confirm before adding an expired lot for reference.');
  if (toImmunization) {
    const issue = globalThis.VaxLinkScanData.productUseIssue(vaccine);
    if (issue) throw new Error(issue);
    if (!String(vaccine.lot || '').trim())
      throw new Error('A scan needs a lot number to add to Immunization.');
  }
  const key = recentLotKey(vaccine);
  const stored = await getStorage([
    SKIPPED_DOSE_HISTORY_KEY,
    MULTIPLE_INJECT_QUEUE_KEY
  ]);
  const archive = stored[SKIPPED_DOSE_HISTORY_KEY];
  if (
    vaccine.sourceRecordId &&
    Array.isArray(archive) &&
    archive.some((row) => row?.id === vaccine.sourceRecordId)
  )
    throw new Error(
      'This scan was removed from the tray. Add the removed scan from Recent Scans.'
    );
  if (rows.some((row) => row && recentLotKey(row) === key))
    return { rows, alreadyInTray: true };
  const chartTray = stored[MULTIPLE_INJECT_QUEUE_KEY];
  if (
    !toImmunization &&
    Array.isArray(chartTray) &&
    chartTray.some(
      (row) =>
        row &&
        doseReservations(row).length &&
        (vaccine.sourceRecordId
          ? row.id === vaccine.sourceRecordId
          : recentLotKey(row) === key)
    )
  )
    throw new Error(
      'Check the immunization record before adding this lot again.'
    );

  const record = globalThis.VaxLinkScanData.buildQueueRecord(
    { ...vaccine, barcode_expiry: vaccine.barcode_expiry ?? '' },
    vaccine.raw_barcode,
    {
      dose_tracking: toImmunization ? 'single_use' : 'manual',
      ...(vaccine.expiry && { expiry: vaccine.expiry }),
      ...(expired && { expiry_flag: 'expired' }),
      ...((vaccine.reference_only === true || (toImmunization && expired)) && {
        reference_only: true
      })
    }
  );
  const updated = [...rows, record];
  await setStorage({
    [storageKey]: updated,
    ...(vaccine.sourceRecordId &&
      (await invalidateVerifiedTrayDeductions(MULTIPLE_INJECT_QUEUE_KEY, [
        vaccine.sourceRecordId
      ])))
  });
  return { rows: updated, record };
}
