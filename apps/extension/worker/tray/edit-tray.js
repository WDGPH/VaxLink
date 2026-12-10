let trayWrites = Promise.resolve();
const TRAY_RESET_AT_KEY = 'vaxlink_tray_reset_at_v1';

const {
  getTrayDoseFields,
  canPinTrayDose,
  defaultChartDose,
  clearReservedMessage,
  clearChangedMessage,
  trayHasReservations,
  matchesTrayRows
} = globalThis.VaxLinkTrayDoses;
const MULTIPLE_INJECT_QUEUE_KEY = 'multiple_inject_queue_v1';
const INVENTORY_BATCH_KEY = 'inventory_scan_batch_v1';

// Scanner appends, tray edits, and Debug snapshots follow one order.
function queueTrayWrite(action) {
  trayWrites = trayWrites.catch(() => undefined).then(action);
  return trayWrites;
}
function mutateQueue(
  storageKey,
  operation,
  payload = {},
  popup = false,
  chart = null,
  inactiveDose = null,
  archiveSource
) {
  return queueTrayWrite(async () => {
    if (
      ![MULTIPLE_INJECT_QUEUE_KEY, INVENTORY_BATCH_KEY].includes(storageKey)
    ) {
      throw new Error('Invalid queue storage key');
    }
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
      throw new Error('Invalid queue payload');
    }
    if (['remove_skipped_dose', 'restore_skipped_dose'].includes(operation))
      return changeSkippedDose(
        storageKey,
        operation,
        payload,
        chart,
        popup ? 'popup' : (archiveSource ?? 'chart')
      );
    if (
      operation === 'add' &&
      (!Array.isArray(payload.records) ||
        payload.records.some(
          (row) =>
            !row ||
            typeof row !== 'object' ||
            Array.isArray(row) ||
            typeof row.id !== 'string' ||
            !row.id.trim() ||
            'locked_resume_order' in row ||
            'grid_pause' in row ||
            'dose_reservations' in row ||
            'unused_dose_release' in row
        ))
    ) {
      throw new Error('Queue add requires an array of records with IDs');
    }
    const doseOperation =
      operation === 'consume' ||
      DOSE_RESERVATION_OPERATIONS.includes(operation);
    if (
      (doseOperation ||
        [
          'remove',
          'setDoseCount',
          'setDosePinned',
          'reorder',
          'dismiss_catalogue_notice'
        ].includes(operation)) &&
      (typeof payload.id !== 'string' || !payload.id.trim())
    ) {
      throw new Error('Queue operation requires a record ID');
    }
    const stored = await getStorage([storageKey]);
    let rows = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
    if (operation === 'restore_verified_dose')
      return restoreVerifiedTrayDeduction(storageKey, rows, payload, chart);
    if (doseOperation)
      return changeTrayDose(
        storageKey,
        rows,
        operation,
        payload,
        popup,
        chart,
        inactiveDose
      );
    if (operation === 'add_from_history')
      return addRecentLotToTray(storageKey, rows, payload);
    if (operation === 'transfer')
      return transferTrayScans(storageKey, rows, payload);

    const originalCount = rows.length;
    const index = rows.findIndex((row) => row?.id === payload.id);
    const current = rows[index];
    const source = popup ? 'popup' : 'hud';

    if (operation === 'clear') {
      const { expectedRows } = payload;
      if (
        !Array.isArray(expectedRows) ||
        expectedRows.some((row) => typeof row !== 'string')
      )
        throw new Error('Refresh VaxLink and confirm the tray clear again.');
      if (trayHasReservations(rows)) {
        recordTrayMutation(storageKey, 'clear', source, 'blocked_reserved');
        throw new Error(clearReservedMessage);
      }
      // A scan can reach the writer before the confirmed clear does.
      if (!matchesTrayRows(rows, expectedRows)) {
        recordTrayMutation(storageKey, 'clear', source, 'changed');
        throw new Error(clearChangedMessage);
      }
    }
    if (
      ['remove', 'setDoseCount', 'setDosePinned'].includes(operation) &&
      rows.some((row) => row?.id === payload.id && doseReservations(row).length)
    )
      throw new Error(
        'Review the reserved dose on the original chart before changing the tray.'
      );

    let record = null;
    let addedScans;
    if (operation === 'add') {
      // Another popup may have cleared the trays while this entry was looking
      // up its first barcode or waiting for staff to confirm an expired lot.
      if (popup && payload.startedAt !== undefined) {
        if (!Number.isFinite(payload.startedAt))
          throw new Error('Invalid tray entry time.');
        const resets = await getStorage([
          ANALYTICS_STORAGE_KEY,
          TRAY_RESET_AT_KEY
        ]);
        if (
          scannerActivityReset ||
          payload.startedAt <= resets[ANALYTICS_STORAGE_KEY]?.resetAt ||
          payload.startedAt <= resets[TRAY_RESET_AT_KEY]
        )
          throw new Error('Local data was cleared. Enter the barcodes again.');
      }
      const { confirmedExpiredIds = [] } = payload;
      if (
        !Array.isArray(confirmedExpiredIds) ||
        confirmedExpiredIds.some(
          (id) => payload.records.filter((row) => row.id === id).length !== 1
        ) ||
        (confirmedExpiredIds.length &&
          (!popup || storageKey !== MULTIPLE_INJECT_QUEUE_KEY))
      )
        throw new Error('Invalid confirmation for expired lots.');
      const records =
        storageKey === MULTIPLE_INJECT_QUEUE_KEY
          ? payload.records.map((row) => {
              if (
                confirmedExpiredIds.includes(row.id) ||
                (popup &&
                  payload.confirmExpired === true &&
                  payload.records.length === 1)
              )
                return {
                  ...defaultChartDose(row),
                  reference_only: true,
                  expiry_flag: 'expired'
                };
              if (globalThis.VaxLinkExpiryDate.isExpiredVaccine(row))
                throw new Error('Confirm saving the expired lot for reference');
              return defaultChartDose(row);
            })
          : payload.records;
      rows = [...rows, ...records];
      if (popup) addedScans = records;
    } else if (operation === 'clear') {
      rows = [];
    } else if (operation === 'remove') {
      if (
        Object.hasOwn(payload, 'expectedSingleUseLot') &&
        (storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
          typeof payload.expectedSingleUseLot !== 'string' ||
          !payload.expectedSingleUseLot.trim() ||
          current?.dose_tracking !== 'single_use' ||
          current.lot !== payload.expectedSingleUseLot ||
          rows.findLastIndex((row) => row?.id === payload.id) !== index)
      )
        throw new Error('The dose changed. Check the Immunization tray.');
      rows = rows.filter((row) => row?.id !== payload.id);
    } else if (operation === 'dismiss_catalogue_notice') {
      if (
        current &&
        rows.findLastIndex((row) => row?.id === payload.id) !== index
      )
        throw new Error('The scan changed. Check the tray and try again.');
      if (
        !globalThis.VaxLinkNvcLotReport.showCatalogueMiss(current) &&
        !globalThis.VaxLinkNvcLotReport.showProductSupport(current)
      )
        return { rows, record, consumed: null };
      record = { ...current, catalogue_notice_dismissed: true };
      rows = rows.map((row) => (row === current ? record : row));
    } else if (operation === 'reorder') {
      if (
        typeof payload.targetId !== 'string' ||
        !payload.targetId.trim() ||
        payload.targetId === payload.id ||
        typeof payload.after !== 'boolean'
      )
        throw new Error('Choose where to move the scan.');
      const target = rows.findIndex((row) => row?.id === payload.targetId);
      if (
        index < 0 ||
        target < 0 ||
        rows.findLastIndex((row) => row?.id === payload.id) !== index ||
        rows.findLastIndex((row) => row?.id === payload.targetId) !== target
      )
        throw new Error('The tray changed. Try the move again.');
      rows = rows.slice();
      const [original] = rows.splice(index, 1);
      const moved = { ...original };
      delete moved.unused_dose_release;
      rows.splice(
        target - Number(index < target) + Number(payload.after),
        0,
        moved
      );
    } else if (operation === 'setDoseCount' || operation === 'setDosePinned') {
      const matches = rows.filter((row) => row?.id === payload.id);
      const [current] = matches;
      if (
        matches.length !== 1 ||
        payload.expected !== getTrayDoseFields(current)
      ) {
        throw new Error(
          'The saved dose changed. Check the tray and try again.'
        );
      }
      let changes;
      if (operation === 'setDoseCount') {
        if (!Number.isSafeInteger(payload.quantity) || payload.quantity < 1)
          throw new Error('Enter a whole number of doses greater than zero.');
        changes = {
          total_doses: payload.quantity,
          remaining_doses: payload.quantity,
          dose_tracking: 'manual'
        };
      } else {
        if (
          storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
          typeof payload.pinned !== 'boolean' ||
          !canPinTrayDose(current)
        )
          throw new Error(
            'Only a single or uncounted chart dose can be pinned.'
          );
        changes = {
          total_doses: null,
          remaining_doses: null,
          dose_tracking: payload.pinned ? 'retained' : 'single_use'
        };
      }
      record = { ...current, ...changes };
      delete record.locked_resume_order;
      delete record.grid_pause;
      delete record.unused_dose_release;
      rows = rows.map((row) => (row === current ? record : row));
    } else {
      throw new Error('Invalid queue operation');
    }
    let invalidated = {};
    if (operation === 'clear')
      invalidated = await invalidateVerifiedTrayDeductions(storageKey);
    else if (operation === 'add')
      invalidated = await invalidateVerifiedTrayDeductions(
        storageKey,
        payload.records.map(({ id }) => id)
      );
    else if (['remove', 'setDoseCount', 'setDosePinned'].includes(operation))
      invalidated = await invalidateVerifiedTrayDeductions(storageKey, [
        payload.id
      ]);
    await setStorage({ [storageKey]: rows, ...invalidated }).catch((error) => {
      if (operation === 'clear')
        recordTrayMutation(storageKey, 'clear', source, 'write_failed');
      throw error;
    });
    if (addedScans) await rememberTrayScans(addedScans).catch(() => undefined);
    if (operation === 'clear') {
      if (originalCount)
        recordTrayMutation(storageKey, 'clear', source, 'cleared');
      return { rows, record, consumed: null, clearedCount: originalCount };
    }
    if (operation === 'remove' && current)
      recordTrayMutation(storageKey, 'remove', source, 'removed', current.id);
    return { rows, record, consumed: null };
  });
}

