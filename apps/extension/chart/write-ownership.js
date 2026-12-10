let stopPanoramaLotTradeWatcher = null;

let panoramaAutofillOwner = null;
let panoramaWritingData = null;

function getPanoramaAutofillForm() {
  const forms = new Set(
    getFields([
      ...getPanoramaAgentSelectors(),
      'input[id*="dateAdministedDate:dateInput_input"]',
      'tbody[id*="historicalfactoryTable:dataTable_data"]'
    ])
      .map((node) => node.closest('form'))
      .filter(Boolean)
  );
  return forms.size === 1 ? [...forms][0] : null;
}

function isPanoramaChartActive() {
  return document.visibilityState === 'visible' && document.hasFocus();
}

function invalidateAutomaticPanoramaContext(reason) {
  blurMultipleSession(reason);
  // A return to this tab cannot revive a scan pinned before focus was lost.
  if (panoramaAutofillOwner?.automatic)
    cancelPanoramaAutofill({ focusOnly: true });
  else panoramaContextGeneration += 1;
}

function beginPanoramaAutofill(
  data = {},
  explicit = true,
  { automatic = !explicit, startBy = null } = {}
) {
  const form = getPanoramaAutofillForm();
  const url = location.href;
  const step = getPanoramaMultiStepIndicatorKey({ visibleOnly: true });
  const { kind } = getPanoramaFormContext({ checkReadiness: false });
  // Automatic retries keep a cancelled owner. A new form/context or a
  // deliberate scan/Fill action can start again after staff take over.
  if (
    explicit ||
    !panoramaAutofillOwner ||
    panoramaAutofillOwner.form !== form ||
    panoramaAutofillOwner.url !== url ||
    panoramaAutofillOwner.step !== step ||
    panoramaAutofillOwner.kind !== kind
  ) {
    clearDuplicateLotSelectionWarning();
    cancelPanoramaAutofill();
    panoramaAutofillOwner = {
      document,
      form,
      url,
      step,
      kind,
      detailAgent:
        kind === 'multiple_detail'
          ? panoramaAgentIdentity(getPanoramaCurrentAgentSelectionText(form))
          : '',
      mode: activeWorkflowMode,
      automatic,
      startBy,
      autoResolveFunding: autofillSettings[AUTO_RESOLVE_FUNDING_KEY] !== false,
      fundingBucketsChecked: new Set(),
      cancelled: false
    };
  }
  data._vaxlinkOwner = panoramaAutofillOwner;
  return data;
}

function isPanoramaAutofillCurrent(data) {
  const owner = data?._vaxlinkOwner;
  if (!owner || owner !== panoramaAutofillOwner || owner.cancelled)
    return false;
  const current =
    !panoramaEntryBlockReason() &&
    owner.document === document &&
    owner.form?.isConnected &&
    owner.form === getPanoramaAutofillForm() &&
    owner.url === location.href &&
    owner.mode === activeWorkflowMode &&
    owner.step === getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) &&
    owner.kind === getPanoramaFormContext({ checkReadiness: false }).kind &&
    (owner.kind !== 'multiple_detail' ||
      (owner.detailAgent &&
        panoramaAgentIdentity(
          getPanoramaCurrentAgentSelectionText(owner.form)
        ) === owner.detailAgent)) &&
    (!owner.automatic || isPanoramaChartActive()) &&
    (!owner.trayDose || document.visibilityState === 'visible') &&
    (!owner.lockedResumeSingleChart ||
      owner.writeAttempted ||
      getLockedScanChart() === owner.lockedResumeSingleChart) &&
    (!owner.lockedResumeGridTarget ||
      isLockedResumeGridTargetCurrent(
        owner.lockedResumeGridTarget,
        owner.gridAssignment
      )) &&
    (!owner.gridAssignment ||
      isGridAssignmentCurrent(owner.gridAssignment, owner.form)) &&
    (!owner.isCarryCurrent || owner.isCarryCurrent()) &&
    (owner.writeAttempted ||
      owner.startBy === null ||
      Date.now() < owner.startBy);
  if (!current) cancelPanoramaAutofill();
  return !!current;
}

function updatePanoramaWorkflowMode(mode) {
  if (activeWorkflowMode === mode) return;
  clearDuplicateLotSelectionWarning();
  lockedScanChart = null;
  retirePausedGrid();
  endMultipleSession('workflow_changed');
  cancelPanoramaAutofill();
  panoramaAutofillOwner = null;
  activeWorkflowMode = mode;
  if (hudInitialized) {
    updateInventoryModeNotice();
    updatePanoramaTabNotice();
  }
}

function cancelPanoramaAutofill({ focusOnly = false } = {}) {
  panoramaContextGeneration += 1;
  if (!focusOnly) trayUseContextGeneration += 1;
  stopPanoramaFillOwner(panoramaAutofillOwner);
  if (stopPanoramaLotTradeWatcher) stopPanoramaLotTradeWatcher();
}

