let trayWrites = Promise.resolve();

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
            'dose_reservations' in row ||
            'unused_dose_release' in row
        ))
    ) {
      throw new Error('Queue add requires an array of records with IDs');
    }
    if (
      [
        'remove',
        'update',
        'consume',
        'setDoseCount',
        'setDosePinned',
        'reorder',
        ...DOSE_RESERVATION_OPERATIONS
      ].includes(operation) &&
      (typeof payload.id !== 'string' || !payload.id.trim())
    ) {
      throw new Error('Queue operation requires a record ID');
    }
    if (
      operation === 'update' &&
      (!payload.patch ||
        typeof payload.patch !== 'object' ||
        Array.isArray(payload.patch) ||
        ('id' in payload.patch && payload.patch.id !== payload.id) ||
        'dose_reservations' in payload.patch ||
        'unused_dose_release' in payload.patch)
    ) {
      throw new Error(
        'Queue update requires a patch that preserves the record ID'
      );
    }
    const stored = await getStorage([storageKey]);
    let rows = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
    const originalCount = rows.length;
    if (operation === 'add_from_history')
      return addRecentLotToTray(storageKey, rows, payload);
    if (operation === 'transfer')
      return transferTrayScans(storageKey, rows, payload);
    const index = rows.findIndex((row) => row?.id === payload.id);
    const current = rows[index];
    const reservations = doseReservations(current);
    const reservation =
      typeof payload.token === 'string'
        ? reservations.find(({ token }) => token === payload.token)
        : null;
    const ownsReservation =
      chart &&
      reservation?.tabId === chart.tab.id &&
      reservation.documentId === chart.documentId;

    let consumeReviewed = false;
    if (DOSE_RESERVATION_OPERATIONS.includes(operation)) {
      if (
        storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
        typeof chart?.documentId !== 'string' ||
        !chart.documentId ||
        typeof payload.token !== 'string' ||
        !/^[a-f0-9-]{36}$/.test(payload.token)
      )
        throw new Error('Open the chart again before using a tray dose.');

      if (operation === 'reserve_dose') {
        if (
          ![
            current?.lot,
            current?.tradename,
            current?.name,
            current?.generic_name
          ].some((value) => typeof value === 'string' && value.trim()) ||
          rows.findLastIndex((row) => row?.id === payload.id) !== index
        )
          throw new Error(
            'This vaccine is unavailable. Choose a tray item again.'
          );
        if (globalThis.VaxLinkExpiryDate.blocksChartUse(current))
          throw new Error(
            'This lot is expired or saved for reference. Choose another tray item.'
          );
        if (
          (payload.requireReservation === true && !reservation) ||
          (reservation && (!ownsReservation || reservation.review))
        )
          throw new Error(DOSE_REVIEW);
        const remaining = getTrayRemainingDoses(current);
        if (remaining === null) return { record: current, reserved: false };
        if (reservation) return { record: current, reserved: true };
        if (reservations.length >= remaining)
          throw new Error(
            reservations.some((dose) => !dose.review)
              ? DOSE_IN_USE
              : DOSE_REVIEW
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
          (!reservation.review && !inactiveOriginal)
        )
          throw new Error(
            'Check the original chart before resolving this dose.'
          );
        consumeReviewed = payload.used;
      }

      if (!consumeReviewed) {
        // A possible write holds the dose until staff verify the original chart.
        const saved =
          payload.written === true && operation === 'stop_dose'
            ? reservations.map((dose) =>
                dose === reservation ? { ...dose, review: true } : dose
              )
            : reservations.filter((dose) => dose !== reservation);
        rows = rows.slice();
        rows[index] = withDoseReservations(current, saved);
        if (
          operation === 'stop_dose' &&
          payload.written === false &&
          current.dose_tracking === 'single_use' &&
          !saved.length
        ) {
          // Delete may use only the release from its original document.
          const { token, tabId, documentId } = reservation;
          rows[index].unused_dose_release = { token, tabId, documentId };
        }
        await setStorage({ [storageKey]: rows });
        return { rows };
      }
    }

    if (
      (['remove', 'update', 'setDoseCount', 'setDosePinned'].includes(
        operation
      ) &&
        rows.some(
          (row) => row?.id === payload.id && doseReservations(row).length
        )) ||
      (operation === 'clear' &&
        rows.some((row) => doseReservations(row).length))
    )
      throw new Error(
        'Review the reserved dose on the original chart before changing the tray.'
      );

    let record = null;
    let consumed = null;
    if (operation === 'add') {
      const records =
        storageKey === MULTIPLE_INJECT_QUEUE_KEY
          ? payload.records.map((row) => {
              if (
                popup &&
                payload.confirmExpired === true &&
                payload.records.length === 1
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
    } else if (operation === 'update') {
      rows = rows.map((row) => {
        if (row?.id !== payload.id) return row;
        record = { ...row, ...payload.patch };
        delete record.locked_resume_order;
        delete record.unused_dose_release;
        if (row.reference_only === true) record.reference_only = true;
        return record;
      });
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
      delete record.unused_dose_release;
      rows = rows.map((row) => (row === current ? record : row));
    } else if (operation === 'consume' || consumeReviewed) {
      if (index >= 0) {
        if (
          !consumeReviewed &&
          (reservations.length || payload.token !== undefined) &&
          (!ownsReservation || reservation.review)
        )
          throw new Error(DOSE_IN_USE);
        consumed = current;
        const remaining = getTrayRemainingDoses(current);
        const saved = reservations.filter((dose) => dose !== reservation);
        if (remaining === null) record = current;
        else if (remaining > 1) {
          record = withDoseReservations(
            { ...current, remaining_doses: remaining - 1 },
            saved
          );
        }
        rows = rows.slice();
        if (record) rows[index] = record;
        else rows.splice(index, 1);
      }
    } else {
      throw new Error('Invalid queue operation');
    }
    await setStorage({ [storageKey]: rows });
    const source = popup ? 'popup' : 'hud';
    if (operation === 'clear' && originalCount)
      recordTrayMutation(storageKey, 'clear', source, 'cleared');
    else if (operation === 'remove' && current)
      recordTrayMutation(storageKey, 'remove', source, 'removed', current.id);
    else if (consumed && record !== consumed)
      recordTrayMutation(
        storageKey,
        'consume',
        consumeReviewed
          ? 'chart_review'
          : ownsReservation
            ? 'verified_fill'
            : popup
              ? 'popup'
              : 'chart',
        record ? 'decremented' : 'removed',
        consumed.id
      );
    if (operation === 'consume' && ownsReservation && consumed && !record)
      await rememberVerifiedChartLot(consumed).catch(() => {});
    return { rows, record, consumed };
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
    delete moved.unused_dose_release;
    if (!toImmunization) return moved;
    if (typeof row.lot !== 'string' || !row.lot.trim())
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
    [destination]: [...destinationRows, ...transferred]
  });
  return { rows: remaining, moved: transferred.length };
}
