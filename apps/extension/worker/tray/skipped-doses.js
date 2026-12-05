const SKIPPED_DOSE_HISTORY_KEY = 'vaxlink_skipped_dose_history_v1';

async function changeSkippedDose(
  storageKey,
  operation,
  payload,
  chart,
  source
) {
  const removing = operation === 'remove_skipped_dose';
  const action = removing ? 'remove' : 'restore';
  const report = (result) =>
    recordWorkerActivity('skipped_dose', {
      action,
      result,
      ...(globalThis.VaxLinkRecentActivity.validScanKey(payload.id) && {
        scanKey: payload.id
      })
    });
  if (
    (storageKey !== MULTIPLE_INJECT_QUEUE_KEY &&
      !(
        source === 'popup' &&
        !removing &&
        storageKey === INVENTORY_BATCH_KEY
      )) ||
    typeof payload.id !== 'string' ||
    !payload.id.trim() ||
    Object.keys(payload).length !== (removing ? 3 : 1) ||
    (removing &&
      (typeof chart?.documentId !== 'string' ||
        !chart.documentId ||
        typeof payload.releaseToken !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(payload.releaseToken) ||
        typeof payload.expectedSingleUseLot !== 'string' ||
        !payload.expectedSingleUseLot.trim()))
  )
    throw new Error('Choose a scan from the Immunization tray.');

  let stored;
  const otherTray =
    storageKey === INVENTORY_BATCH_KEY
      ? MULTIPLE_INJECT_QUEUE_KEY
      : INVENTORY_BATCH_KEY;
  try {
    stored = await getStorage([
      storageKey,
      otherTray,
      SKIPPED_DOSE_HISTORY_KEY
    ]);
  } catch (error) {
    report('error');
    throw error;
  }
  const rows = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
  const history = Array.isArray(stored[SKIPPED_DOSE_HISTORY_KEY])
    ? stored[SKIPPED_DOSE_HISTORY_KEY]
    : [];
  const matchId = (row) => row?.id === payload.id;
  const matches = rows.filter(matchId);
  const saved = history.filter(matchId);
  let record;
  let nextRows;
  let nextHistory;
  if (removing) {
    const [current] = matches;
    if (
      matches.length !== 1 ||
      saved.length ||
      current.dose_tracking !== 'single_use' ||
      (current.remaining_doses != null && current.remaining_doses !== 1) ||
      (current.total_doses != null && current.total_doses !== 1) ||
      current.lot !== payload.expectedSingleUseLot ||
      current.unused_dose_release?.token !== payload.releaseToken ||
      current.unused_dose_release?.documentId !== chart.documentId ||
      current.unused_dose_release?.tabId !== chart.tab.id ||
      doseReservations(current).length ||
      globalThis.VaxLinkExpiryDate.blocksChartUse(current)
    ) {
      report('kept');
      throw new Error('The scan changed. Check the Immunization tray.');
    }
    record = withDoseReservations(current, []);
    // A restored scan needs a new deliberate tray Use.
    for (const field of [
      'captured_while_locked',
      'lock_session_id',
      'lock_session_locked_at',
      'lock_session_tab_id',
      'lock_session_window_id',
      'locked_resume_order',
      'grid_pause'
    ])
      delete record[field];
    nextRows = rows.filter((row) => row !== current);
    nextHistory = [record, ...history].slice(0, 20);
  } else {
    if (
      matches.length ||
      saved.length !== 1 ||
      (Array.isArray(stored[otherTray]) && stored[otherTray].some(matchId))
    ) {
      report('unavailable');
      throw new Error('This scan is no longer available to restore.');
    }
    record = withDoseReservations(saved[0], []);
    nextRows = [...rows, record];
    nextHistory = history.filter((row) => row !== saved[0]);
  }
  try {
    await setStorage({
      [storageKey]: nextRows,
      [SKIPPED_DOSE_HISTORY_KEY]: nextHistory,
      ...(await invalidateVerifiedTrayDeductions(MULTIPLE_INJECT_QUEUE_KEY, [
        payload.id
      ]))
    });
  } catch (error) {
    report('error');
    throw error;
  }
  recordTrayMutation(
    storageKey,
    removing ? 'archive' : 'restore',
    source,
    removing ? 'archived' : 'restored',
    record.id
  );
  return { rows: nextRows, record };
}