function stopPanoramaFillOwner(owner) {
  if (!owner) return;
  if (owner === panoramaAutofillOwner && toastFundingSlot)
    toastFundingSlot.innerHTML = '';
  owner.cancelled = true;
  if (owner.detailOutcome !== 'verifying') owner.onLockedResumeSettled?.(false);
  void stopTrayDose(owner);
  void reportPanoramaScannerVerification(owner, false);
}

function handlePanoramaAutofillUserInteraction(event) {
  if (!event.isTrusted) {
    const owner = panoramaAutofillOwner;
    // Panorama can change the native Agent without replacing the form.
    if (
      owner?.detailAgent &&
      !owner.cancelled &&
      ['input', 'change'].includes(event.type) &&
      getPanoramaDetailAgentFields(owner.form).includes(event.target)
    )
      isPanoramaAutofillCurrent({ _vaxlinkOwner: owner });
    return;
  }
  if (
    event.type === 'keydown' &&
    (event.ctrlKey ||
      event.metaKey ||
      event.altKey ||
      ['Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock'].includes(
        event.key
      ))
  )
    return;
  const target = event.target;
  const control = target?.closest?.(
    'input, select, textarea, button, a, label, [contenteditable], [role="button"], .ui-selectonemenu, .ui-selectonemenu-item, [role="option"], .ui-radiobutton, .ui-chkbox'
  );
  if (!control) return;
  const form = getPanoramaAutofillForm();
  if (!form) return;
  // Opening or dismissing Panorama's confirmation does not reset the form.
  // The trusted Confirm click stops the writer and releases its reservations.
  if (
    ['pointerdown', 'keydown'].includes(event.type) &&
    isPanoramaResetInteraction(form, control)
  )
    return;
  const overlay = target.closest(
    '.ui-selectonemenu-panel, .ui-datepicker, [role="listbox"], [role="dialog"]'
  );
  // PrimeFaces may append a dropdown to the document body. Match its exact
  // widget ID or an explicit ARIA link; another form's popup is unrelated.
  const linked =
    overlay?.id &&
    ((overlay.id.endsWith('_panel') &&
      form.contains(document.getElementById(overlay.id.slice(0, -6)))) ||
      [...form.querySelectorAll('[aria-controls], [aria-owns]')].some((node) =>
        `${node.getAttribute('aria-controls') || ''} ${node.getAttribute('aria-owns') || ''}`
          .split(/\s+/)
          .includes(overlay.id)
      ));
  if (form.contains(control) || linked) {
    if (pausedGrid?.chart.form === form) retirePausedGrid();
    const owner = panoramaAutofillOwner;
    if (
      lockedScanChart?.form === form &&
      lockedScanChart.kind !== 'multiple_grid'
    )
      lockedScanChart = null;
    if (preserveLotAfterHoldingPoint(owner, form, control, overlay, event))
      return;
    if (
      owner?.gridDetail &&
      !owner.holdingPointRefresh &&
      owner.detailFieldsObserved &&
      !owner.detailOutcome &&
      isPanoramaAutofillCurrent({ _vaxlinkOwner: owner })
    ) {
      const site = gridDetailSiteControl(form);
      if (
        site &&
        (site.contains(control) || overlay?.id === `${site.id}_panel`)
      ) {
        // Staff can choose Site while the requested fields settle. Any work
        // that remains for this fill is readback only.
        owner.detailReadOnly = true;
        return;
      }
    }
    const action = form.contains(control) && getPanoramaMultipleAction(control);
    const nativeDetailAction = ['next', 'delete', 'finish'].includes(action);
    if (!nativeDetailAction) clearPreviousDetailLotNotice();
    if (
      activeMultipleSession &&
      getPanoramaFormContext().kind === 'multiple_detail'
    ) {
      // Validation can keep this detail open. Leave its pending assignment in
      // place when staff use a native detail action.
      if (!nativeDetailAction) void takeOverMultipleDetail('staff_input');
    }
    beginPanoramaAutofill({}, false);
    cancelPanoramaAutofill();
  }
}

// Retain the same owner during one synchronous pass, even if a page event
// starts a newer fill. Focus/change/click handlers can replace the form before
// returning, so check again before the next field write or event.
function runPanoramaAutofill(data, callback) {
  if (!isPanoramaAutofillCurrent(data)) return false;
  const previous = panoramaWritingData;
  panoramaWritingData = data;
  try {
    return callback();
  } finally {
    panoramaWritingData = previous;
  }
}

function assertPanoramaAutofillWrite() {
  if (!panoramaWritingData) return;
  if (!isPanoramaAutofillCurrent(panoramaWritingData)) {
    throw new Error('Autofill stopped: form changed or manual takeover');
  }
  // Even focusing a control can run Panorama handlers.
  panoramaWritingData._vaxlinkOwner.writeAttempted = true;
}

