const recentActivity = globalThis.VaxLinkRecentActivity.createRecorder(
  getStorage,
  setStorage,
  getDebugSettingsAtExport,
  captureDebugTrayForExport
);

function recordTrayMutation(storageKey, action, source, result, id) {
  void recentActivity
    .recordWorker({
      event: 'tray_mutation',
      operation: 1,
      observedAt: Date.now(),
      ms: 0,
      mode: storageKey === INVENTORY_BATCH_KEY ? 'inventory' : 'multiple',
      stage: source === 'grid' || source === 'detail' ? source : 'none',
      action,
      source,
      result,
      ...(globalThis.VaxLinkRecentActivity.validScanKey(id) && { scanKey: id })
    })
    .catch(() => {});
}

function captureDebugTrayForExport(enqueueExport) {
  return queueTrayWrite(async () => {
    const saved = await getStorage([
      MULTIPLE_INJECT_QUEUE_KEY,
      SKIPPED_DOSE_HISTORY_KEY
    ]).catch(() => null);
    const observedAt = Date.now();
    // Join the Debug writer before a later tray change can enqueue its event.
    // The tray writer can continue once the storage snapshot has been read.
    enqueueExport((reference) => formatDebugTray(saved, observedAt, reference));
  });
}

async function formatDebugTray(saved, observedAt, reference) {
  if (!saved) return null;
  const rows = Array.isArray(saved[MULTIPLE_INJECT_QUEUE_KEY])
    ? saved[MULTIPLE_INJECT_QUEUE_KEY]
    : [];
  const removed = Array.isArray(saved[SKIPPED_DOSE_HISTORY_KEY])
    ? saved[SKIPPED_DOSE_HISTORY_KEY]
    : [];
  return {
    observedAt,
    ...globalThis.VaxLinkRecentActivity.trayBalance(rows),
    scans: await Promise.all(
      rows.slice(0, 250).map(async (row) => ({
        scanRef: await reference(row?.id),
        remaining: getTrayRemainingDoses(row),
        reservations: doseReservations(row).length,
        review: doseReservations(row).some((dose) => dose?.review === true),
        unusedRelease: !!row?.unused_dose_release?.token
      }))
    ),
    recentlyRemoved: await Promise.all(
      removed.slice(0, 20).map((row) => reference(row?.id))
    )
  };
}

async function getDebugSettingsAtExport() {
  const { AUTOFILL_STORAGE_KEYS, readAutofillPreferences } =
    globalThis.VaxLinkWorkflow;
  const stored = await getStorage([
    WORKFLOW_MODE_KEY,
    LEGACY_POPUP_MODE_KEY,
    ...AUTOFILL_STORAGE_KEYS
  ]);
  return {
    workflow: normalizeWorkflowMode(stored),
    autofill: readAutofillPreferences(stored)
  };
}

const traceMessageFields = {
  openRecentActivity: [],
  appendRecentActivity: ['token', 'source', 'rows'],
  getRecentActivity: [],
  setRecentActivity: ['enabled'],
  exportRecentActivity: [],
  recordPopupTrayUse: ['result']
};

function recordScannerLockActivity(
  event,
  fields,
  mode = 'multiple',
  stage = 'none'
) {
  const observedAt = Date.now();
  return recentActivity
    .open()
    .then((ticket) =>
      ticket?.token
        ? recentActivity.append(ticket.token, ticket.source, [
            {
              operation: 1,
              mode,
              stage,
              ms: 0,
              observedAt,
              event,
              ...fields
            }
          ])
        : undefined
    )
    .catch(() => {});
}

function handleRecentActivityMessage(request, sender, sendResponse) {
  const action = request?.action;
  if (typeof action !== 'string' || !Object.hasOwn(traceMessageFields, action))
    return;
  const fields = traceMessageFields[action];
  const popupUrl = chrome.runtime.getURL('popup.html');
  const chartAction =
    action === 'openRecentActivity' || action === 'appendRecentActivity';
  if (
    sender.id !== chrome.runtime.id ||
    (chartAction
      ? !isChartMessageSender(sender)
      : sender.url !== popupUrl &&
        sender.url !== `${popupUrl}#carry-support`) ||
    Object.keys(request).length !== fields.length + 1 ||
    !fields.every((key) => Object.hasOwn(request, key)) ||
    (action === 'setRecentActivity' && typeof request.enabled !== 'boolean') ||
    (action === 'recordPopupTrayUse' &&
      (sender.url !== popupUrl ||
        !globalThis.VaxLinkRecentActivity.trayUseResult(request.result)))
  ) {
    sendResponse({ success: false });
    return false;
  }

  let result;
  if (action === 'openRecentActivity') result = recentActivity.open();
  else if (action === 'appendRecentActivity') {
    result = recentActivity.append(request.token, request.source, request.rows);
  } else if (action === 'recordPopupTrayUse') {
    result = recordScannerLockActivity('tray_use', {
      source: 'popup',
      result: request.result
    });
  } else result = recentActivity.manage(action, request.enabled);

  result.then(
    (response) => sendResponse({ success: true, ...response }),
    () => sendResponse({ success: false })
  );
  return true;
}
