const { getTrayRemainingDoses, getTrayReservations: doseReservations } =
  globalThis.VaxLinkTrayDoses;
const drainImmunizationTrayKey =
  globalThis.VaxLinkWorkflow.AUTOFILL_PREFERENCES.drainImmunizationTray;

const DOSE_RESERVATION_OPERATIONS = [
  'reserve_dose',
  'stop_dose',
  'review_dose',
  'restore_verified_dose'
];
const DOSE_IN_USE = 'This dose is already in use in another chart.';
const DOSE_REVIEW =
  'The chart may already contain this scan. Check the original chart before using it again.';
const LEGACY_SHARED_HEPATITIS_DINS = new Set(['02229702', '02243676']);

function withDoseReservations(row, reservations) {
  const updated = { ...row };
  delete updated.unused_dose_release;
  if (reservations.length) updated.dose_reservations = reservations;
  else delete updated.dose_reservations;
  return updated;
}

async function refreshOlderTrayEvidence(row) {
  const scannedGtin = typeof row.gtin === 'string' && /^\d{14}$/.test(row.gtin);
  if (
    !String(row.lot || '').trim() ||
    (row.nvc_product_status && row.nvc_product_status !== 'resolved')
  )
    return row;

  const lookup = await lookupVaccineInfo(row.lot, {
    gtin: row.gtin,
    waitForDownload: false
  });
  if (!lookup?.nvc_product_status) return row;
  if (
    ['unavailable', 'unidentified'].includes(lookup.nvc_product_status) &&
    !['matched', 'ambiguous', 'conflict'].includes(lookup.nvc_lot_status)
  ) {
    // Older lookups could save the wrong presentation for a shared DIN. A
    // saved adult label cannot substitute for checking its GTIN and lot.
    if (
      !row.nvc_product_status &&
      scannedGtin &&
      LEGACY_SHARED_HEPATITIS_DINS.has(row.din || row.drug_code)
    )
      throw new Error(
        'VaxLink could not verify the vaccine presentation from this saved scan. Check the vaccine on the package before entering it.'
      );
    return row;
  }

  // Preserve the captured barcode and quantity. Replace older product fields
  // together so a label or expiry from another association cannot survive.
  const updated = { ...row };
  globalThis.VaxLinkScanData.applyScannerLookup(updated, lookup);
  const barcodeExpiry =
    row.barcode_expiry ?? (row.expiry_source !== 'nvc' ? row.expiry : '') ?? '';
  const savedInventoryExpiry =
    row.expiry_source === 'nvc' ||
    (!row.expiry_source && row.inventory_expiry === row.nvc_lot_expiry)
      ? ''
      : row.inventory_expiry || '';
  updated.barcode_expiry = barcodeExpiry;
  updated.inventory_expiry =
    savedInventoryExpiry || barcodeExpiry || updated.nvc_lot_expiry || '';
  updated.expiry_source = barcodeExpiry
    ? 'barcode'
    : savedInventoryExpiry
      ? row.expiry_source || 'none'
      : updated.nvc_lot_expiry
        ? 'nvc'
        : 'none';
  if (row.expiry_source === 'nvc') delete updated.expiry;
  const expiry = globalThis.VaxLinkExpiryDate.getVaccineExpiryStatus(updated);
  updated.expiry_flag = expiry.flag;
  updated.expiry_days_remaining = expiry.daysRemaining ?? '';
  return updated;
}

