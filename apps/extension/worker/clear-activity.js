async function pendingTrayWrites() {
  const stored = await getStorage([MULTIPLE_INJECT_QUEUE_KEY]);
  const tray = stored[MULTIPLE_INJECT_QUEUE_KEY];
  return Array.isArray(tray)
    ? tray.flatMap(doseReservations).filter((dose) => !dose?.review)
    : [];
}

async function inactiveTrayDoses() {
  const pending = await pendingTrayWrites();
  return Promise.all(
    pending.map(async (dose) =>
      Number.isInteger(dose?.tabId) &&
      dose.documentId &&
      dose.token &&
      (await isDoseDocumentInactive(dose))
        ? dose
        : null
    )
  );
}

async function checkTrayResetAllowed(inactive) {
  // Recheck inside the writer. A new fill may have started while the
  // previous chart was answering, even for the same tray row.
  const pending = await pendingTrayWrites();
  if (
    pending.some(
      (dose) =>
        !inactive.some(
          (old) =>
            old &&
            old.token === dose.token &&
            old.tabId === dose.tabId &&
            old.documentId === dose.documentId
        )
    )
  )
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
    const inactive = await inactiveTrayDoses();
    // A held scan can move into a tray. Hold both writers in the same order
    // as that move so it cannot restore a row after the reset.
    await queueTrayWrite(() =>
      mutatePendingInbox(async () => {
        await checkTrayResetAllowed(inactive);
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
          globalThis.VaxLinkWorkflow.STARTUP_SOUND_KEY,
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
  const inactive = trays ? await inactiveTrayDoses() : [];
  // Check the reservation inside the tray writer before clearing any section.
  // A held scan can move into either tray and uses these writers in this order.
  if (trays || recent)
    await withScannerActivityPaused(() =>
      queueTrayWrite(() =>
        mutatePendingInbox(async () => {
          if (trays) {
            await checkTrayResetAllowed(inactive);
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
