const PANORAMA_LISTED_LOT_INSTRUCTION =
  'Lot is listed. Select it in Panorama and check the selection.';
const panoramaLotReviewInstructions = {
  lot_listed: PANORAMA_LISTED_LOT_INSTRUCTION,
  different_lot_selected:
    'Panorama changed the lot entry. Check the selected lot, expiry and funding before saving.'
};

function readLotSearchOptions(lot, widget, currentFunding) {
  const list = readPanoramaLotList(widget);
  const selectedFunding = isExplicitPanoramaFundingValue(currentFunding)
    ? currentFunding
    : undefined;
  return {
    count: list?.rows.length ?? 0,
    target:
      list?.rows.some(({ text }) =>
        panoramaLotLabelMatches(text, lot, selectedFunding)
      ) === true,
    funding:
      selectedFunding || (currentFunding === 'SHOW_ALL' ? 'SHOW_ALL' : ''),
    control: !list
      ? 'missing'
      : list.control === widget?.select
        ? 'select'
        : 'panel',
    site:
      location.hostname === PANORAMA_TRAINING_HOST ? 'training' : 'production'
  };
}

function isMatchingPanoramaLotListed(data) {
  if (isPrimeFacesAjaxBusy() || isPanoramaLotListAwaitingRefresh(data))
    return false;
  const widget = getPanoramaLotWidget();
  const radio = getPanoramaFundedRadioValue();
  const funding = isExplicitPanoramaFundingValue(radio) ? radio : undefined;
  const choice = data._fundedRadioChoice;
  if (funding && choice && funding !== choice) return false;
  return [
    ...panoramaLotSelectOptions(widget?.select).map((option) => option.text),
    ...panoramaLotPanelItems(widget?.panel).map(panoramaLotPanelItemText)
  ].some((text) => panoramaLotLabelMatches(text, data.lot, funding || choice));
}

function recordLotSearchEnd(data, unreadable) {
  const trace = data._vaxlinkOwner.activity;
  if (!chartActivity?.isCurrent(trace)) return;
  const { target, ...list } = readLotSearchOptions(
    data.lot,
    getPanoramaLotWidget(),
    getPanoramaFundedRadioValue()
  );
  chartActivity.record(trace, 'lot_search_end', {
    ...list,
    result: isMatchingPanoramaLotListed(data)
      ? 'target_listed'
      : unreadable
        ? 'unreadable'
        : 'target_absent'
  });
}

function canRescueMirroredLotMenu(widget, lot) {
  const { root, select, panel } = widget || {};
  if (
    !root?.isConnected ||
    !select?.isConnected ||
    !panel?.isConnected ||
    select.disabled ||
    select.value ||
    getPanoramaNonemptyLotLabel(widget.label?.textContent)
  )
    return false;
  const filter = document.getElementById(`${widget.id}_filter`);
  if (!panel.contains(filter) || filter.disabled || filter.value) return false;

  const options = Array.from(select.options);
  const items = panoramaLotPanelItems(panel);
  return (
    options.length > 1 &&
    options[0].value === '' &&
    options.length === items.length &&
    options.every((option, index) => {
      const item = items[index];
      const text = option.text.trim();
      return (
        text === item.textContent.trim() &&
        !option.disabled &&
        !item.classList.contains('ui-state-disabled') &&
        !item.classList.contains('ui-helper-hidden') &&
        item.getAttribute('aria-disabled') !== 'true' &&
        (index === 0 ||
          (text === panoramaLotPanelItemText(item) &&
            !panoramaLotLabelMatches(text, lot)))
      );
    })
  );
}

function ownedPanoramaLotFilter(widget, owner) {
  const search = owner.lotSearchFilter;
  return search &&
    widget?.panel?.contains(search.field) &&
    search.field.value === search.value
    ? search.field
    : null;
}

function hasPreparedLotSearch(widget, data) {
  return (
    ownedPanoramaLotFilter(widget, data._vaxlinkOwner)?.isConnected &&
    isVisible(widget.panel)
  );
}

function readUsableLotList(data) {
  const widget = getPanoramaLotWidget();
  const list = readPanoramaLotList(widget);
  if (
    !list?.rows.some(
      ({ disabled, text }) => !disabled && getPanoramaNonemptyLotLabel(text)
    ) ||
    (list.control === widget?.panel && !isVisible(list.control))
  )
    return null;
  return {
    ...list,
    funding: getPanoramaFundedRadioValue(),
    selection: getPanoramaDisplayedLot(widget),
    panel: hasPreparedLotSearch(widget, data)
      ? readPanoramaLotList(widget, true)
      : null
  };
}

function sameUsableLotList(before, after) {
  return (
    !!before &&
    !!after &&
    before.funding === after.funding &&
    before.selection === after.selection &&
    samePanoramaLotList(before, after) &&
    samePanoramaLotList(before.panel, after.panel)
  );
}

