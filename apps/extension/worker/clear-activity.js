function clearLocalActivity() {
  const {
    AUTOFILL_STORAGE_KEYS,
    WORKFLOW_MODE_KEY,
    HUD_POSITION_KEY,
    HUD_HIDDEN_KEY,
    AUDIO_FEEDBACK_KEY,
    SETTINGS_PANEL_OPEN_KEY
  } = globalThis.VaxLinkWorkflow;
  return withScannerActivityPaused(async () => {
    // A held scan can move into a tray. Hold both writers in the same order
    // as that move so it cannot restore a row after the reset.
    await queueTrayWrite(() =>
      mutatePendingInbox(async () => {
        const stored = await getStorage([MULTIPLE_INJECT_QUEUE_KEY]);
        if (
          Array.isArray(stored[MULTIPLE_INJECT_QUEUE_KEY]) &&
          stored[MULTIPLE_INJECT_QUEUE_KEY].some(
            (row) => doseReservations(row).length
          )
        )
          throw new Error(
            'Review the reserved dose on the original chart before clearing activity.'
          );
        await deleteLegacyInventoryDatabase();
        await chrome.storage.local.remove([
          MULTIPLE_INJECT_QUEUE_KEY,
          VERIFIED_TRAY_DEDUCTIONS_KEY,
          INVENTORY_BATCH_KEY,
          PENDING_SCAN_INBOX_KEY,
          SKIPPED_DOSE_HISTORY_KEY,
          WORKFLOW_MODE_KEY,
          HUD_POSITION_KEY,
          HUD_HIDDEN_KEY,
          AUDIO_FEEDBACK_KEY,
          SETTINGS_PANEL_OPEN_KEY,
          ...AUTOFILL_STORAGE_KEYS,
          // Older inventory installs also kept these records outside IndexedDB.
          'inventory_txn_ledger_v1',
          'inventory_cold_chain_incidents_v1',
          'inventory_reconciliation_signoffs_v1',
          'inventory_do_not_use_lots_v1'
        ]);
        activeScannerDeliveries.clear();
        await chrome.storage.session.remove(RECENT_CHART_LOTS_KEY);
      })
    );
    const [scanner, debug] = await Promise.allSettled([
      clearScannerActivity(),
      recentActivity.clear()
    ]);
    // Open charts start a new Debug recording when the Activity ID changes.
    await resetAnalyticsStore();
    if (scanner.status === 'rejected') throw scanner.reason;
    if (debug.status === 'rejected')
      throw new Error('Troubleshooting data could not be reset. Try again.');
    return { success: true, ...(scanner.value && { warning: scanner.value }) };
  });
}

function handleClearActivityMessage(request, sender, sendResponse) {
  if (request.action !== 'clearLocalActivity') return;
  if (
    !isPopupMessageSender(sender) ||
    request.confirmed !== true ||
    Object.keys(request).length !== 2
  ) {
    sendResponse({ success: false });
    return false;
  }
  return sendAsyncReply(
    sendResponse,
    clearLocalActivity(),
    'Reset could not finish. Try again.'
  );
}
