function readLotSearchOptions(lot, widget, currentFunding) {
  const list = readPanoramaLotList();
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
    result: unreadable
      ? 'unreadable'
      : target
        ? 'target_listed'
        : 'target_absent'
  });
}

function readUsableLotList() {
  const list = readPanoramaLotList();
  if (!list) return null;
  const labels = list.rows
    .filter(
      ({ disabled, text }) => !disabled && getPanoramaNonemptyLotLabel(text)
    )
    .map(({ text, value }) => [text, value]);
  const widget = getPanoramaLotWidget();
  return labels.length &&
    (list.control !== widget?.panel || isVisible(list.control))
    ? { control: list.control, signature: JSON.stringify(labels) }
    : null;
}

function finishLotMiss(data, stop, stopUnverified, unreadable = false) {
  const trace = data._vaxlinkOwner.activity;
  recordLotSearchEnd(data, unreadable);
  if (
    !unreadable &&
    !getPanoramaLotFundingChoices(getPanoramaLotWidget(), data.lot).length
  )
    recordFundingComparison(data, 'unmatched');
  const owner = data._vaxlinkOwner;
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
      owner.kind === 'multiple_detail' &&
      owner.trayDose?.reserved &&
      lotMissLeftSelectionAlone(owner, cleanup, data.lot)
    ) {
      owner.lotMissNotice = true;
      void releaseDetailDoseForDelete(owner, trace).then((released) => {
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
    owner.lotMissNotice = !!doseNeedsReview;
    showVaxlinkToast({
      ...feedback,
      _fillFeedback: reason,
      _doseNeedsReview: doseNeedsReview
    });
    stopUnverified();
  }
}
