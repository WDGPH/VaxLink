function normalizePanoramaLotToken(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

const PANORAMA_FUNDING_CHOICES = ['PUBLICLY_FUNDED', 'NON_PUBLICLY_FUNDED'];

function getPanoramaFundingRadios() {
  const form =
    panoramaWritingData?._vaxlinkOwner?.form || getPanoramaAutofillForm();
  return Array.from(
    form?.querySelectorAll?.('input[id*="fundedRadio:selectOneRadio"]') || []
  );
}

function getPanoramaFundedRadioValue() {
  const checked = getPanoramaFundingRadios().find((radio) => radio.checked);
  return String(checked?.value || '').trim();
}

function isExplicitPanoramaFundingValue(value) {
  return PANORAMA_FUNDING_CHOICES.includes(value);
}

function getPanoramaFundingLabel(value) {
  if (value === 'PUBLICLY_FUNDED') return 'Publicly Funded';
  if (value === 'NON_PUBLICLY_FUNDED') return 'Non-Publicly Funded';
  if (value === 'SHOW_ALL') return 'Show All';
  return 'funding filter';
}

function readPanoramaLotLabel(optionText) {
  // Labels can add expiry and funding. A dash inside the Lot is part of
  // its identity, including segments such as PF in ABC1-PF-2.
  const expiry = /(?:\s+(?:[-–—|,]\s*)?|\s*\(\s*)exp(?:iry|iration)?[.\s:]/i;
  const funding =
    /(?:\s+(?:[-–—|,]\s*)?|\s*\(\s*)(?:npf|pf|(?:non[-_ ]?)?publicly[ _-]+funded)\s*\)?$/i;
  const [lotAndFunding, expiryText] = String(optionText || '')
    .trim()
    .split(expiry, 2);
  const label = lotAndFunding.trim();
  const fundingNote = label.match(funding)?.[0] || '';
  const lot = label.replace(funding, '').trim().toUpperCase();
  const prefixed = lot.startsWith('N-');
  const markedNonPublic = /npf|non[-_ ]?publicly/i.test(fundingNote);
  return {
    lot,
    manufacturerLot: prefixed ? lot.slice(2) : lot,
    expiryText: expiryText?.trim() || '',
    // Panorama requires N- for an NPF entry. Disagreeing marks are ambiguous.
    funding:
      fundingNote && prefixed !== markedNonPublic
        ? null
        : prefixed
          ? 'NON_PUBLICLY_FUNDED'
          : 'PUBLICLY_FUNDED'
  };
}

function getPanoramaLotText(optionText) {
  return readPanoramaLotLabel(optionText).lot;
}

function getPanoramaNonemptyLotLabel(value) {
  const lot = getPanoramaLotText(value);
  return /^(?:[-–— ]*(?:SELECT(?: ONE)?|NO RECORDS(?: FOUND)?)?[-–— ]*)$/.test(
    lot
  )
    ? ''
    : lot;
}

function getPanoramaManufacturerLotText(optionText, funding) {
  const label = readPanoramaLotLabel(optionText);
  return label.funding && (!funding || label.funding === funding)
    ? label.manufacturerLot
    : '';
}

function panoramaLotLabelMatches(optionText, lotValue, funding) {
  const lotToken = normalizePanoramaLotToken(lotValue);
  return (
    !!lotToken &&
    normalizePanoramaLotToken(
      getPanoramaManufacturerLotText(optionText, funding)
    ) === lotToken
  );
}

function isPanoramaNativeLotEnabled(option) {
  return !option.disabled && !option.matches?.(':disabled');
}

function isPanoramaPanelLotEnabled(item) {
  return (
    !item.classList.contains('ui-state-disabled') &&
    item.getAttribute('aria-disabled') !== 'true'
  );
}

function readPanoramaLotChoices(items, textOf, lotValue, funding, isEnabled) {
  const exact = String(lotValue || '')
    .trim()
    .toUpperCase();
  if (!exact) return { enabled: [], exact: false };
  const exactMatches = items.filter(
    (item) => getPanoramaManufacturerLotText(textOf(item), funding) === exact
  );
  // A disabled exact match cannot authorize choosing a similar spelling.
  const enabled = (
    exactMatches.length
      ? exactMatches
      : items.filter((item) =>
          panoramaLotLabelMatches(textOf(item), lotValue, funding)
        )
  ).filter(isEnabled);
  return { enabled, exact: exactMatches.length > 0 };
}

function findPanoramaLotChoice(items, textOf, lotValue, funding, isEnabled) {
  const { enabled } = readPanoramaLotChoices(
    items,
    textOf,
    lotValue,
    funding,
    isEnabled
  );
  return enabled.length === 1 ? enabled[0] : null;
}

function panoramaLotSelectOptions(field) {
  return Array.from(field?.options || []).filter((option) => option.value);
}

function normalizePanoramaNativeLotLabel(label) {
  return String(label || '')
    .trim()
    .replace(/\s+/g, ' ');
}

function samePanoramaNativeLotLabel(left, right) {
  return (
    normalizePanoramaNativeLotLabel(left.text) ===
      normalizePanoramaNativeLotLabel(right.text) &&
    normalizePanoramaNativeLotLabel(left.label ?? left.text) ===
      normalizePanoramaNativeLotLabel(right.label ?? right.text) &&
    left.parentElement === right.parentElement
  );
}

function readPanoramaNativeLotChoice(
  options,
  lotValue,
  funding,
  { allowDuplicates = false, selected } = {}
) {
  const { enabled, exact } = readPanoramaLotChoices(
    options,
    (option) => option.text,
    lotValue,
    funding,
    isPanoramaNativeLotEnabled
  );
  const option = selected ?? enabled[0];
  if (!option || !enabled.includes(option)) return null;
  const sameValue = options.filter((item) => item.value === option.value);
  const count = Math.max(enabled.length, sameValue.length);
  // Full option text preserves the expiry and funding suffix. Different
  // labels or option groups can be distinct stock even under one Lot.
  if (
    count > 1 &&
    (!allowDuplicates ||
      !exact ||
      !readPanoramaLotLabel(option.text).expiryText ||
      !enabled.every((item) => samePanoramaNativeLotLabel(option, item)) ||
      !sameValue.every((item) => samePanoramaNativeLotLabel(option, item)))
  )
    return null;
  return { option, enabled, count };
}

function currentDuplicateLotSelection() {
  return panoramaWritingData?._vaxlinkOwner?.duplicateLotSelection;
}

function rememberPanoramaDuplicateLot(
  owner,
  widget,
  choice,
  funding,
  alreadySelected = false
) {
  const { option, count } = choice;
  owner.duplicateLotSelection = {
    widgetId: widget.id,
    option,
    value: option.value,
    lot: readPanoramaLotLabel(option.text).manufacturerLot,
    label: normalizePanoramaNativeLotLabel(option.label ?? option.text),
    text: normalizePanoramaNativeLotLabel(option.text),
    funding,
    count: owner.duplicateLotSelection?.count ?? count,
    alreadySelected
  };
}

function showConfirmedDuplicateLotWarning(data) {
  const owner = data._vaxlinkOwner;
  if (!owner.duplicateLotSelection) {
    const widget = getPanoramaLotWidget();
    const field = widget?.select;
    const selected = field?.options[field.selectedIndex];
    if (!selected?.value) return;
    const funding = getPanoramaLotFundingChoices(widget, data.lot);
    if (funding.length !== 1) return;
    // This runs only after the normal product readback has matched.
    const choice = readPanoramaNativeLotChoice(
      panoramaLotSelectOptions(field),
      data.lot,
      funding[0],
      { allowDuplicates: true, selected }
    );
    if (!choice || choice.count < 2) return;
    rememberPanoramaDuplicateLot(owner, widget, choice, funding[0], true);
  }
  showDuplicateLotSelectionWarning(data);
}

function matchesAttemptedDuplicateLot(choice, attempt) {
  const { option, enabled } = choice;
  return (
    option.value === attempt.value &&
    normalizePanoramaNativeLotLabel(option.text) === attempt.text &&
    normalizePanoramaNativeLotLabel(option.label ?? option.text) ===
      attempt.label &&
    (enabled.includes(attempt.option)
      ? option === attempt.option
      : option ===
        enabled.find((candidate) => candidate.value === attempt.value))
  );
}

function panoramaDuplicateLabelMatches(widget, option) {
  const displayed = widget.label ?? (!widget.root && widget.select);
  return (
    isVisible(displayed) &&
    getComputedStyle(displayed).visibility === 'visible' &&
    (!widget.label ||
      normalizePanoramaNativeLotLabel(widget.label.textContent) ===
        normalizePanoramaNativeLotLabel(option.label ?? option.text))
  );
}

function isConfirmedDuplicateLotSelection(owner) {
  const attempt = owner?.duplicateLotSelection;
  if (!attempt || attempt.conflict || owner.form !== getPanoramaAutofillForm())
    return false;
  const widget = getPanoramaLotWidget(owner.form);
  if (widget?.id !== attempt.widgetId) return false;
  const radio = getPanoramaFundedRadioValue();
  if (isExplicitPanoramaFundingValue(radio) && radio !== attempt.funding)
    return false;
  const field = widget.select;
  const selected = field?.options[field.selectedIndex];
  if (!selected?.value) return false;
  const choice = readPanoramaNativeLotChoice(
    panoramaLotSelectOptions(field),
    attempt.lot,
    attempt.funding,
    { allowDuplicates: true, selected }
  );
  return (
    !!choice &&
    matchesAttemptedDuplicateLot(choice, attempt) &&
    panoramaDuplicateLabelMatches(widget, selected)
  );
}

function duplicateLotValueChanged(widget) {
  const attempt = currentDuplicateLotSelection();
  return (
    !!attempt &&
    !!widget &&
    (widget.id !== attempt.widgetId ||
      (!!widget.select?.value && widget.select.value !== attempt.value))
  );
}

function confirmDuplicateLotConflict(data) {
  const attempt = data._vaxlinkOwner.duplicateLotSelection;
  if (!attempt) return false;
  if (attempt.conflict) return true;
  if (isPrimeFacesAjaxBusy() || isPanoramaLotListAwaitingRefresh(data))
    return false;
  if (!duplicateLotValueChanged(getPanoramaLotWidget())) return false;
  attempt.conflict = true;
  return true;
}

function panoramaLotPanelItemText(item) {
  return String(
    item.getAttribute('data-label') ||
      item.getAttribute('title') ||
      item.textContent ||
      ''
  ).trim();
}

function panoramaLotPanelItems(panel) {
  return [
    ...(panel?.querySelectorAll('li[id], .ui-selectonemenu-item') || [])
  ].filter(panoramaLotPanelItemText);
}

function readPanelLotChoice(widget, lotValue, funding) {
  const items = panoramaLotPanelItems(widget.panel);
  const attempt = currentDuplicateLotSelection();
  if (attempt) {
    const field = widget.select;
    const selected = field?.value
      ? field.options[field.selectedIndex]
      : undefined;
    if (
      !field ||
      widget.id !== attempt.widgetId ||
      attempt.conflict ||
      attempt.alreadySelected ||
      attempt.panelTried ||
      attempt.funding !== funding
    )
      return null;
    const choice = readPanoramaNativeLotChoice(
      panoramaLotSelectOptions(field),
      lotValue,
      funding,
      { allowDuplicates: true, selected }
    );
    // Walk the same complete menu in the visible panel. Panorama can still
    // submit another identically labelled row, so read the native value back.
    const options = [...field.options];
    if (
      !choice ||
      !matchesAttemptedDuplicateLot(choice, attempt) ||
      options.length !== items.length ||
      !options.every(
        (option, index) =>
          normalizePanoramaNativeLotLabel(option.label ?? option.text) ===
            normalizePanoramaNativeLotLabel(
              panoramaLotPanelItemText(items[index])
            ) &&
          isPanoramaNativeLotEnabled(option) ===
            isPanoramaPanelLotEnabled(items[index])
      )
    )
      return null;
    const item = items[options.indexOf(choice.option)];
    return isPanoramaPanelLotEnabled(item) ? item : null;
  }
  // A filtered-out exact option still matters when deciding whether a
  // similar-looking label is safe to use.
  const matched = findPanoramaLotChoice(
    items,
    panoramaLotPanelItemText,
    lotValue,
    funding,
    isPanoramaPanelLotEnabled
  );
  if (!matched) return null;
  const options = panoramaLotSelectOptions(widget.select);
  if (
    options.some((option) =>
      panoramaLotLabelMatches(option.text, lotValue, funding)
    )
  ) {
    const nativeChoice = readPanoramaNativeLotChoice(
      options,
      lotValue,
      funding
    );
    if (
      !nativeChoice ||
      getPanoramaLotText(nativeChoice.option.text) !==
        getPanoramaLotText(panoramaLotPanelItemText(matched))
    )
      return null;
  }
  return matched;
}

function getPanoramaLotFundingChoices(widget, lotValue) {
  const radio = getPanoramaFundedRadioValue();
  const choice = panoramaWritingData?._fundedRadioChoice;
  if (isExplicitPanoramaFundingValue(radio))
    return choice && choice !== radio ? [] : [radio];
  if (choice) return [choice];

  const labels = [
    ...panoramaLotSelectOptions(widget?.select).map((option) => option.text),
    ...panoramaLotPanelItems(widget?.panel).map(panoramaLotPanelItemText)
  ];
  return PANORAMA_FUNDING_CHOICES.filter((funding) =>
    labels.some((label) => panoramaLotLabelMatches(label, lotValue, funding))
  );
}

function hasOnlyPanoramaLotFunding(widget, lotValue, funding) {
  const choices = getPanoramaLotFundingChoices(widget, lotValue);
  return choices.length === 1 && choices[0] === funding;
}

function panoramaLotSelectionMatches(widget, lotValue) {
  if (!widget) return false;
  const fundingChoices = getPanoramaLotFundingChoices(widget, lotValue);
  if (fundingChoices.length !== 1) return false;
  const [funding] = fundingChoices;
  const options = panoramaLotSelectOptions(widget.select);
  const attempt = currentDuplicateLotSelection();
  if (attempt && (attempt.conflict || widget.id !== attempt.widgetId))
    return false;
  if (options.length) {
    const selected = widget.select.options[widget.select.selectedIndex];
    if (!selected?.value) return false;
    const choice = readPanoramaNativeLotChoice(options, lotValue, funding, {
      allowDuplicates: true,
      selected
    });
    if (!choice) return false;
    if (choice.count > 1 || attempt) {
      return (
        (!attempt ||
          (funding === attempt.funding &&
            matchesAttemptedDuplicateLot(choice, attempt))) &&
        panoramaDuplicateLabelMatches(widget, selected)
      );
    }
    const visible = getPanoramaNonemptyLotLabel(widget.label?.textContent);
    return !visible || visible === getPanoramaLotText(selected.text);
  }
  if (attempt) return false;
  const selected = getPanoramaManufacturerLotText(
    readPanoramaLotSelection(widget),
    funding
  );
  if (!selected) return false;
  const items = panoramaLotPanelItems(widget.panel);
  if (!items.length)
    return (
      selected ===
      String(lotValue || '')
        .trim()
        .toUpperCase()
    );
  const matched = findPanoramaLotChoice(
    items,
    panoramaLotPanelItemText,
    lotValue,
    funding,
    isPanoramaPanelLotEnabled
  );
  return (
    !!matched &&
    selected ===
      getPanoramaManufacturerLotText(panoramaLotPanelItemText(matched), funding)
  );
}

const PANORAMA_LOT_WIDGET_SUFFIX = 'LotInfo:lotNumberSelect:selectOneMenu';
const PANORAMA_LOT_CONTROLS = `[id$="${PANORAMA_LOT_WIDGET_SUFFIX}"], select[id$="${PANORAMA_LOT_WIDGET_SUFFIX}_input"]`;

function getPanoramaLotWidget(form = getPanoramaAutofillForm()) {
  if (!form?.isConnected) return null;
  const suffix = PANORAMA_LOT_WIDGET_SUFFIX;
  const controls = [...form.querySelectorAll(PANORAMA_LOT_CONTROLS)];
  const ids = new Set(controls.map((node) => node.id.replace(/_input$/, '')));
  if (ids.size !== 1) return null;
  const [id] = ids;
  const roots = controls.filter((node) => node.id === id);
  const selects = controls.filter((node) => node.id === `${id}_input`);
  if (roots.length > 1 || selects.length > 1) return null;
  const [root] = roots;
  const select = selects.find((node) => !root || root.contains(node));
  if (!root && !canFillPanoramaControl(select)) return null;
  const label = root && findPanoramaWidgetPart(root, suffix, id, 'label');
  const panel = findPanoramaWidgetPart(document, suffix, id, 'panel');
  return {
    id,
    root,
    select,
    label,
    panel: panel?.isConnected ? panel : null
  };
}

function findPanoramaWidgetPart(scope, suffix, id, part) {
  const exact = [...scope.querySelectorAll(`[id$="${suffix}_${part}"]`)].filter(
    (node) => node.id === `${id}_${part}`
  );
  return exact.length === 1 ? exact[0] : null;
}

function readPanoramaLotSelection(widget) {
  if (!widget) return '';
  if (widget.select && panoramaLotSelectOptions(widget.select).length) {
    return widget.select.value ? getFieldFilledText(widget.select) : '';
  }
  return widget.label?.textContent || '';
}

function getPanoramaDisplayedLot(widget) {
  return (
    getPanoramaNonemptyLotLabel(readPanoramaLotSelection(widget)) ||
    getPanoramaNonemptyLotLabel(widget?.label?.textContent)
  );
}

function readAgreedNativeLot(widget) {
  const field = widget?.select;
  const selected = field?.options[field.selectedIndex];
  const native =
    selected?.value && isPanoramaNativeLotEnabled(selected)
      ? getPanoramaNonemptyLotLabel(selected.text)
      : '';
  return native &&
    (!widget.label ||
      getPanoramaNonemptyLotLabel(widget.label.textContent) === native)
    ? native
    : '';
}

function lotMissLeftSelectionAlone(owner, cleanup, lot) {
  const widget = getPanoramaLotWidget();
  if (
    !widget?.select?.isConnected ||
    isPrimeFacesAjaxBusy() ||
    owner.lotSelectionWidgetId ||
    owner.sawMatchingLot
  )
    return false;
  const native =
    widget.select.value &&
    getPanoramaNonemptyLotLabel(readPanoramaLotSelection(widget));
  const visible = getPanoramaNonemptyLotLabel(widget.label?.textContent);
  if (cleanup === 'empty') return !owner.initialLot && !native && !visible;
  // A search can touch the form without selecting a product. Keep a dose
  // available only if the Lot readbacks and the original Agent agree.
  return (
    cleanup === 'review' &&
    !!owner.initialLot &&
    owner.initialAgreedLot === owner.initialLot &&
    readAgreedNativeLot(widget) === owner.initialLot &&
    !panoramaLotLabelMatches(owner.initialLot, lot) &&
    !owner.filledAgent &&
    owner.initialAgent === getPanoramaCurrentAgentSelectionText(owner.form)
  );
}

function getPanoramaCurrentLotSelectionText(scope) {
  const value = normalizeForMatch(
    readPanoramaLotSelection(getPanoramaLotWidget(scope))
  );
  return value === 'select' || value === 'select one' ? '' : value;
}
