async function notifyScannerTrayDestination(
  record,
  { destination, chart, preferences },
  scannerRoute
) {
  const { TRAY_RECEIPT_KEY, TRAY_RECEIPT_TITLE, trayReceiptMessage } =
    VaxLinkWorkflow;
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
    const reply = await sendScanToTab(destination.id, {
      action: 'showScannerTrayReceipt',
      reason
    });
    if (reply?.shown) return;
  }
  if (!['active', 'idle'].includes(await queryScannerIdleState())) return;
  chrome.notifications?.create(
    'vaxlink-live-tray-receipt',
    {
      type: 'basic',
      iconUrl: 'assets/icon-128.png',
      title: TRAY_RECEIPT_TITLE,
      message: trayReceiptMessage(reason),
      silent: true
    },
    () => void chrome.runtime.lastError
  );
}
