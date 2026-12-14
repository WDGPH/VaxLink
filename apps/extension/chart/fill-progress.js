function isPanoramaSingleFill(data) {
  return ['provider_single', 'non_provider_single'].includes(
    data._vaxlinkOwner?.kind
  );
}

function schedulePanoramaLotOrTradeSelection(
  data,
  initialDelayMs = 0,
  options = {}
) {
  if (!isPanoramaAutofillCurrent(data)) return;
  if (typeof stopPanoramaLotTradeWatcher === 'function') {
    stopPanoramaLotTradeWatcher();
    stopPanoramaLotTradeWatcher = null;
  }

  const hasLot = !!String(data?.lot || '').trim();
  const hasTrade = getPanoramaTradeCandidates(data).length > 0;
  const hasAgent = getPanoramaAgentCandidates(data).length > 0;
  const shouldTryLotOrTrade = hasLot || hasTrade;
  const shouldFillDeferredFields = hasPanoramaDeferredDetailData(data);
  const trace = data._vaxlinkOwner.activity;
  if (!shouldTryLotOrTrade && !shouldFillDeferredFields && !hasAgent) {
    return;
  }

  const scheduleStartedAt = performance.now();
  const firstCheckAt =
    scheduleStartedAt + Math.max(0, Number(initialDelayMs) || 0);
  let deadline = firstCheckAt + 10000;
  const minCheckGapMs = 110;
  const fallbackGapMs = 500;
  const stableGapMs = 700;
  const progressDelayMs = 2000;
  let lastCheckAt = -Infinity;
  let nextFallbackAt = firstCheckAt;
  let stableSince = null;
  let domHint = false;
  let timer;
  let timerAt = Infinity;
  let observer;
  let stopped = false;
  let checkingRoute = false;
  let triedManualFilter = false;
  let lastFundingChangeAt = -Infinity;
  let usableMiss;
  let lastProgress;

  const finalizeOnResolved = options.finalizeOnResolved === true;

  const stop = (reason = 'context', fields = {}) => {
    if (stopped) return;
    stopped = true;
    if (reason) chartActivity?.record(trace, 'stop', { reason, ...fields });
    observer?.disconnect();
    clearTimeout(timer);
    if (
      lastProgress &&
      toastRoutineSlot?.querySelector('[data-vl-fill-progress]')
    )
      toastRoutineSlot.innerHTML = '';
    if (stopPanoramaLotTradeWatcher === stop) {
      stopPanoramaLotTradeWatcher = null;
    }
  };
  stopPanoramaLotTradeWatcher = stop;

  const stopUnverified = (reason, fields) => {
    stop(reason, fields);
    const owner = data._vaxlinkOwner;
    if (owner?.trayDose || owner?.scannerDelivery) stopPanoramaFillOwner(owner);
  };

  const stopDuplicateConflict = () => {
    if (!confirmDuplicateLotConflict(data)) return false;
    finishLotMiss(data, stop, stopUnverified);
    return true;
  };

  const status = (requested, checked, matched) =>
    !requested
      ? 'not_requested'
      : !checked
        ? 'not_checked'
        : matched
          ? 'match'
          : 'mismatch';

  const settle = (now) => {
    stableSince ??= now;
    if (now - stableSince < stableGapMs) return;
    if (finalizeOnResolved) void finalizeDeferredPanoramaAutofill(data);
    // Panorama's dependent refreshes can still clear a value we set. These
    // late passes repair eligible values while the fill still owns them.
    // A confirmed locked Single stops writing when its review settles.
    if (
      !data._vaxlinkOwner.detailReadOnly &&
      !data._vaxlinkOwner.lockedResumeSingleChart
    ) {
      for (const delay of [1500, 3500])
        setTimeout(() => runDeferredPass(delay), delay);
    }
    // The finalizer records its verified outcome after any queue write.
    stop(finalizeOnResolved ? null : 'settled');
  };

  const attempt = (now, wake) => {
    if (blockIneligibleChartUse(data)) {
      if (finalizeOnResolved) recordDeferredAutofillResult(data, false);
      stopUnverified(null);
      return;
    }
    const owner = data._vaxlinkOwner;
    if (owner.holdingPointRefresh) {
      stableSince = null;
      return;
    }
    observePanoramaDetail(data);
    if (isPrimeFacesAjaxBusy() || isPanoramaLotListAwaitingRefresh(data)) {
      usableMiss = undefined;
      stableSince = null;
      return;
    }
    owner.detailFieldsObserved = false;
    if (owner.detailReadOnly) {
      const funding = getPanoramaFundedRadioValue();
      if (
        !readPanoramaVaccineMatch(data).product ||
        (data._fundedRadioChoice &&
          isExplicitPanoramaFundingValue(funding) &&
          funding !== data._fundedRadioChoice) ||
        (shouldFillDeferredFields &&
          !hasPanoramaDeferredDetailFieldsFilled(data))
      ) {
        stopUnverified('context');
        return;
      }
      owner.detailFieldsObserved = true;
      if (hasLot) showConfirmedDuplicateLotWarning(data);
      settle(now);
      return true;
    }
    preserveExistingPanoramaNotes(owner);
    let hasResolvedAgent = panoramaDetailAgentMatches(data);
    if (!hasResolvedAgent) {
      if (hasLot) owner.consentReadyAt = undefined;
      stableSince = null;
      usableMiss = undefined;
      const previousList = hasLot ? readPanoramaLotList() : null;
      const priorAgent = getPanoramaCurrentAgentSelectionText(owner.form);
      const started = tryFillPanoramaAgent(data);
      hasResolvedAgent = panoramaDetailAgentMatches(data);
      if (hasLot && started && hasResolvedAgent) {
        const currentAgent = getPanoramaCurrentAgentSelectionText(owner.form);
        if (currentAgent && currentAgent !== priorAgent)
          owner.filledAgent = currentAgent;
      }
      if (previousList && (started || hasResolvedAgent)) {
        owner.lotListBeforeRefresh = previousList;
        return;
      }
    }

    const choice = data._fundedRadioChoice;
    const currentFunding = hasLot ? getPanoramaFundedRadioValue() : '';
    if (hasLot && hasResolvedAgent && choice && !isPrimeFacesAjaxBusy()) {
      const conflicting =
        isExplicitPanoramaFundingValue(currentFunding) &&
        currentFunding !== choice;
      const chooseFromShowAll =
        !owner.autoResolveFunding &&
        currentFunding === 'SHOW_ALL' &&
        !triedManualFilter;
      if (conflicting || chooseFromShowAll) {
        owner.consentReadyAt = undefined;
        usableMiss = undefined;
        stableSince = null;
        if (now - lastFundingChangeAt < 2500) return;
        triedManualFilter = true;
        const previousList = readPanoramaLotList();
        if (setPanoramaFundedRadioValue(choice) === 'clicked') {
          owner.lotListBeforeRefresh = previousList;
          lastFundingChangeAt = now;
          return;
        }
        if (conflicting) return;
      }
    }

    let resolved = !shouldTryLotOrTrade;
    if (!resolved && hasResolvedAgent) {
      const widget = hasLot ? getPanoramaLotWidget() : null;
      const funding = hasLot
        ? getPanoramaLotFundingChoices(widget, data.lot)
        : [];
      if (hasLot && chartActivity?.isCurrent(trace))
        chartActivity.record(
          trace,
          'options',
          readLotSearchOptions(data.lot, widget, currentFunding)
        );
      if (funding.length === 2 && !isPrimeFacesAjaxBusy()) {
        recordFundingComparison(data, 'both');
        showVaxlinkToast({ ...data, _fundingChoiceRequired: 'both' });
        stop('funding');
        return;
      }

      resolved = hasPanoramaLotOrTradeSelection(data);
      const normalRescue = now - scheduleStartedAt >= 2000;
      let earlyRescue = false;
      if (!resolved && !isPrimeFacesAjaxBusy()) {
        if (hasLot) owner.consentReadyAt = undefined;
        stableSince = null;
        // A complete native list mirrored in the linked panel lets us start
        // the rescue sooner. We still wait for the resulting search to settle.
        const prepared = hasPreparedLotSearch(widget, data);
        earlyRescue =
          !normalRescue &&
          owner.kind === 'multiple_detail' &&
          owner.detailAgent &&
          !owner.filledAgent &&
          !owner.initialLot &&
          !choice &&
          !currentFunding &&
          ((prepared && usableMiss?.panel?.control === widget.panel) ||
            canRescueMirroredLotMenu(widget, data.lot));
        if (usableMiss?.panel && !prepared) usableMiss = undefined;
        tryFillPanoramaLotOrTrade(data, {
          panelRescue: normalRescue || earlyRescue
        });
        if (stopDuplicateConflict()) return;
        resolved = hasPanoramaLotOrTradeSelection(data);
      }
      if (resolved && hasLot && owner.trayDose) owner.sawMatchingLot = true;
      if (resolved && hasLot && closeSelectedLotSearch(data)) {
        // Clearing the filter can refresh the form or change the selection.
        assertPanoramaAutofillWrite();
        if (isPrimeFacesAjaxBusy() || !hasPanoramaLotSelection(data.lot)) {
          stableSince = null;
          return;
        }
      }
      if (resolved) {
        if (hasLot) showConfirmedDuplicateLotWarning(data);
        // A prefilled Lot can be verified before its dependent menu settles.
        if (hasLot) owner.consentReadyAt ??= performance.now() + 700;
        usableMiss = undefined;
        if (funding.length === 1) recordFundingComparison(data, 'single');
      } else if (hasLot && !isPrimeFacesAjaxBusy()) {
        const list = readUsableLotList(data);
        const observedEarlyRescue =
          earlyRescue &&
          list?.panel?.control === widget.panel &&
          list.control.isConnected &&
          !list.control.disabled &&
          list.control !== list.panel.control &&
          !list.funding &&
          !list.selection;
        if (!list || (!normalRescue && !observedEarlyRescue)) {
          usableMiss = undefined;
        } else if (!sameUsableLotList(usableMiss, list)) {
          usableMiss = { ...list, since: performance.now() };
        } else if (now - usableMiss.since >= 3000) {
          finishLotMiss(data, stop, stopUnverified);
          return;
        }
      }
    }

    const before =
      shouldFillDeferredFields &&
      resolved &&
      hasResolvedAgent &&
      chartActivity?.isCurrent(trace)
        ? {}
        : null;
    let after = before;
    let deferredResolved =
      !shouldFillDeferredFields ||
      hasPanoramaDeferredDetailFieldsFilled(data, before);
    if (!deferredResolved) {
      stableSince = null;
      fillPanoramaDeferredDetailFields(data);
      observePanoramaDetail(data);
      if (before) after = {};
      deferredResolved = hasPanoramaDeferredDetailFieldsFilled(data, after);
    }

    if (chartActivity?.isCurrent(trace)) {
      chartActivity.record(trace, 'check', {
        wake,
        agent: status(hasAgent, true, hasResolvedAgent),
        lot: status(hasLot, hasResolvedAgent, resolved),
        trade: status(!hasLot && hasTrade, hasResolvedAgent, resolved),
        deferred: status(
          shouldFillDeferredFields,
          hasResolvedAgent && resolved,
          deferredResolved
        ),
        ...(before ? { deferredCheck: { before, after } } : {})
      });
    }

    const productVerified = resolved && readPanoramaVaccineMatch(data).product;
    if (shouldTryLotOrTrade && productVerified && fillPanoramaNotes(data)) {
      stableSince = null;
      return false;
    }
    if (!productVerified || !deferredResolved || isPrimeFacesAjaxBusy()) {
      stableSince = null;
      return productVerified;
    }
    owner.detailFieldsObserved = true;
    settle(now);
    return productVerified;
  };

  const runDeferredPass = async (delay) => {
    const report = (result) =>
      chartActivity?.record(trace, 'late_readback', { delay, result });
    const owner = data._vaxlinkOwner;
    if (owner.detailReadOnly || !isPanoramaAutofillCurrent(data))
      return report('detail_changed');
    if (
      owner.scannerDelivery &&
      (owner.detailOutcome !== 'verified' ||
        !(await checkPanoramaScannerRoute(owner.scannerDelivery, true)))
    )
      return report('route_unavailable');
    if (
      owner.scannerRoute &&
      !(await checkPanoramaScannerRoute({ scannerRoute: owner.scannerRoute }))
    )
      return report('route_unavailable');
    if (owner.detailReadOnly || !isPanoramaAutofillCurrent(data))
      return report('detail_changed');
    if (globalThis.VaxLinkExpiryDate.blocksChartUse(data))
      return report('expired');
    try {
      runPanoramaAutofill(data, () => {
        const before = chartActivity?.isCurrent(trace) ? {} : null;
        const visibleBefore = observePanoramaDetail(data);
        if (before) hasPanoramaDeferredDetailFieldsFilled(data, before);
        preserveExistingPanoramaNotes(owner);
        const repaired = fillPanoramaDeferredDetailFields(data);
        if (
          immunizationNotes &&
          shouldTryLotOrTrade &&
          readPanoramaVaccineMatch(data).product
        )
          fillPanoramaNotes(data);
        if (!before) return;
        if (!isPanoramaAutofillCurrent(data)) return report('detail_changed');
        const visibleAfter = observePanoramaDetail(data);

        const after = {};
        const deferred = hasPanoramaDeferredDetailFieldsFilled(data, after);
        const { agent, product } = readPanoramaVaccineMatch(data);
        const visiblyIncomplete = (sample) =>
          (before.time !== 'not_requested' && sample?.time !== 'complete') ||
          (reasonAutofillEnabled &&
            !['disabled', 'not_requested'].includes(before.reason) &&
            (!sample ||
              !['requested', 'other'].includes(sample.visible) ||
              sample.native !== sample.visible));
        report(
          !product
            ? 'product_changed'
            : isPrimeFacesAjaxBusy()
              ? 'busy'
              : !deferred || visiblyIncomplete(visibleAfter)
                ? 'needs_review'
                : repaired || visiblyIncomplete(visibleBefore)
                  ? 'restored'
                  : 'still_populated'
        );
        chartActivity.record(trace, 'check', {
          wake: 'late',
          agent: status(hasAgent, true, agent),
          lot: status(hasLot, agent, product),
          trade: status(!hasLot && hasTrade, agent, product),
          deferred: status(shouldFillDeferredFields, true, deferred),
          deferredCheck: { before, after }
        });
      });
    } catch (error) {
      report('error');
    }
  };
  function armNextCheck() {
    if (stopped || checkingRoute) return;
    const earliest = Math.max(firstCheckAt, lastCheckAt + minCheckGapMs);
    const requested = domHint
      ? earliest
      : Math.min(
          nextFallbackAt,
          stableSince === null ? Infinity : stableSince + stableGapMs
        );
    const desiredAt = Math.min(deadline, Math.max(earliest, requested));
    if (desiredAt >= timerAt) return;
    clearTimeout(timer);
    timerAt = desiredAt;
    timer = setTimeout(check, Math.max(0, desiredAt - performance.now()));
  }

  async function check() {
    const scheduledAt = timerAt;
    timerAt = Infinity;
    if (stopped || !isPanoramaAutofillCurrent(data)) {
      stop();
      return;
    }
    const owner = data._vaxlinkOwner;
    const delivery =
      owner.scannerDelivery ||
      (owner.scannerRoute && { scannerRoute: owner.scannerRoute });
    if (delivery) {
      checkingRoute = true;
      const route = await readPanoramaScannerRoute(delivery);
      checkingRoute = false;
      if (stopped) return;
      if (route?.success !== true) {
        stop('route_unavailable', {
          routeFailure: route ? route.reason || 'rejected' : 'no_response'
        });
        warnAboutInterruptedLotSearch(data);
        stopUnverified(null);
        return;
      }
      if (!isPanoramaAutofillCurrent(data)) {
        stopUnverified('context');
        return;
      }
    }
    const now = performance.now();
    if (owner.holdingPointRefresh) {
      deadline = Math.max(
        deadline,
        owner.holdingPointRefresh.until + stableGapMs
      );
    }
    if (now < scheduledAt) {
      armNextCheck();
      return;
    }
    const wake =
      lastCheckAt === -Infinity
        ? 'initial'
        : domHint
          ? 'dom'
          : now >= nextFallbackAt
            ? 'fallback'
            : 'stability';
    domHint = false;
    lastCheckAt = now;
    if (now >= nextFallbackAt) {
      // Keep checking on quiet pages even when DOM hints are frequent.
      nextFallbackAt =
        firstCheckAt +
        (Math.floor((now - firstCheckAt) / fallbackGapMs) + 1) * fallbackGapMs;
    }
    try {
      if (
        owner.duplicateLotSelection &&
        runPanoramaAutofill(data, stopDuplicateConflict)
      )
        return;
      // Panorama can select a different Lot while a scan-order fill waits
      // for its options. Leave that selection for staff to review.
      if (
        owner.gridDetail?.scanOrder &&
        !isPrimeFacesAjaxBusy() &&
        classifyMultipleLot(readMultipleLot(owner.form), data.lot) ===
          'conflicting_selection'
      ) {
        showCarryProblem(DIFFERENT_GRID_DETAIL_LOT, null, { lotProblem: true });
        stopUnverified('different_lot_selected');
        return;
      }
      if (now >= deadline) {
        let lastDeferredFields;
        if (finalizeOnResolved && !owner.detailReadOnly) {
          const feedback = runPanoramaAutofill(data, () => {
            const { agent: ready, product: productVerified } =
              readPanoramaVaccineMatch(data, !isPrimeFacesAjaxBusy());
            if (
              ready &&
              hasLot &&
              !productVerified &&
              isMatchingPanoramaLotListed(data)
            ) {
              finishLotMiss(data, stop, stopUnverified);
              return null;
            }
            // A list read late can support Lot feedback even without a full
            // three-second miss interval. Confirm it is still the same list.
            if (
              ready &&
              !productVerified &&
              usableMiss &&
              !isPanoramaLotListAwaitingRefresh(data)
            ) {
              const list = readUsableLotList(data);
              if (sameUsableLotList(usableMiss, list)) {
                finishLotMiss(data, stop, stopUnverified);
                return null;
              }
            }
            // An unreadable list cannot establish a funding miss. At timeout
            // still undo the Agent this fill selected on an empty Single form.
            if (
              ready &&
              hasLot &&
              !productVerified &&
              !owner.initialAgent &&
              owner.filledAgent &&
              !owner.detailAgent
            ) {
              finishLotMiss(data, stop, stopUnverified, true);
              return null;
            }
            if (hasLot && !productVerified) recordLotSearchEnd(data, true);
            return productVerified
              ? {
                  _fillFeedback: 'deadline_details',
                  _reviewFields:
                    getPanoramaDeferredDetailFieldsNeedingReview(data)
                }
              : { _fillFeedback: 'deadline', _productFieldMissing: ready };
          });
          if (stopped) return;
          if (feedback && isPanoramaAutofillCurrent(data)) {
            lastDeferredFields = feedback._reviewFields;
            recordDeferredAutofillResult(data, false);
            showVaxlinkToast({ ...data, ...feedback });
          }
        }
        stopUnverified(
          'deadline',
          lastDeferredFields?.length ? { lastDeferredFields } : {}
        );
        return;
      }
      const productVerified = runPanoramaAutofill(data, () =>
        attempt(now, wake)
      );
      if (
        !stopped &&
        hasLot &&
        (!productVerified || shouldFillDeferredFields) &&
        now - scheduleStartedAt >= progressDelayMs &&
        isPanoramaAutofillCurrent(data)
      ) {
        const progress = productVerified ? 'checking_details' : 'retrying';
        if (progress !== lastProgress) {
          lastProgress = progress;
          showVaxlinkToast({ _fillProgress: progress });
        }
      }
    } catch (error) {
      if (finalizeOnResolved && isPanoramaAutofillCurrent(data))
        recordDeferredAutofillResult(data, false);
      stopUnverified('error');
    }
    if (!stopped) armNextCheck();
  }

  if (typeof MutationObserver === 'function' && document.body) {
    observer = new MutationObserver(() => {
      if (data._vaxlinkOwner.detailAgent && !isPanoramaAutofillCurrent(data))
        return;
      domHint = true;
      armNextCheck();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: [
        'class',
        'style',
        'aria-expanded',
        'disabled',
        'label',
        'value',
        'selected'
      ]
    });
  }
  armNextCheck();
}
