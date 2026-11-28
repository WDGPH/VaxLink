function clearPanoramaSelection(
  field,
  allowNoPlaceholder = false,
  canWrite = () => true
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

function clearPanoramaNonMatchingLot(data, { resetAgent = true } = {}) {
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
  if (
    !lot ||
    !isPanoramaAutofillCurrent(data) ||
    isPrimeFacesAjaxBusy() ||
    (owner.initialLot && !carriedSoleLot) ||
    (selected &&
      !carriedSoleLot &&
      owner.lotSelectionWidgetId !== widget?.id &&
      !ownedAgent) ||
    (visible &&
      visible !== selectedValue &&
      !(resetOwnedAgent && !selectedValue)) ||
    [selectedValue, visible].some((value) =>
      panoramaLotLabelMatches(value, lot)
    )
  )
    return 'review';

  // Panorama may reselect its only Lot. Reset an Agent only if this fill
  // selected it on an empty form and the same owned Agent is still current.
  if (resetOwnedAgent) {
    const fields = getPanoramaDetailAgentFields(owner.form).filter(
      (field) => field.tagName === 'SELECT'
    );
    if (fields.length === 1 && clearPanoramaSelection(fields[0])) {
      if (selected && widget) owner.lotSelectionWidgetId = widget.id;
      if (getPanoramaCurrentAgentSelectionText(owner.form)) return 'changed';
      const remainingLot = getPanoramaDisplayedLot(getPanoramaLotWidget());
      if (!remainingLot) return 'changed';
      if (remainingLot !== selected) return 'review';
    } else {
      return 'review';
    }
    if (getPanoramaLotWidget()?.select !== widget?.select) return 'changed';
    if (!readAgreedNativeLot(getPanoramaLotWidget())) return 'review';
  }
  if (!selected) return 'empty';
  if (!clearPanoramaSelection(widget.select, true)) return 'review';
  return 'changed';
}

function cleanUpPanoramaLotMiss(data, resetAgent) {
  const originalLot = getPanoramaDisplayedLot(getPanoramaLotWidget());
  const originalAgent = getPanoramaCurrentAgentSelectionText(
    data._vaxlinkOwner.form
  );
  const result = runPanoramaAutofill(data, () =>
    clearPanoramaNonMatchingLot(data, { resetAgent })
  );
  return result === 'changed'
    ? confirmPanoramaLotCleanup(data, originalLot, originalAgent, resetAgent)
    : result || 'review';
}

// PrimeFaces can put its default selection back in a replacement widget.
// Retry the same cleanup once, then read the current controls before reporting.
async function confirmPanoramaLotCleanup(
  data,
  originalLot,
  originalAgent,
  resetAgent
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
    if (
      !widget?.select?.isConnected ||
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
    runPanoramaAutofill(data, () =>
      clearPanoramaNonMatchingLot(data, { resetAgent })
    );
  }
  return 'review';
}

function fillPanoramaLotFromSelect(widget, lotValue) {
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
    matched.disabled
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
  if (!globalThis.VaxLinkExpiryDate.blocksChartUse(data)) return null;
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
    expiry_flag: 'expired',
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
