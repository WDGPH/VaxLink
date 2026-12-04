const VERIFIED_TRAY_DEDUCTIONS_KEY = 'vaxlink_verified_tray_deductions_v1';
const VERIFIED_TRAY_DEDUCTION_LIMIT = 50;

async function readVerifiedTrayDeductions() {
  const { [VERIFIED_TRAY_DEDUCTIONS_KEY]: deductions } = await getStorage([
    VERIFIED_TRAY_DEDUCTIONS_KEY
  ]);
  return Array.isArray(deductions) ? deductions : [];
}

async function saveVerifiedTrayDeduction(rows, consumed, reservation) {
  const deductions = await readVerifiedTrayDeductions();
  const record = withDoseReservations(consumed, []);
  for (const field of [
    'raw_barcode',
    'captured_while_locked',
    'lock_session_id',
    'lock_session_locked_at',
    'lock_session_tab_id',
    'lock_session_window_id',
    'locked_resume_order',
    'grid_pause'
  ])
    delete record[field];
  await setStorage({
    [MULTIPLE_INJECT_QUEUE_KEY]: rows,
    [VERIFIED_TRAY_DEDUCTIONS_KEY]: [
      { ...reservation, id: consumed.id, record },
      ...deductions.filter(({ tabId }) => tabId !== reservation.tabId)
    ].slice(0, VERIFIED_TRAY_DEDUCTION_LIMIT)
  });
}

// Deliberate edits supersede a previous automatic deduction for those rows.
// Apply the edit and remove its recovery data in the same tray write.
async function invalidateVerifiedTrayDeductions(storageKey, ids) {
  if (storageKey !== MULTIPLE_INJECT_QUEUE_KEY) return {};
  if (!ids) return { [VERIFIED_TRAY_DEDUCTIONS_KEY]: [] };
  const deductions = await readVerifiedTrayDeductions();
  const remaining = deductions.filter(({ id }) => !ids.includes(id));
  return remaining.length === deductions.length
    ? {}
    : { [VERIFIED_TRAY_DEDUCTIONS_KEY]: remaining };
}

function discardVerifiedTrayDeductionsForTab(tabId) {
  void queueTrayWrite(async () => {
    const deductions = await readVerifiedTrayDeductions();
    const remaining = deductions.filter((entry) => entry.tabId !== tabId);
    if (remaining.length !== deductions.length)
      await setStorage({ [VERIFIED_TRAY_DEDUCTIONS_KEY]: remaining });
  }).catch(() => {});
}

async function restoreVerifiedTrayDeduction(storageKey, rows, payload, chart) {
  if (
    storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
    typeof chart?.documentId !== 'string' ||
    !chart.documentId ||
    (chart.documentLifecycle && chart.documentLifecycle !== 'active') ||
    Object.keys(payload).length !== 2 ||
    typeof payload.token !== 'string' ||
    !/^[a-f0-9-]{36}$/.test(payload.token)
  )
    throw new Error(
      'Only the original chart can restore a verified tray dose.'
    );

  const deductions = await readVerifiedTrayDeductions();
  const entry = deductions.find(({ token }) => token === payload.token);
  if (!entry) return { restored: false };
  if (
    entry.id !== payload.id ||
    entry.tabId !== chart.tab.id ||
    entry.documentId !== chart.documentId
  )
    throw new Error(
      'Only the original chart can restore a verified tray dose.'
    );
  if (!entry.record) return { restored: true };

  const matches = rows.filter((row) => row?.id === entry.id);
  const [current] = matches;
  const original = entry.record;
  const remaining = getTrayRemainingDoses(current);
  const total = getTrayRemainingDoses({ total_doses: original.total_doses });
  if (
    matches.length > 1 ||
    (current &&
      (current.lot !== original.lot ||
        current.gtin !== original.gtin ||
        current.scanned_at !== original.scanned_at ||
        current.dose_tracking !== original.dose_tracking ||
        current.total_doses !== original.total_doses ||
        !Number.isSafeInteger(remaining) ||
        remaining >= Number.MAX_SAFE_INTEGER ||
        (total !== null && remaining >= total) ||
        current.dose_tracking === 'single_use'))
  )
    throw new Error(
      'The tray changed. The verified dose could not be restored.'
    );

  const record = current
    ? { ...current, remaining_doses: remaining + 1 }
    : getTrayRemainingDoses(original) === 1
      ? original
      : { ...original, remaining_doses: 1 };
  const nextRows = current
    ? rows.map((row) => (row === current ? record : row))
    : [...rows, record];
  // Keep the token for a retry after an interrupted reply, without the scan.
  const { record: _, ...restored } = entry;
  await setStorage({
    [storageKey]: nextRows,
    [VERIFIED_TRAY_DEDUCTIONS_KEY]: deductions.map((saved) =>
      saved === entry ? restored : saved
    )
  });
  recordTrayMutation(
    storageKey,
    'restore',
    'verified_fill',
    'restored',
    entry.id
  );
  return { restored: true };
}
