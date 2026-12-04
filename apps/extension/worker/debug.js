const recentActivity = globalThis.VaxLinkRecentActivity.createRecorder(
  createEventStore(
    globalThis.VaxLinkRecentActivity.sessionKey,
    globalThis.VaxLinkRecentActivity.isPackagedAlpha()
      ? {
          get: getStorage,
          set: setStorage,
          remove: (key) => chrome.storage.local.remove(key)
        }
      : chrome.storage.session
  ),
  getStorage,
  setStorage,
  getDebugSettingsAtExport,
  captureDebugTrayForExport
);

function recordTrayMutation(storageKey, action, source, result, id) {
  void recordWorkerActivity(
    'tray_mutation',
    {
      action,
      source,
      result,
      ...(globalThis.VaxLinkRecentActivity.validScanKey(id) && { scanKey: id })
    },
    storageKey === INVENTORY_BATCH_KEY ? 'inventory' : 'multiple',
    source === 'grid' || source === 'detail' ? source : 'none'
  );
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
  recordPopupTrayAction: ['event', 'mode', 'result']
};

function validPopupTrayAction({ event, mode, result }) {
  const { trayClearResult, trayUseResult } = globalThis.VaxLinkDebugFields;
  if (event === 'tray_use') return mode === 'multiple' && trayUseResult(result);
  return (
    event === 'tray_clear' &&
    ['multiple', 'inventory'].includes(mode) &&
    trayClearResult(result)
  );
}

function recordWorkerActivity(
  event,
  fields,
  mode = 'multiple',
  stage = 'none',
  related
) {
  const operation = {
    operation: 1,
    ms: 0,
    mode,
    stage,
    observedAt: fields.observedAt ?? Date.now()
  };
  return recentActivity
    .recordWorker(
      { ...operation, event, ...fields },
      ...(related ? [{ ...operation, ...related }] : [])
    )
    .catch(() => {});
}

const recordWorkerEvent = globalThis.VaxLinkActivityEvents.createRecorder(
  (metric, usage) => void logAnalyticsEvent(metric, usage).catch(() => {}),
  recordWorkerActivity
);

function recordScannerQueueLookup(mode, lookup, barcode, usage) {
  if (barcode) {
    void recordWorkerEvent('barcode', barcode, usage, mode, 'none', {
      event: 'nvc_lookup',
      ...lookup
    });
  } else {
    void recordWorkerActivity('nvc_lookup', lookup, mode);
  }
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
    (action === 'recordPopupTrayAction' &&
      (sender.url !== popupUrl || !validPopupTrayAction(request)))
  ) {
    sendResponse({ success: false });
    return false;
  }

  let result;
  if (action === 'openRecentActivity') result = recentActivity.open();
  else if (action === 'appendRecentActivity') {
    result = recentActivity.append(request.token, request.source, request.rows);
  } else if (action === 'recordPopupTrayAction') {
    // Acknowledge the observation even when Debug is off.
    result = recordWorkerActivity(
      request.event,
      { source: 'popup', result: request.result },
      request.mode
    ).then(() => undefined);
  } else result = recentActivity.manage(action, request.enabled);

  result.then(
    (response) => sendResponse({ success: true, ...response }),
    () => sendResponse({ success: false })
  );
  return true;
}
