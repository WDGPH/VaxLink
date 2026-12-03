function clearPanoramaSelection(
  field,
  allowNoPlaceholder = false,
  canWrite = () => true,
  onDispatch
) {
  const blanks = [...(field?.options || [])].filter(
    (option) => !option.disabled && option.value === ''
  );
  if (
    blanks.length > 1 ||
    (!blanks.length && !allowNoPlaceholder) ||
    !canFillPanoramaControl(field) ||
    !field.value ||
    !canWrite()
  )
    return;
  assertPanoramaAutofillWrite();
  if (blanks.length) field.value = '';
  else field.selectedIndex = -1;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  onDispatch?.();
  assertPanoramaAutofillWrite();
  if (!canWrite()) return false;
  if (field.isConnected)
    field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (!canWrite()) return false;
  if (field.isConnected && !field.value && field.id?.endsWith('_input')) {
    const label = document.getElementById(
      field.id.replace(/_input$/, '_label')
    );
    if (getPanoramaAutofillForm()?.contains(label))
      label.textContent = field.options[field.selectedIndex]?.text || '';
  }
  return true;
}

function clearPanoramaNonMatchingLot(
  data,
  { resetAgent = true, observe } = {}
) {
  const owner = data._vaxlinkOwner;
  const widget = getPanoramaLotWidget();
  const selectedValue = getPanoramaNonemptyLotLabel(
    readPanoramaLotSelection(widget)
  );
  const visible = getPanoramaNonemptyLotLabel(widget?.label?.textContent);
  const selected = selectedValue || visible;
  const lot = normalizePanoramaLotToken(data.lot);
  const ownedAgent =
    owner.filledAgent &&
    getPanoramaCurrentAgentSelectionText(owner.form) === owner.filledAgent;
  const available = panoramaLotSelectOptions(widget?.select).filter(
    (option) => !option.disabled && getPanoramaNonemptyLotLabel(option.text)
  );
  const resetOwnedAgent =
    resetAgent &&
    ownedAgent &&
    !owner.initialAgent &&
    !owner.detailAgent &&
    !owner.initialLot &&
    !owner.sawMatchingLot &&
    !owner.lotSelectionWidgetId;
  const carriedSoleLot =
    widget?.select?.value &&
    owner.gridDetail &&
    matchesGridDetail(owner.gridDetail) &&
    available.length === 1 &&
    available[0].value === widget.select.value;
  const [step, , total] = (owner.step || '').split('-').map(Number);
  const input = {
    stage: 'lot_cleanup',
    step: step || 0,
    total: total || 0,
    row: owner.gridDetail?.detailRow ?? 0,
    requested: !!lot,
    current: isPanoramaAutofillCurrent(data),
    busy: !!isPrimeFacesAjaxBusy(),
    priorLot: !!owner.initialLot,
    carriedSoleLot: !!carriedSoleLot,
    selected: !!selected,
    ownsSelection: !!ownedAgent || owner.lotSelectionWidgetId === widget?.id,
    visibleDiffers: !!visible && visible !== selectedValue,
    nativeSelected: !!selectedValue,
    matchingLot: [selectedValue, visible].some((value) =>
      panoramaLotLabelMatches(value, lot)
    ),
    resetOwnedAgent: !!resetOwnedAgent
  };
  const decision =
    globalThis.VaxLinkDetailDecision.chooseNextDetailAction(input);
  observe?.(input, decision);
  if (decision.action === 'review') return 'review';
  if (decision.action === 'retain') return 'empty';
  let dispatched = false;
  const onDispatch =
    observe &&
    (() => {
      if (dispatched) return;
      dispatched = true;
      observe(input, decision, 'submitted');
    });

  // Panorama may reselect its only Lot. Reset an Agent only if this fill
  // selected it on an empty form and the same owned Agent is still current.
  if (decision.reason === 'cleanup_reset_agent') {
    const fields = getPanoramaDetailAgentFields(owner.form).filter(
      (field) => field.tagName === 'SELECT'
    );
    if (fields.length !== 1) return 'review';
    if (clearPanoramaSelection(fields[0], false, undefined, onDispatch)) {
      if (selected && widget) owner.lotSelectionWidgetId = widget.id;
      return 'changed';
    }
    // Panorama can narrow Agent to its selected option after applying its
    // default Lot. Clearing the owned Lot first can restore the blank Agent.
    if (!readAgreedNativeLot(widget)) return 'review';
  }
  if (!selected) return 'empty';
  if (!clearPanoramaSelection(widget.select, true, undefined, onDispatch))
    return 'review';
  return 'changed';
}