function warnAboutInterruptedLotSearch(data) {
  const owner = data._vaxlinkOwner;
  if (
    !String(data.lot || '').trim() ||
    !owner.filledAgent ||
    owner.initialAgent ||
    !isPanoramaAutofillCurrent(data)
  )
    return;

  const widget = getPanoramaLotWidget();
  const differentLot = [
    getPanoramaNonemptyLotLabel(widget?.label?.textContent),
    getPanoramaDisplayedLot(widget)
  ].find((lot) => lot && !panoramaLotLabelMatches(lot, data.lot));
  if (
    !differentLot &&
    panoramaLotLabelMatches(readAgreedNativeLot(widget), data.lot)
  )
    return;

  showVaxlinkToast({
    _entryWarning: differentLot
      ? `Vaccine Details showed ${differentLot}, but you scanned ${data.lot}. Clear the wrong lot before saving.`
      : `Could not verify lot ${data.lot} in Vaccine Details. Clear any different lot before saving.`
  });
}

function finishLotMiss(data, stop, stopUnverified, unreadable = false) {
  const trace = data._vaxlinkOwner.activity;
  recordLotSearchEnd(data, unreadable);
  const owner = data._vaxlinkOwner;
  const changed = owner.duplicateLotSelection?.conflict;
  if (changed || isMatchingPanoramaLotListed(data)) {
    // A changed stock selection still needs review if the refresh also removed
    // the requested lot. Leave the form and dose for staff to reconcile.
    const reason = changed ? 'different_lot_selected' : 'lot_listed';
    closePanoramaLotSearch(data);
    if (isPanoramaAutofillCurrent(data)) {
      recordDeferredAutofillResult(data, false);
      const doseNeedsReview =
        owner.trayDose?.reserved && owner.writeAttempted === true;
      showVaxlinkToast({
        ...data,
        _fillFeedback: reason,
        _doseNeedsReview: doseNeedsReview
      });
    }
    stopUnverified(reason);
    return;
  }
  if (
    !unreadable &&
    !getPanoramaLotFundingChoices(getPanoramaLotWidget(), data.lot).length
  )
    recordFundingComparison(data, 'unmatched');
  const choice = data._fundedRadioChoice;
  if (choice && !unreadable) {
    owner.fundingBucketsChecked.add(choice);
    chartActivity?.record(trace, 'lot_miss', { funding: choice });
  }
  const tryOther =
    !unreadable &&
    choice &&
    owner.fundingBucketsChecked.size < PANORAMA_FUNDING_CHOICES.length;
  closePanoramaLotSearch(data);
  if (!isPanoramaAutofillCurrent(data)) {
    stopUnverified();
    return;
  }
  // Clearing the Agent also records the widget ID. Check for an earlier
  // selection attempt before cleanup changes that evidence.
  const untouchedLot = !owner.lotSelectionWidgetId && !owner.sawMatchingLot;
  const cleanup = cleanUpPanoramaLotMiss(data, !tryOther);
  const reason = unreadable
    ? 'deadline'
    : tryOther
      ? 'funding'
      : choice
        ? 'funding_exhausted'
        : 'lot_not_matched';
  stop(null);
  if (typeof cleanup === 'string') report(cleanup);
  else void cleanup.then(report, () => report('review'));

  function report(cleanup) {
    chartActivity?.record(trace, 'lot_cleanup', { result: cleanup });
    if (!isPanoramaAutofillCurrent(data)) {
      stopUnverified();
      return;
    }
    chartActivity?.record(trace, 'stop', { reason });
    const feedback = {
      ...data,
      _lotNeedsReview: cleanup === 'review',
      _lotCleanup: cleanup
    };
    if (tryOther) {
      showVaxlinkToast({ ...feedback, _fundingChoiceRequired: 'other' });
      return;
    }
    recordDeferredAutofillResult(data, false);
    if (
      !unreadable &&
      owner.trayDose?.reserved &&
      ((owner.kind === 'multiple_detail' &&
        lotMissLeftSelectionAlone(owner, cleanup, data.lot)) ||
        (isPanoramaSingleFill(data) &&
          untouchedLot &&
          !owner.initialLot &&
          cleanup === 'cleared'))
    ) {
      const release =
        owner.kind === 'multiple_detail'
          ? releaseDetailDoseForDelete(owner, trace)
          : stopTrayDose(owner, true);
      void release.then((released) => {
        if (
          panoramaAutofillOwner === owner &&
          owner.form === getPanoramaAutofillForm() &&
          owner.step === getPanoramaMultiStepIndicatorKey({ visibleOnly: true })
        )
          showVaxlinkToast({
            ...feedback,
            _fillFeedback: reason,
            _doseKept: released === true,
            _doseNeedsReview: released !== true
          });
      });
      return;
    }
    const doseNeedsReview =
      !unreadable &&
      owner.kind === 'multiple_detail' &&
      owner.trayDose?.reserved &&
      owner.writeAttempted === true;
    showVaxlinkToast({
      ...feedback,
      _fillFeedback: reason,
      _doseNeedsReview: doseNeedsReview
    });
    stopUnverified();
  }
}
