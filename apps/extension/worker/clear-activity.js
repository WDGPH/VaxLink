async function checkTrayResetAllowed() {
  const stored = await getStorage([MULTIPLE_INJECT_QUEUE_KEY]);
  const tray = stored[MULTIPLE_INJECT_QUEUE_KEY];
  if (!Array.isArray(tray)) return;
  if (tray.some((row) => doseReservations(row).some((dose) => dose?.review)))
    throw new Error(
      'Nothing reset. Choose Review dose in the Immunization tray.'
    );
  if (tray.some((row) => doseReservations(row).length))
    throw new Error('Nothing reset. Check the dose in progress in Panorama.');
}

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
        await checkTrayResetAllowed();
        await deleteLegacyInventoryDatabase();
        await chrome.storage.local.remove([
          MULTIPLE_INJECT_QUEUE_KEY,
          VERIFIED_TRAY_DEDUCTIONS_KEY,
          TRAY_RESET_AT_KEY,
          INVENTORY_BATCH_KEY,
          PENDING_SCAN_INBOX_KEY,
          SKIPPED_DOSE_HISTORY_KEY,
          WORKFLOW_MODE_KEY,
          HUD_POSITION_KEY,
          HUD_HIDDEN_KEY,
          AUDIO_FEEDBACK_KEY,
          ...globalThis.VaxLinkWorkflow.NOTICE_STORAGE_KEYS,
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
        await chrome.storage.session.remove(VaxLinkWorkflow.TRAY_RECEIPT_KEY);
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
  }, true);
}

async function resetSelectedData(sections) {
  const trays = sections.includes('trays');
  const recent = sections.includes('recent');
  // Check the reservation inside the tray writer before clearing any section.
  // A held scan can move into either tray and uses these writers in this order.
  if (trays || recent)
    await withScannerActivityPaused(() =>
      queueTrayWrite(() =>
        mutatePendingInbox(async () => {
          if (trays) {
            await checkTrayResetAllowed();
            await setStorage({
              [MULTIPLE_INJECT_QUEUE_KEY]: [],
              [INVENTORY_BATCH_KEY]: [],
              [VERIFIED_TRAY_DEDUCTIONS_KEY]: [],
              [TRAY_RESET_AT_KEY]: Date.now()
            });
          }
          if (recent) {
            await chrome.storage.local.remove([
              PENDING_SCAN_INBOX_KEY,
              SKIPPED_DOSE_HISTORY_KEY
            ]);
            activeScannerDeliveries.clear();
            await chrome.storage.session.remove(RECENT_CHART_LOTS_KEY);
          }
        })
      )
    );
  if (sections.includes('hud'))
    await chrome.storage.local.remove(
      globalThis.VaxLinkWorkflow.HUD_POSITION_KEY
    );
  if (sections.includes('debug')) await recentActivity.clearDetails();
  if (sections.includes('analytics')) await resetAnalyticsCounts();
  if (sections.includes('scanner')) {
    const warning = await forgetSavedScanners();
    return { success: true, ...(warning && { warning }) };
  }
  return { success: true };
}

function handleClearActivityMessage(request, sender, sendResponse) {
  const selective = request.action === 'resetSelectedData';
  if (!selective && request.action !== 'clearLocalActivity') return;
  const sections = request.sections;
  const choices = ['analytics', 'debug', 'hud', 'recent', 'trays', 'scanner'];
  if (
    !isPopupMessageSender(sender) ||
    request.confirmed !== true ||
    Object.keys(request).length !== (selective ? 3 : 2) ||
    (selective &&
      (!Array.isArray(sections) ||
        !sections.length ||
        sections.length > choices.length ||
        new Set(sections).size !== sections.length ||
        ![...sections].every((key) => choices.includes(key))))
  ) {
    sendResponse({ success: false });
    return false;
  }
  return sendAsyncReply(
    sendResponse,
    selective ? resetSelectedData(sections) : clearLocalActivity(),
    'Reset could not finish. Try again.'
  );
}