function cleanUpPanoramaLotMiss(data, resetAgent) {
  const owner = data._vaxlinkOwner;
  const originalLot = getPanoramaDisplayedLot(getPanoramaLotWidget());
  const originalAgent = getPanoramaCurrentAgentSelectionText(owner.form);
  const onLotCleanup = owner.gridDetail?.onLotCleanup;
  let chosenClear;
  let submittedClear;
  const observe =
    onLotCleanup &&
    ((input, decision, outcome) => {
      if (outcome === 'submitted') submittedClear = { input, decision };
      else if (decision.action === 'clear') chosenClear = { input, decision };
      onLotCleanup(input, decision, outcome);
    });
  const clear = () =>
    clearPanoramaNonMatchingLot(data, { resetAgent, observe });
  const report = (result) => {
    const attempt = submittedClear ?? chosenClear;
    if (attempt)
      onLotCleanup(
        attempt.input,
        attempt.decision,
        result === 'cleared' ? 'verified' : 'unavailable'
      );
    return result;
  };
  const fail = (error) => {
    report('review');
    throw error;
  };
  let result;
  try {
    result = runPanoramaAutofill(data, clear);
  } catch (error) {
    return fail(error);
  }
  if (result !== 'changed') return report(result || 'review');
  const confirmation = confirmPanoramaLotCleanup(
    data,
    originalLot,
    originalAgent,
    resetAgent,
    clear
  );
  return onLotCleanup ? confirmation.then(report, fail) : confirmation;
}

// PrimeFaces can put its default selection back in a replacement widget.
// Retry the same cleanup once, then read the current controls before reporting.
async function confirmPanoramaLotCleanup(
  data,
  originalLot,
  originalAgent,
  resetAgent,
  clear
) {
  const owner = data._vaxlinkOwner;
  const delivery =
    owner.scannerDelivery ||
    (owner.scannerRoute && { scannerRoute: owner.scannerRoute });
  const expectBlankAgent =
    resetAgent &&
    !owner.initialAgent &&
    !owner.detailAgent &&
    originalAgent &&
    originalAgent === owner.filledAgent;
  for (const retry of [true, false]) {
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (!isPanoramaAutofillCurrent(data)) return 'review';
    if (delivery && !(await checkPanoramaScannerRoute(delivery))) {
      stopPanoramaFillOwner(owner);
      return 'review';
    }
    if (
      !isPanoramaAutofillCurrent(data) ||
      (owner.gridDetail && !matchesGridDetail(owner.gridDetail))
    )
      return 'review';
    if (isPrimeFacesAjaxBusy()) continue;
    const widget = getPanoramaLotWidget();
    // A blank Agent can remove the Lot controls entirely. An ambiguous or
    // incomplete widget is different from the original empty surface.
    const lotControlAbsent =
      expectBlankAgent &&
      owner.initialLot === null &&
      !owner.form.querySelectorAll(PANORAMA_LOT_CONTROLS).length;
    if (
      (!widget?.select?.isConnected && !lotControlAbsent) ||
      (expectBlankAgent &&
        !getPanoramaDetailAgentFields(owner.form).some(
          (field) => field.tagName === 'SELECT' && field.isConnected
        ))
    )
      continue;
    const selected = getPanoramaDisplayedLot(widget);
    const agent = getPanoramaCurrentAgentSelectionText(owner.form);
    if (!selected && agent === (expectBlankAgent ? '' : originalAgent)) {
      if (!retry) return 'cleared';
      continue;
    }
    if (
      !retry ||
      (selected && selected !== originalLot) ||
      (agent !== originalAgent && !(expectBlankAgent && !agent))
    )
      return 'review';
    runPanoramaAutofill(data, clear);
  }
  return 'review';
}

