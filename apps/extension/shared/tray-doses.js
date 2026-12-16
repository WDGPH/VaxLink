(() => {
  // Both the background writer and the popup need the same dose rules.
  function positiveDoseCount(value) {
    const parsed = Number.parseInt(String(value ?? ''), 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
  }

  function getTrayRemainingDoses(row) {
    if (row?.dose_tracking === 'retained') return null;
    if (row?.dose_tracking === 'single_use') return 1;
    return (
      positiveDoseCount(row?.remaining_doses) ??
      positiveDoseCount(row?.total_doses)
    );
  }

  function getTrayReservations(row) {
    return Array.isArray(row?.dose_reservations) ? row.dose_reservations : [];
  }

  function trayDoseUseIssue(row, canTakeOver = false) {
    if (globalThis.VaxLinkExpiryDate.blocksChartUse(row))
      return 'This lot is expired or saved for reference. Choose another tray item.';
    const issue = globalThis.VaxLinkScanData.productUseIssue(row);
    if (issue) return issue;
    if (typeof row?.lot !== 'string' || !row.lot.trim())
      return 'The saved vaccine needs a lot number. Scan the barcode with the lot number.';
    const remaining = getTrayRemainingDoses(defaultChartDose(row));
    const reservations = getTrayReservations(row);
    if (remaining === null || reservations.length < remaining) return '';
    if (reservations.some((dose) => dose?.review))
      return 'Check the original chart before using this dose again.';
    return canTakeOver ? '' : 'All remaining doses are reserved on a chart.';
  }

  const clearReservedMessage =
    'The tray contains reserved doses. Finish them on the original chart. For Multiple Immunizations, finish Enter Details or remove the dose assignment from the Multiple grid.';
  const doseReviewQuestion =
    'Does the original immunization record include this vaccine and lot?';
  const clearChangedMessage =
    'The tray changed. Review the scans and try again.';
  const formNotReadyMessage =
    'VaxLink supports only Provider Recorded and Non-Provider Recorded single immunizations, and the Multiple Immunizations form. Select Use when the form is ready for entry.';

  function trayHasReservations(rows) {
    return rows.some((row) => getTrayReservations(row).length > 0);
  }

  function trayClearRow(row) {
    return JSON.stringify([
      typeof row?.id === 'string' ? row.id : null,
      getTrayDoseFields(row)
    ]);
  }

  function matchesTrayRows(rows, expected) {
    return (
      rows.length === expected.length &&
      rows.every((row, index) => trayClearRow(row) === expected[index])
    );
  }

  function getTrayDoseFields(row) {
    return JSON.stringify([
      row?.dose_tracking,
      row?.total_doses,
      row?.remaining_doses
    ]);
  }

  function canPinTrayDose(row) {
    return (
      row.dose_tracking === 'single_use' || getTrayRemainingDoses(row) === null
    );
  }

  function defaultChartDose(row) {
    return row.dose_tracking !== 'retained' &&
      getTrayRemainingDoses(row) === null
      ? { ...row, dose_tracking: 'single_use' }
      : row;
  }

  globalThis.VaxLinkTrayDoses = Object.freeze({
    positiveDoseCount,
    getTrayRemainingDoses,
    getTrayReservations,
    trayDoseUseIssue,
    clearReservedMessage,
    doseReviewQuestion,
    clearChangedMessage,
    formNotReadyMessage,
    trayHasReservations,
    matchesTrayRows,
    trayClearRow,
    getTrayDoseFields,
    canPinTrayDose,
    defaultChartDose
  });
})();