function recordFundingComparison(data, outcome) {
  const owner = data._vaxlinkOwner;
  const funding = getPanoramaFundedRadioValue();
  if (
    !owner.autoResolveFunding ||
    owner.fundingComparisonRecorded ||
    data._fundedRadioChoice ||
    isExplicitPanoramaFundingValue(funding) ||
    (funding !== 'SHOW_ALL' && getPanoramaFundingRadios().length)
  )
    return;
  owner.fundingComparisonRecorded = true;
  recordChartEvent(
    'funding_comparison',
    { outcome },
    {
      workflow: data._vaxlinkQueueContext?.workflow || owner.mode
    },
    owner.activity
  );
}

// Compare successive reads on this operation. DOM nodes and option text stay
// on the page. Only the bounded statuses below go into the Debug export.
function observePanoramaDetail(data) {
  const owner = data._vaxlinkOwner;
  const trace = owner.activity;
  if (!chartActivity?.isCurrent(trace)) return null;
  const form = owner.form;
  if (!trace.detailSample && owner.kind === 'multiple_detail') {
    const step = /^(\d{1,4})-of-(\d{1,4})$/.exec(owner.step);
    if (step && Number(step[1]) > 0 && Number(step[1]) <= Number(step[2]))
      chartActivity.record(trace, 'detail_position', {
        step: Number(step[1]),
        total: Number(step[2])
      });
  }
  const reasons = getFields(getPanoramaReasonForImmunizationSelectors(), form);
  const reason = reasons.length === 1 ? reasons[0] : null;
  const label =
    reason?.id &&
    document.getElementById(reason.id.replace(/_input$/, '_label'));
  const { dateField, timeField } = getPanoramaAdministeredDateTimeFields(data, {
    includeDisabled: true
  });
  const consent = getFields(getPanoramaConsentReasonSelectors(), form)[0];
  const lot = readPanoramaLotList();
  const nodes = { reason, label, time: timeField, date: dateField, consent };
  const previous = trace.detailSample;
  const changed = previous
    ? Object.keys(nodes).filter((key) => previous.nodes[key] !== nodes[key])
    : [];
  if (previous && !samePanoramaLotList(previous.lot, lot)) changed.push('lot');
  const desired = normalizeForMatch(
    getPanoramaReasonForImmunizationValue(data)
  );
  const reasonStatus = (text) => {
    const normalized = normalizeForMatch(text || '');
    if (!normalized || ['select', 'select one'].includes(normalized))
      return 'blank';
    return normalized === desired ? 'requested' : 'other';
  };
  const option = reason?.options?.[reason.selectedIndex];
  const native = !reason
    ? 'missing'
    : !reason.value
      ? 'blank'
      : reasonStatus(option?.text);
  const shown = (node) =>
    node &&
    form.contains(node) &&
    isVisible(node) &&
    getComputedStyle(node).visibility === 'visible';
  const visible = shown(label)
    ? reasonStatus(label.textContent)
    : shown(reason)
      ? native
      : 'missing';
  const value = String(timeField?.value || '').trim();
  const time = !timeField
    ? 'missing'
    : !panoramaDateTimeHasValue(value)
      ? 'blank'
      : /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)
        ? 'complete'
        : 'partial';
  const radio = getPanoramaFundedRadioValue();
  const funding =
    radio === 'SHOW_ALL' || isExplicitPanoramaFundingValue(radio) ? radio : '';
  const fields = { funding, native, visible, time };
  const signature = JSON.stringify(fields);
  trace.detailSample = { nodes, lot, signature };
  if (changed.length || previous?.signature !== signature)
    chartActivity.record(trace, 'detail_readback', { ...fields, changed });
  return fields;
}

// Some JSF pages expose the completed AJAX request in this scripting world.
// Record only an identifiable source on the owned form. DOM reads alone
// cannot tell which request caused a replacement.
let observedAjaxApi;
function observePanoramaAjax() {
  const ajax = (globalThis.faces || globalThis.jsf)?.ajax;
  if (!ajax?.addOnEvent || observedAjaxApi === ajax) return;
  let request;
  ajax.addOnEvent((event) => {
    if (event.status === 'success') {
      if (request && event.source === request.source)
        chartActivity.record(request.trace, 'ajax_complete', {
          source: request.kind
        });
      request = null;
      return;
    }
    if (event.status !== 'begin') return;
    request = null;
    const owner = panoramaAutofillOwner;
    if (
      !owner ||
      !chartActivity?.isCurrent(owner.activity) ||
      owner.cancelled ||
      !owner.form?.isConnected ||
      owner.form !== getPanoramaAutofillForm() ||
      owner.step !== getPanoramaMultiStepIndicatorKey({ visibleOnly: true })
    )
      return;
    const source =
      typeof event.source === 'string'
        ? document.getElementById(event.source)
        : event.source;
    if (!source || !owner.form.contains(source)) return;
    const id = source.id || '';
    const kind = id.includes('fundedRadio:')
      ? 'funding'
      : id.includes('LotInfo:lotNumberSelect')
        ? 'lot'
        : id.includes('consentReadinessReasonSelect:')
          ? 'consent'
          : 'unknown';
    request = { trace: owner.activity, source: event.source, kind };
  });
  observedAjaxApi = ajax;
}