function fillPanoramaLotFromSelect(widget, lotValue, canSelect = () => true) {
  const field = widget.select;
  if (!canFillPanoramaControl(field)) return false;
  const fundingChoices = getPanoramaLotFundingChoices(widget, lotValue);
  if (fundingChoices.length !== 1) return false;
  const [funding] = fundingChoices;
  const options = panoramaLotSelectOptions(field);
  const matched = findPanoramaLotChoice(
    options,
    (option) => option.text,
    lotValue,
    funding
  );
  if (!matched || matched.disabled) return false;

  assertPanoramaAutofillWrite();
  field.focus();
  assertPanoramaAutofillWrite();
  // Focusing can refresh options or expose the other funding category.
  const afterFocus = getPanoramaLotWidget();
  if (
    !field.isConnected ||
    afterFocus?.select !== field ||
    !hasOnlyPanoramaLotFunding(afterFocus, lotValue, funding) ||
    findPanoramaLotChoice(
      panoramaLotSelectOptions(field),
      (option) => option.text,
      lotValue,
      funding
    ) !== matched ||
    matched.disabled ||
    !canSelect(afterFocus, matched)
  )
    return false;
  if (panoramaWritingData?._vaxlinkOwner)
    panoramaWritingData._vaxlinkOwner.lotSelectionWidgetId = widget.id;
  field.value = matched.value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (field.isConnected)
    field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (field.isConnected) field.blur();
  assertPanoramaAutofillWrite();

  const current = getPanoramaLotWidget();
  if (
    current?.id !== widget.id ||
    !panoramaLotSelectionMatches(current, lotValue)
  )
    return false;
  if (current.select === field && current.label) {
    // The native value proves the match. Keep the visible label in sync while
    // Panorama processes the change and refreshes the dependent fields.
    current.label.textContent = readPanoramaLotSelection(current);
  }
  return true;
}

function setPanoramaFundedRadioValue(value) {
  const desired = String(value || '').trim();
  const radio = getPanoramaFundingRadios().find(
    (radio) => radio.value === desired
  );
  if (!radio) return 'not_found';
  if (radio.checked) return 'already';
  const box = radio
    .closest('.ui-radiobutton')
    ?.querySelector('.ui-radiobutton-box');
  if (box) {
    // Clicking the radio already starts a refresh. A second change can reset
    // Panorama's "Display Expired and Recalled Lots" checkbox.
    assertPanoramaAutofillWrite();
    box.click();
    if (radio.checked) {
      return 'clicked';
    }
  }
  assertPanoramaAutofillWrite();
  radio.checked = true;
  // The radio AJAX re-renders this panel with the right state, but during that
  // round trip the group still DISPLAYS the previous choice (the widget did
  // not take our click, so only the hidden input changed). Sync the widget
  // visuals immediately so the nurse sees their pick, not a SHOW_ALL blip;
  // the server response then replaces this with the authoritative markup.
  const group = radio.closest('table.ui-selectoneradio');
  if (group) {
    group.querySelectorAll('.ui-radiobutton-box').forEach((otherBox) => {
      otherBox.classList.remove('ui-state-active');
      const icon = otherBox.querySelector('.ui-radiobutton-icon');
      if (icon) {
        icon.classList.remove('ui-icon-bullet');
        icon.classList.add('ui-icon-blank');
      }
    });
  }
  if (box) {
    box.classList.add('ui-state-active');
    const icon = box.querySelector('.ui-radiobutton-icon');
    if (icon) {
      icon.classList.remove('ui-icon-blank');
      icon.classList.add('ui-icon-bullet');
    }
  }
  radio.dispatchEvent(new Event('change', { bubbles: true }));
  return 'clicked';
}