// Called inside the tray writer after reading the current rows.
async function changeTrayDose(
  storageKey,
  rows,
  operation,
  payload,
  popup,
  chart,
  inactiveDose
) {
  const index = rows.findIndex((row) => row?.id === payload.id);
  let current = rows[index];
  const reservations = doseReservations(current);
  const reservation =
    typeof payload.token === 'string'
      ? reservations.find(({ token }) => token === payload.token)
      : null;
  const ownsReservation =
    chart &&
    reservation?.tabId === chart.tab.id &&
    reservation.documentId === chart.documentId;

  if (operation === 'consume') {
    if (
      index >= 0 &&
      (reservations.length || payload.token !== undefined) &&
      (!ownsReservation || reservation.review)
    )
      throw new Error(DOSE_IN_USE);
    const source = ownsReservation
      ? 'verified_fill'
      : popup
        ? 'popup'
        : 'chart';
    return consumeTrayDose(storageKey, rows, index, reservation, source);
  }

  const popupReview = popup && operation === 'review_dose';
  if (
    storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
    (!popupReview &&
      (typeof chart?.documentId !== 'string' || !chart.documentId)) ||
    typeof payload.token !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(payload.token)
  )
    throw new Error('Open the chart again before using a tray dose.');

  if (operation === 'reserve_dose') {
    if (
      typeof current?.lot !== 'string' ||
      !current.lot.trim() ||
      rows.findLastIndex((row) => row?.id === payload.id) !== index
    )
      throw new Error('This vaccine is unavailable. Choose a tray item again.');
    if (globalThis.VaxLinkExpiryDate.blocksChartUse(current))
      throw new Error(
        'This lot is expired or saved for reference. Choose another tray item.'
      );
    const productUseIssue = globalThis.VaxLinkScanData.productUseIssue;
    const issue = productUseIssue(current);
    if (issue) throw new Error(issue);
    if (
      (payload.requireReservation === true && !reservation) ||
      (reservation && (!ownsReservation || reservation.review))
    )
      throw new Error(DOSE_REVIEW);
    if (!reservation) {
      current = await refreshOlderTrayEvidence(current);
      const currentIssue = globalThis.VaxLinkExpiryDate.isExpiredVaccine(
        current
      )
        ? 'This lot has expired. Choose another tray item.'
        : productUseIssue(current);
      if (currentIssue) {
        // Keep newly discovered unsafe evidence even if the next
        // attempt takes place while the catalogue is unavailable.
        const updatedRows = rows.slice();
        updatedRows[index] = current;
        await setStorage({ [storageKey]: updatedRows });
        throw new Error(currentIssue);
      }
    }
    current = defaultChartDose(current);
    const remaining = getTrayRemainingDoses(current);
    if (remaining === null) return { record: current, reserved: false };
    if (reservation) return { record: current, reserved: true };
    if (reservations.length >= remaining)
      throw new Error(
        reservations.some((dose) => !dose.review) ? DOSE_IN_USE : DOSE_REVIEW
      );

    rows = rows.slice();
    rows[index] = withDoseReservations(current, [
      ...reservations,
      {
        token: payload.token,
        tabId: chart.tab.id,
        documentId: chart.documentId
      }
    ]);
    // A dose staff chose directly should not be offered by Resume later.
    delete rows[index].locked_resume_order;
    delete rows[index].grid_pause;
    await setStorage({ [storageKey]: rows });
    return { record: current, reserved: true };
  }

  if (operation === 'stop_dose') {
    if (
      typeof payload.written !== 'boolean' ||
      (reservation && !ownsReservation)
    )
      throw new Error('Only the original chart can stop using this dose.');
    if (!reservation || reservation.review) return { rows };
  } else {
    const inactiveOriginal =
      inactiveDose?.token === reservation?.token &&
      inactiveDose?.tabId === reservation?.tabId &&
      inactiveDose?.documentId === reservation?.documentId;
    if (
      typeof payload.used !== 'boolean' ||
      !reservation ||
      (!reservation.review && (popupReview || !inactiveOriginal))
    )
      throw new Error('Check the original chart before resolving this dose.');
    if (payload.used)
      return consumeTrayDose(
        storageKey,
        rows,
        index,
        reservation,
        'chart_review'
      );
  }

  // A possible write holds the dose until staff verify the original chart.
  const saved =
    operation === 'stop_dose' && payload.written
      ? reservations.map((dose) =>
          dose === reservation ? { ...dose, review: true } : dose
        )
      : reservations.filter((dose) => dose !== reservation);
  const updated = withDoseReservations(current, saved);
  if (
    operation === 'stop_dose' &&
    payload.written === false &&
    current.dose_tracking === 'single_use' &&
    !saved.length
  ) {
    // Delete may use only the release from its original document.
    const { token, tabId, documentId } = reservation;
    updated.unused_dose_release = { token, tabId, documentId };
  }
  rows = rows.slice();
  rows[index] = updated;
  await setStorage({ [storageKey]: rows });
  return { rows };
}

async function consumeTrayDose(storageKey, rows, index, reservation, source) {
  const consumed = rows[index] ?? null;
  let record = null;
  if (consumed) {
    const remaining = getTrayRemainingDoses(
      storageKey === MULTIPLE_INJECT_QUEUE_KEY
        ? defaultChartDose(consumed)
        : consumed
    );
    const otherReservations = doseReservations(consumed).filter(
      (dose) => dose !== reservation
    );
    if (source === 'verified_fill') {
      const stored = await getStorage([drainImmunizationTrayKey]);
      if (stored[drainImmunizationTrayKey] === false) {
        // Keep the quantity and release only the verified chart's reservation.
        record = withDoseReservations(consumed, otherReservations);
        rows = rows.slice();
        rows[index] = record;
        await setStorage({ [storageKey]: rows });
        return { rows, record, consumed, deducted: false };
      }
    }
    if (remaining === null) record = consumed;
    else if (remaining > 1)
      record = withDoseReservations(
        { ...consumed, remaining_doses: remaining - 1 },
        otherReservations
      );
    rows = rows.slice();
    if (record) rows[index] = record;
    else rows.splice(index, 1);
  }
  const deducted = !!consumed && record !== consumed;
  if (deducted && source === 'verified_fill')
    await saveVerifiedTrayDeduction(rows, consumed, reservation);
  else
    await setStorage({
      [storageKey]: rows,
      ...(deducted &&
        (await invalidateVerifiedTrayDeductions(storageKey, [consumed.id])))
    });
  if (deducted) {
    recordTrayMutation(
      storageKey,
      'consume',
      source,
      record ? 'decremented' : 'removed',
      consumed.id
    );
    if (source === 'verified_fill' && !record)
      await rememberVerifiedChartLot(consumed).catch(() => {});
  }
  return {
    rows,
    record,
    consumed,
    deducted: deducted && source === 'verified_fill'
  };
}

async function findInactiveDoseDocument(storageKey, payload) {
  if (
    storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
    typeof payload?.id !== 'string' ||
    typeof payload.token !== 'string'
  )
    return null;
  const stored = await getStorage([storageKey]);
  const rows = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
  const row = rows.find((row) => row?.id === payload.id);
  const reservation = doseReservations(row).find(
    ({ token }) => token === payload.token
  );
  if (!reservation || reservation.review) return null;

  // Ask the original document outside the queue writer. An inactive or frozen
  // tab cannot delay an unrelated capture.
  const inactive = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 900);
    chrome.tabs.sendMessage(
      reservation.tabId,
      { action: 'isDoseReservationActive', token: reservation.token },
      { documentId: reservation.documentId },
      (response) => {
        clearTimeout(timer);
        const error = chrome.runtime.lastError;
        // An absent reply does not tell us whether the original chart is done.
        resolve(
          error
            ? /No (?:tab|document) with id/i.test(error.message)
            : response?.active === false
        );
      }
    );
  });
  return inactive ? reservation : null;
}
