function getHoldingPointSelect(form, control, overlay) {
  const field = [...form.querySelectorAll('select')].find((select) => {
    if (!select.id) return false;
    const id = select.id.replace(/_input$/, '');
    const widget = document.getElementById(id);
    if (
      select !== control &&
      !(form.contains(widget) && widget.contains(control)) &&
      overlay?.id !== id + '_panel'
    )
      return false;
    return (
      normalizeLabelText(select.getAttribute('aria-label')) ===
        'holding point' ||
      [...form.querySelectorAll('label[for]')].some(
        (label) =>
          [select.id, id, id + '_focus'].includes(label.htmlFor) &&
          normalizeLabelText(label.textContent) === 'holding point'
      )
    );
  });
  return field;
}

function preserveLotAfterHoldingPoint(owner, form, control, overlay, event) {
  if (
    !owner?.lotRecoveryData ||
    owner.form !== form ||
    owner.detailOutcome === 'failed'
  )
    return false;
  const select = getHoldingPointSelect(form, control, overlay);
  if (!select) return false;
  const data = { ...owner.lotRecoveryData };
  if (!isPanoramaAutofillCurrent(data)) return false;
  if (owner.holdingPointRefresh?.id === select.id) return true;
  if (!['pointerdown', 'keydown'].includes(event.type)) return false;

  const original = getPanoramaLotWidget(form);
  const label = readAgreedNativeLot(original);
  const originalList = readPanoramaLotList(original);
  const { funding } = readPanoramaLotLabel(label);
  const radio = getPanoramaFundedRadioValue();
  const agent = getPanoramaCurrentAgentSelectionText(form);
  if (
    !agent ||
    !originalList ||
    !funding ||
    !panoramaLotLabelMatches(label, data.lot, funding) ||
    (isExplicitPanoramaFundingValue(radio) && radio !== funding)
  )
    return false;

  const refresh = { id: select.id, until: performance.now() + 4500 };
  owner.holdingPointRefresh = refresh;
  if (owner.detailOutcome) owner.detailReadOnly = true;
  data._fundedRadioChoice = funding;
  const oldValue = select.value;
  let before;
  let attempted = false;

  function stillCurrent() {
    return (
      isPanoramaChartActive() &&
      isPanoramaAutofillCurrent(data) &&
      !globalThis.VaxLinkExpiryDate.blocksChartUse(data) &&
      getPanoramaCurrentAgentSelectionText(form) === agent &&
      getPanoramaFundedRadioValue() === radio
    );
  }

  function blankLot(widget) {
    return (
      widget?.id === original.id &&
      canFillPanoramaControl(widget.select) &&
      !widget.select.value &&
      !getPanoramaDisplayedLot(widget)
    );
  }

  function exactOption(widget) {
    const options = panoramaLotSelectOptions(widget?.select).filter(
      (option) => getPanoramaNonemptyLotLabel(option.text) === label
    );
    return options.length === 1 && !options[0].disabled ? options[0] : null;
  }

  function check() {
    if (owner.holdingPointRefresh !== refresh) return;
    if (!stillCurrent()) {
      if (owner === panoramaAutofillOwner) cancelPanoramaAutofill();
      return;
    }
    const widget = getPanoramaLotWidget(form);
    const point = document.getElementById(select.id);
    const changed =
      point?.tagName === 'SELECT' &&
      form.contains(point) &&
      point.value &&
      point.value !== oldValue;
    const now = performance.now();
    const agreed = readAgreedNativeLot(widget);
    if (attempted && agreed === label && !isPrimeFacesAjaxBusy()) {
      delete owner.holdingPointRefresh;
      return;
    }
    if (
      now < refresh.until &&
      !attempted &&
      changed &&
      !isPrimeFacesAjaxBusy() &&
      blankLot(widget)
    ) {
      const list = readPanoramaLotList(widget);
      // The old location's options can remain while Panorama clears Lot.
      const option =
        !samePanoramaLotList(originalList, list) && exactOption(widget);
      if (
        option &&
        before?.option === option &&
        before.value === point.value &&
        samePanoramaLotList(before.list, list)
      ) {
        if (now - before.since >= 300) {
          try {
            runPanoramaAutofill(data, () =>
              fillPanoramaLotFromSelect(
                widget,
                data.lot,
                (current, selected) => {
                  attempted =
                    stillCurrent() &&
                    !isPrimeFacesAjaxBusy() &&
                    document.getElementById(select.id) === point &&
                    point.value === before.value &&
                    blankLot(current) &&
                    selected === option &&
                    samePanoramaLotList(list, readPanoramaLotList(current)) &&
                    exactOption(current) === option;
                  return attempted;
                }
              )
            );
          } catch {
            // A chart event can replace the form during the Lot change.
          }
          before = undefined;
        }
      } else
        before = option && { option, list, value: point.value, since: now };
    } else before = undefined;

    const displayed = getPanoramaDisplayedLot(widget);
    if (now < refresh.until && (!displayed || displayed === label)) {
      setTimeout(check, 120);
      return;
    }
    delete owner.holdingPointRefresh;
    if (owner === panoramaAutofillOwner && agreed !== label)
      cancelPanoramaAutofill();
  }

  setTimeout(check, 120);
  return true;
}
