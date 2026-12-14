async function notifyScannerTrayDestination(
  record,
  { destination, chart, preferences },
  scannerRoute
) {
  const { TRAY_RECEIPT_KEY } = VaxLinkWorkflow;
  const single = preferences[SINGLE_SCAN_AUTOFILL_KEY] !== false;
  const grid = preferences[GRID_SCAN_AUTOFILL_KEY] !== false;
  const form = chart?.formContext;
  const isSingle = ['provider_single', 'non_provider_single'].includes(
    form?.kind
  );
  const isGrid = form?.kind === 'multiple_grid';
  if (
    !record?.id ||
    (!single && !grid) ||
    (isSingle && !single) ||
    (isGrid && !grid) ||
    form?.kind === 'multiple_detail' ||
    VaxLinkWorkflow.noticeDuration('review', preferences) === 'off'
  )
    return;
  const reason =
    form?.blockedBy === 'already_has_vaccine'
      ? 'occupied'
      : form?.blockedBy === 'panorama_busy'
        ? 'loading'
        : isSingle || isGrid
          ? 'unready'
          : 'no_form';
  await chrome.storage.session.set({
    [TRAY_RECEIPT_KEY]: { recordId: record.id, reason, savedAt: Date.now() }
  });
  // Only the originally focused, still active document may show the chart notice.
  if (
    destination &&
    chart &&
    !chart.stale &&
    scannerRoute &&
    (await getActiveScannerChartRoute(destination.id, scannerRoute)).success
  ) {
    chrome.tabs.sendMessage(
      destination.id,
      { action: 'showScannerTrayReceipt', reason },
      { frameId: 0 },
      () => void chrome.runtime.lastError
    );
  }
}