function blockIneligibleChartUse(data) {
  if (!globalThis.VaxLinkExpiryDate.blocksChartUse(data)) {
    const warning = globalThis.VaxLinkScanData?.productUseIssue(data);
    if (!warning) return null;
    warnPanoramaEntryBlocked(warning);
    return createAutofillResult('product_review', {
      success: false,
      error: warning
    });
  }
  const expiry = globalThis.VaxLinkExpiryDate.expiredVaccineDate(data);
  chartActivity?.record(data._vaxlinkOwner?.activity, 'stop', {
    reason: 'expired'
  });
  showVaxlinkToast({
    lot: data.lot,
    tradename: data.tradename,
    generic_name: data.generic_name,
    name: data.name,
    expiry,
    barcode_expiry: data.barcode_expiry,
    expiry_flag: 'expired',
    _expiryExtensionNotice:
      globalThis.VaxLinkScanData.expiryExtensionNotice(data),
    _chartUseBlocked: true,
    _scannerResultSound: data._scannerResultSound,
    reference_only: data.reference_only === true
  });
  return {
    success: false,
    status: 'expired',
    error: data.reference_only
      ? 'This lot is saved for reference only.'
      : 'Expired vaccine. Autofill stopped.'
  };
}

const LOT_DROPDOWN_OPEN_COOLDOWN_MS = 2000;
let lastLotDropdownOpenClickAt = 0;

function openPanoramaLotDropdown(widget) {
  if (isVisible(widget.panel)) return;
  const now = Date.now();
  if (now - lastLotDropdownOpenClickAt < LOT_DROPDOWN_OPEN_COOLDOWN_MS) return;
  const trigger = widget.root?.querySelector('.ui-selectonemenu-trigger');
  if (!isVisible(trigger)) return;

  // Use the visible widget only when the native select path is unavailable.
  lastLotDropdownOpenClickAt = now;
  assertPanoramaAutofillWrite();
  if (panoramaWritingData?._vaxlinkOwner)
    panoramaWritingData._vaxlinkOwner.openedLotWidget = widget.root;
  trigger.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (trigger.isConnected && !isVisible(widget.panel)) trigger.click();
}

function closePanoramaLotSearch(data) {
  const owner = data._vaxlinkOwner;
  const widget = getPanoramaLotWidget();
  if (!widget?.panel || !isPanoramaAutofillCurrent(data)) return;
  const filter = owner.lotSearchFilter;
  const searched =
    filter &&
    widget.panel.contains(filter) &&
    filter.value === String(data.lot);
  if (!searched && (!widget.root || owner.openedLotWidget !== widget.root))
    return;
  if (searched) {
    filter.value = '';
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    if (
      !isPanoramaAutofillCurrent(data) ||
      getPanoramaLotWidget()?.panel !== widget.panel
    )
      return;
    filter.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'Backspace', bubbles: true })
    );
  }
  if (
    isPanoramaAutofillCurrent(data) &&
    getPanoramaLotWidget()?.panel === widget.panel &&
    isVisible(widget.panel)
  ) {
    widget.root?.querySelector('.ui-selectonemenu-trigger')?.click();
  }
}

