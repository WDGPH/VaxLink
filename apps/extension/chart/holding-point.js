function getHoldingPointSelect(form, control, overlay) {
  // The closest overlay can be the listbox inside the detached panel.
  const panel = overlay?.closest('.ui-selectonemenu-panel') || overlay;
  return [...form.querySelectorAll('select')].find((select) => {
    if (!select.id) return false;
    const id = select.id.replace(/_input$/, '');
    const widget = document.getElementById(id);
    if (
      select !== control &&
      !(form.contains(widget) && widget.contains(control)) &&
      panel?.id !== id + '_panel'
    )
      return false;

    // The Multiple form labels Name and Location separately. Only the
    // Location control refreshes Lot; Single also has a labelled fallback.
    if (id.endsWith('_holdingPointLocation:selectOneMenu')) return true;
    if (id.endsWith('_holdingPointName:selectOneMenu')) return false;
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
}

function readHoldingPointLotList(widget, original) {
  const select = widget?.select;
  // Panorama replaces this select on Location change. Clearing the old
  // selection alone can leave the previous location's options in place.
  if (
    widget?.id !== original.id ||
    select === original.select ||
    !select?.options.length
  )
    return null;
  return {
    control: select,
    rows: [...select.options].map((node) => ({
      node,
      text: node.text,
      value: node.value,
      disabled: node.disabled
    }))
  };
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
  // Staff can edit other fields after the dose settles. The prior verified
  // Lot can still be checked on this same detail without writing to it.
  const readOnly =
    owner.cancelled &&
    owner.detailOutcome === 'verified' &&
    currentDoseRecoveryOwner() === owner;
  if (!readOnly && !isPanoramaAutofillCurrent(data)) return false;
  const startingInteraction = ['pointerdown', 'keydown'].includes(event.type);
  const pending = owner.holdingPointRefresh;
  if (pending?.id === select.id) {
    if (!startingInteraction || select.value === pending.oldValue) return true;
    // A second interaction before the first refresh settles can leave two
    // responses in flight. Start again only after the prior lot is verified.
    if (!pending.confirmSelection(select, readOnly)) return false;
  }
  if (!startingInteraction) return false;

  const original = getPanoramaLotWidget(form);
  const label = readAgreedNativeLot(original);
  const { funding } = readPanoramaLotLabel(
    original?.select?.options[original.select.selectedIndex]?.text
  );
  const radio = getPanoramaFundedRadioValue();
  const agent = getPanoramaCurrentAgentSelectionText(form);
  if (
    !agent ||
    !label ||
    !funding ||
    !panoramaLotLabelMatches(label, data.lot, funding) ||
    (isExplicitPanoramaFundingValue(radio) && radio !== funding)
  )
    return false;

  const refresh = {
    id: select.id,
    oldValue: select.value,
    until: performance.now() + 4500,
    confirmSelection(point, checkReadOnly) {
      if (
        !attempted ||
        point.value !== changedValue ||
        isPrimeFacesAjaxBusy() ||
        !stillCurrent(checkReadOnly) ||
        readAgreedNativeLot(getPanoramaLotWidget(form)) !== label
      )
        return false;
      finish('reselected');
      return true;
    }
  };
  owner.holdingPointRefresh = refresh;
  if (owner.detailOutcome) owner.detailReadOnly = true;
  data._fundedRadioChoice = funding;
  let before;
  let changedValue;
  let attempted = false;

  function stillCurrent(checkReadOnly = readOnly) {
    return (
      isPanoramaChartActive() &&
      (checkReadOnly
        ? currentDoseRecoveryOwner() === owner
        : isPanoramaAutofillCurrent(data)) &&
      !globalThis.VaxLinkExpiryDate.blocksChartUse(data) &&
      getPanoramaCurrentAgentSelectionText(form) === agent &&
      getPanoramaFundedRadioValue() === radio
    );
  }

  function finish(outcome, cancel = false, isNoticeCurrent) {
    delete owner.holdingPointRefresh;
    if (outcome) reportHoldingPointLotOutcome(owner, outcome, isNoticeCurrent);
    if (cancel && owner === panoramaAutofillOwner && !owner.cancelled)
      cancelPanoramaAutofill();
  }

  function blankLot(widget) {
    return (
      widget?.id === original.id &&
      canFillPanoramaControl(widget.select) &&
      !widget.select.value &&
      !getPanoramaDisplayedLot(widget)
    );
  }

  function isCurrentPoint(point) {
    return point?.tagName === 'SELECT' && form.contains(point);
  }

  function check() {
    if (owner.holdingPointRefresh !== refresh) return;
    if (!stillCurrent()) {
      finish(null, true);
      return;
    }
    const point = document.getElementById(refresh.id);
    if (isCurrentPoint(point)) {
      if (point.value !== refresh.oldValue && changedValue === undefined)
        changedValue = point.value;
      else if (changedValue !== undefined && point.value !== changedValue) {
        finish('uncertain', true);
        return;
      }
    }
    const widget = getPanoramaLotWidget(form);
    const now = performance.now();
    const agreed = readAgreedNativeLot(widget);
    const busy = isPrimeFacesAjaxBusy();
    if (
      changedValue !== undefined &&
      isCurrentPoint(point) &&
      point.value === changedValue &&
      !busy
    ) {
      if (refresh.confirmSelection(point)) return;
      const list = readHoldingPointLotList(widget, original);
      if (list && !attempted && now < refresh.until) {
        if (
          before?.value !== changedValue ||
          !samePanoramaLotList(before.list, list)
        )
          before = { value: changedValue, list, since: now };
        else if (now - before.since >= 300) {
          const exact = list.rows.filter(
            (row) =>
              row.value && getPanoramaNonemptyLotLabel(row.text) === label
          );
          const matchingLot = list.rows.some(
            (row) =>
              row.value && panoramaLotLabelMatches(row.text, data.lot, funding)
          );
          if (
            !matchingLot &&
            !exact.length &&
            changedValue &&
            (blankLot(widget) || agreed)
          ) {
            finish('missing', true, () => {
              const current = document.getElementById(refresh.id);
              return (
                current === point &&
                current.value === changedValue &&
                getPanoramaAutofillForm() === form &&
                owner.url === location.href &&
                owner.step ===
                  getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) &&
                getPanoramaCurrentAgentSelectionText(form) === agent &&
                getPanoramaFundedRadioValue() === radio &&
                samePanoramaLotList(
                  list,
                  readHoldingPointLotList(getPanoramaLotWidget(form), original)
                )
              );
            });
            return;
          }
          if (agreed === label) {
            finish();
            return;
          }
          const [choice] = exact;
          if (
            !readOnly &&
            exact.length === 1 &&
            !choice.disabled &&
            readPanoramaLotLabel(choice.text).funding === funding &&
            blankLot(widget)
          ) {
            try {
              runPanoramaAutofill(data, () =>
                fillPanoramaLotFromSelect(
                  widget,
                  data.lot,
                  (current, selected) => {
                    attempted =
                      stillCurrent() &&
                      !isPrimeFacesAjaxBusy() &&
                      document.getElementById(refresh.id) === point &&
                      point.value === changedValue &&
                      blankLot(current) &&
                      selected === choice.node &&
                      samePanoramaLotList(
                        list,
                        readHoldingPointLotList(current, original)
                      );
                    return attempted;
                  }
                )
              );
            } catch {
              // A chart event can replace the form during the Lot change.
            }
          }
        }
      } else before = undefined;
    } else before = undefined;

    if (now < refresh.until) {
      setTimeout(check, 120);
      return;
    }
    const didChange = changedValue !== undefined;
    finish(didChange ? 'uncertain' : null, didChange && agreed !== label);
  }

  setTimeout(check, 120);
  return true;
}
