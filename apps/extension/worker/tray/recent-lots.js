const RECENT_CHART_LOTS_KEY = 'vaxlink_recent_chart_lots_v1';

async function getRecentChartLots() {
  const { [RECENT_CHART_LOTS_KEY]: rows } = await chrome.storage.session.get(
    RECENT_CHART_LOTS_KEY
  );
  return Array.isArray(rows) ? rows : [];
}

function recentLotExpiry(vaccine) {
  const date = [
    vaccine.inventory_expiry,
    vaccine.barcode_expiry,
    vaccine.nvc_lot_expiry,
    vaccine.expiry
  ]
    .map(globalThis.VaxLinkExpiryDate.parseDateToLocal)
    .find(Boolean);
  if (!date) return '';
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${date.getFullYear()}-${month}-${day}`;
}

function recentLotKey(vaccine) {
  const product =
    vaccine.gtin ||
    vaccine.din ||
    vaccine.tradename ||
    vaccine.generic_name ||
    vaccine.name;
  return JSON.stringify(
    [product, vaccine.lot, recentLotExpiry(vaccine)].map((value) =>
      String(value || '')
        .trim()
        .toUpperCase()
    )
  );
}

async function rememberVerifiedChartLot(data) {
  if (!data || data.reference_only) return;
  const vaccine = {};
  // Store only vaccine identification needed to recognize or add this lot again.
  for (const field of [
    'lot',
    'gtin',
    'din',
    'tradename',
    'generic_name',
    'name',
    'disease',
    'antigen',
    'manufacturer',
    'inventory_expiry',
    'barcode_expiry',
    'nvc_lot_expiry',
    'expiry',
    'nvc_catalogue_version'
  ]) {
    const value = data[field];
    if (typeof value === 'string' && value.trim() && value.length <= 200)
      vaccine[field] = value.trim();
  }
  if (
    !vaccine.lot ||
    !globalThis.vaxlinkVaccineLabel({ ...vaccine, drug_code: data.drug_code })
  )
    return;
  if (data.nvc_lot_matched === true) vaccine.nvc_lot_matched = true;

  const expiry = recentLotExpiry(vaccine);
  if (expiry) vaccine.inventory_expiry = expiry;
  const key = recentLotKey(vaccine);
  const rows = await getRecentChartLots();
  const existing = rows.find((row) => recentLotKey(row) === key);
  await chrome.storage.session.set({
    [RECENT_CHART_LOTS_KEY]: [
      { ...vaccine, id: existing?.id || crypto.randomUUID() },
      ...rows.filter((row) => row !== existing)
    ].slice(0, 20)
  });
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
  if (!vaccine) throw new Error('This lot is no longer in Recent chart lots.');

  const toImmunization = storageKey === MULTIPLE_INJECT_QUEUE_KEY;
  const expired = globalThis.VaxLinkExpiryDate.isExpiredVaccine(vaccine);
  if (toImmunization && expired && payload.confirmExpired !== true)
    throw new Error('Confirm before adding an expired lot for reference.');
  if (rows.some((row) => row && recentLotKey(row) === recentLotKey(vaccine)))
    return { rows, alreadyInTray: true };

  const record = buildQueueRecordFromParsed(vaccine, '', {
    dose_tracking: toImmunization ? 'single_use' : 'manual',
    ...(vaccine.expiry && { expiry: vaccine.expiry }),
    ...(toImmunization &&
      expired && { reference_only: true, expiry_flag: 'expired' })
  });
  const updated = [...rows, record];
  await setStorage({ [storageKey]: updated });
  return { rows: updated, record };
}