function fillPanoramaLotFromPanelItems(widget, lotValue) {
  const panel = widget.panel;
  if (!panel) return false;
  const filter = document.getElementById(`${widget.id}_filter`);
  const lotText = String(lotValue || '');
  if (
    panel.contains(filter) &&
    canFillPanoramaControl(filter) &&
    filter.value !== lotText
  ) {
    // Reusing the existing filter text avoids stealing focus on each retry.
    assertPanoramaAutofillWrite();
    filter.focus();
    assertPanoramaAutofillWrite();
    if (!filter.isConnected) return false;
    if (panoramaWritingData?._vaxlinkOwner)
      panoramaWritingData._vaxlinkOwner.lotSearchFilter = filter;
    filter.value = lotText;
    filter.dispatchEvent(new Event('input', { bubbles: true }));
    assertPanoramaAutofillWrite();
    if (!filter.isConnected) return false;
    filter.dispatchEvent(
      new KeyboardEvent('keyup', {
        key: lotText.slice(-1) || 'a',
        bubbles: true
      })
    );
    assertPanoramaAutofillWrite();
    if (!filter.isConnected) return false;
    filter.dispatchEvent(new Event('change', { bubbles: true }));
    assertPanoramaAutofillWrite();
  }
  if (!panel.isConnected || getPanoramaLotWidget()?.panel !== panel)
    return false;

  const fundingChoices = getPanoramaLotFundingChoices(widget, lotValue);
  if (fundingChoices.length !== 1) return false;
  const [funding] = fundingChoices;
  const items = panoramaLotPanelItems(panel);
  // A filtered-out exact option still matters when deciding whether a
  // similar-looking label is safe to use.
  const matched = findPanoramaLotChoice(
    items,
    panoramaLotPanelItemText,
    lotValue,
    funding
  );
  const available =
    matched &&
    !matched.classList.contains('ui-helper-hidden') &&
    matched.getAttribute('aria-disabled') !== 'true' &&
    isVisible(matched);
  if (!available) return false;
  const options = panoramaLotSelectOptions(widget.select);
  if (
    options.some((option) =>
      panoramaLotLabelMatches(option.text, lotValue, funding)
    )
  ) {
    const nativeMatch = findPanoramaLotChoice(
      options,
      (option) => option.text,
      lotValue,
      funding
    );
    if (
      !nativeMatch ||
      getPanoramaLotText(nativeMatch.text) !==
        getPanoramaLotText(panoramaLotPanelItemText(matched))
    )
      return false;
  }
  for (const type of ['mouseover', 'mousedown', 'mouseup']) {
    assertPanoramaAutofillWrite();
    if (!matched.isConnected) return false;
    if (panoramaWritingData?._vaxlinkOwner?.trayDose)
      panoramaWritingData._vaxlinkOwner.sawMatchingLot = true;
    matched.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  }
  assertPanoramaAutofillWrite();
  const beforeClick = getPanoramaLotWidget();
  if (
    !matched.isConnected ||
    !isVisible(matched) ||
    beforeClick?.panel !== panel ||
    !hasOnlyPanoramaLotFunding(beforeClick, lotValue, funding) ||
    findPanoramaLotChoice(
      panoramaLotPanelItems(panel),
      panoramaLotPanelItemText,
      lotValue,
      funding
    ) !== matched
  )
    return false;
  if (panoramaWritingData?._vaxlinkOwner)
    panoramaWritingData._vaxlinkOwner.lotSelectionWidgetId = widget.id;
  matched.click();
  assertPanoramaAutofillWrite();

  const current = getPanoramaLotWidget();
  return (
    current?.id === widget.id && panoramaLotSelectionMatches(current, lotValue)
  );
}

function tryFillPanoramaLot(lotValue, { panelRescue = false } = {}) {
  if (!lotValue) return false;
  const widget = getPanoramaLotWidget();
  if (!widget) return false;
  if (panoramaLotSelectionMatches(widget, lotValue)) return true;
  if (fillPanoramaLotFromSelect(widget, lotValue)) return true;
  // Let the native options refresh before driving the visible panel.
  if (canFillPanoramaControl(widget.select) && !panelRescue) return false;
  openPanoramaLotDropdown(widget);
  const current = getPanoramaLotWidget();
  return (
    current?.id === widget.id &&
    fillPanoramaLotFromPanelItems(current, lotValue)
  );
}

function tryFillPanoramaLotOrTrade(data, options) {
  if (!data) return false;
  if (data.lot) return tryFillPanoramaLot(data.lot, options);
  return fillPanoramaTradeName(data);
}

function hasPanoramaLotSelection(lotValue) {
  return panoramaLotSelectionMatches(getPanoramaLotWidget(), lotValue);
}

function hasPanoramaLotOrTradeSelection(data) {
  if (!data) return false;
  if (data.lot) {
    return hasPanoramaLotSelection(data.lot);
  }
  return hasPanoramaTradeSelection(data);
}