async function transferTrayScans(storageKey, rows, payload) {
  if (
    !Array.isArray(payload.ids) ||
    !payload.ids.length ||
    payload.ids.some((id) => typeof id !== 'string' || !id.trim()) ||
    new Set(payload.ids).size !== payload.ids.length
  )
    throw new Error('Choose the scans to move.');

  const ids = new Set(payload.ids);
  const moving = rows.filter((row) => ids.has(row?.id));
  if (
    moving.length !== ids.size ||
    new Set(moving.map((row) => row.id)).size !== ids.size
  )
    throw new Error('The source tray changed. Choose the scans again.');
  if (moving.some((row) => doseReservations(row).length))
    throw new Error(
      'Review the reserved dose on the original chart before moving it.'
    );

  const toImmunization = storageKey === INVENTORY_BATCH_KEY;
  const destination = toImmunization
    ? MULTIPLE_INJECT_QUEUE_KEY
    : INVENTORY_BATCH_KEY;
  const transferred = moving.map((row) => {
    const moved = { ...row, id: crypto.randomUUID() };
    delete moved.locked_resume_order;
    delete moved.grid_pause;
    delete moved.unused_dose_release;
    if (!toImmunization) return moved;
    if (
      row.barcode_lot_missing ||
      typeof row.lot !== 'string' ||
      !row.lot.trim()
    )
      throw new Error('A scan needs a lot number to move to Immunization.');
    if (globalThis.VaxLinkExpiryDate.isExpiredVaccine(row)) {
      if (payload.confirmExpired !== true)
        throw new Error('Confirm before moving expired lots to Immunization.');
      moved.reference_only = true;
      moved.expiry_flag = 'expired';
    }
    return defaultChartDose(moved);
  });

  const destinationStored = await getStorage([destination]);
  const destinationRows = Array.isArray(destinationStored[destination])
    ? destinationStored[destination]
    : [];
  const remaining = rows.filter((row) => !ids.has(row?.id));
  // Write both trays together while the scan writer is still held.
  await setStorage({
    [storageKey]: remaining,
    [destination]: [...destinationRows, ...transferred],
    ...(await invalidateVerifiedTrayDeductions(storageKey, payload.ids))
  });
  return { rows: remaining, moved: transferred.length };
}
