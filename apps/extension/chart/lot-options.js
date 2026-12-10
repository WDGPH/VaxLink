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
  const [lotAndFunding] = String(optionText || '')
    .trim()
    .split(expiry, 1);
  const label = lotAndFunding.trim();
  const fundingNote = label.match(funding)?.[0] || '';
  const lot = label.replace(funding, '').trim().toUpperCase();
  const prefixed = lot.startsWith('N-');
  const markedNonPublic = /npf|non[-_ ]?publicly/i.test(fundingNote);
  return {
    lot,
    manufacturerLot: prefixed ? lot.slice(2) : lot,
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

function findPanoramaLotChoice(items, textOf, lotValue, funding, isEnabled) {
  const exact = String(lotValue || '')
    .trim()
    .toUpperCase();
  if (!exact) return null;
  const exactMatches = items.filter(
    (item) => getPanoramaManufacturerLotText(textOf(item), funding) === exact
  );
  // A disabled exact match cannot authorize choosing a similar spelling.
  const eligible = (
    exactMatches.length
      ? exactMatches
      : items.filter((item) =>
          panoramaLotLabelMatches(textOf(item), lotValue, funding)
        )
  ).filter(isEnabled);
  return eligible.length === 1 ? eligible[0] : null;
}

function panoramaLotSelectOptions(field) {
  return Array.from(field?.options || []).filter((option) => option.value);
}

function findPanoramaNativeLotChoice(options, lotValue, funding) {
  const match = findPanoramaLotChoice(
    options,
    (option) => option.text,
    lotValue,
    funding,
    isPanoramaNativeLotEnabled
  );
  return match &&
    options.every((option) => option === match || option.value !== match.value)
    ? match
    : null;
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
  if (options.length) {
    const matched = findPanoramaNativeLotChoice(options, lotValue, funding);
    const visible = getPanoramaNonemptyLotLabel(widget.label?.textContent);
    return (
      !!matched &&
      widget.select.options[widget.select.selectedIndex] === matched &&
      (!visible || visible === getPanoramaLotText(matched.text))
    );
  }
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
  const selected = panoramaLotSelectOptions(field).find(
    (option) => field?.value && option.value === field.value
  );
  const native = getPanoramaNonemptyLotLabel(selected?.text);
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
