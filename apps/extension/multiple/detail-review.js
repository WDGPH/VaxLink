// Panorama marks invalid controls on a rejected submission. Record only the
// field category, so Debug can explain why a detail remained on screen.
function recordGridDetailValidation(session, form, step, total) {
  if (!chartActivity?.isCurrent?.(session.trace) || !form) return;
  const fields = new Set();
  for (const control of form.querySelectorAll('.ui-state-error')) {
    const id = control.id || control.closest('[id]')?.id || '';
    const field = [
      ['siteSelOne', 'site'],
      ['lotNumber', 'lot'],
      ['agentiterm', 'agent'],
      ['timeInput', 'time'],
      ['dateAdministedDate', 'date'],
      ['routeSelOne', 'route'],
      ['reasonForImmunization', 'reason'],
      ['consent', 'consent']
    ].find(([fragment]) => id.includes(fragment));
    fields.add(field?.[1] || 'other');
  }
  const signature = step + '/' + total + ':' + [...fields].sort().join(',');
  if (signature === session.validation) return;
  session.validation = signature;
  for (const field of fields)
    chartActivity.record(session.trace, 'detail_validation', {
      step,
      total,
      field
    });
}

function reportMultipleDetail(session, detail, match) {
  if (!session.trace) return;
  const { step, total } = detail;
  const { row, input, decision } = match;
  const funding = getPanoramaFundedRadioValue();
  const fields = {
    row: row ? Number(row.index) + 1 : 0,
    step,
    total,
    reason: decision.matchReason || decision.reason,
    waitExpired: decision.action !== 'fill' && input.review.expired,
    alias: decision.alias ?? false,
    reordered: decision.reordered ?? false,
    scanOrder: decision.scanOrder ?? false,
    lotEvidence: decision.lotEvidence || 'not_checked',
    funding:
      funding === 'SHOW_ALL' || isExplicitPanoramaFundingValue(funding)
        ? funding
        : ''
  };
  const signature = JSON.stringify(fields);
  if (session.decision === signature) return;
  session.decision = signature;
  chartActivity.record(
    row?.entry?.trace ?? session.trace,
    'grid_detail_decision',
    fields
  );
}

function readMultipleReviewControls(session, detail, evidence, incoming) {
  const { form, position, surface } = detail;
  const { lot, agent, date } = evidence;
  const field = lot?.widget.select;
  return {
    field,
    selection:
      (lot?.selection || lot?.displayed) && !lot.refreshing
        ? getClearableGridLot(lot.widget)
        : null,
    defaultOption: incoming ? getGridDefaultLotOption(field) : null,
    deletePresent: !!(
      surface &&
      form?.isConnected &&
      agent &&
      date &&
      getNativeDetailDelete(form)
    ),
    incoming,
    reported: session.reportedPosition === position
  };
}

async function reviewMultipleDetail(session, detail, match, controls) {
  const { step, total, position } = detail;
  const { row, input, decision } = match;
  const selection = decision.clearAvailable && controls.selection;
  session.defaultLot = match.defaultLot;
  // The server default may need another read before its visible label
  // agrees. Don't bind notice actions to controls that are about to change.
  if (!session.retry && !input.review.expired) {
    session.retry = setTimeout(() => {
      session.retry = null;
      if (activeMultipleSession === session) void observeMultipleSession();
    }, 500);
  }
  async function clearLot(currentSelection = selection) {
    const staffRetry = decision.action === 'review';
    const trace = row.entry?.trace ?? session.trace;
    const reportClick = (result) =>
      chartActivity?.record(trace, 'detail_notice_action', {
        action: 'retry',
        result,
        step,
        total
      });
    let clearInput = input;
    let clearDecision = decision;
    if (staffRetry) {
      reportClick('selected');
      clearInput = { ...input, review: { ...input.review, staffRetry: true } };
      clearDecision = chooseNextDetailAction(clearInput);
      recordMultipleDetailAction(session, clearInput, clearDecision);
    } else {
      session.defaultLot = null;
    }

    let submitted = false;
    const cleared = await clearGridDetailLot(
      session,
      detail,
      row,
      currentSelection,
      staffRetry ? undefined : match.defaultLot,
      () => {
        submitted = true;
        if (staffRetry) reportClick('submitted');
        recordMultipleDetailAction(
          session,
          clearInput,
          clearDecision,
          'submitted'
        );
      }
    );
    if (staffRetry && !submitted) reportClick('unavailable');
    recordMultipleDetailAction(
      session,
      clearInput,
      clearDecision,
      cleared ? 'verified' : 'unavailable'
    );
    if (!staffRetry)
      chartActivity?.record(trace, 'lot_cleanup', {
        result: cleared ? 'cleared' : 'review'
      });
    if (!cleared && activeMultipleSession === session)
      void observeMultipleSession();
    return cleared;
  }

  if (decision.action === 'clear') {
    await clearLot();
    return;
  }
  const expectedLot = row?.entry?.lot;
  const lotProblem = decision.matchReason === 'detail_lot_unconfirmed';
  const listedLot =
    decision.uniqueExactIdentity &&
    isMatchingPanoramaLotListed({ lot: expectedLot });
  // After clearing a default, let Panorama finish replacing the Lot choices.
  // Training can also open with a blank Lot and an already populated list.
  const clearedLot = !!row?.entry && session.clearedLotEntry === row.entry;
  if (
    !listedLot &&
    decision.uniqueExactIdentity &&
    decision.lotEvidence === 'native_no_match' &&
    (clearedLot
      ? input.review.expired
      : decision.action === 'review' &&
        location.hostname === PANORAMA_TRAINING_HOST) &&
    !isExplicitPanoramaFundingValue(getPanoramaFundedRadioValue())
  ) {
    session.clearedLotEntry = null;
    session.reportedPosition = position;
    showAutofillReviewToast(
      {
        ...row.record,
        _fillFeedback: 'lot_not_matched',
        ...(clearedLot && { _lotCleanup: 'cleared' })
      },
      row
    );
    return;
  }
  if (decision.action !== 'review') return;
  const deleteDetail =
    decision.uniqueExactIdentity && createDetailLotDelete({ row });
  const retryLot = allowsGridDetailLotRetry(selection, expectedLot);
  const lotInstruction =
    lotProblem && listedLot
      ? PANORAMA_LISTED_LOT_INSTRUCTION
      : 'The scanned Lot is unavailable in the current list.';
  session.reportedPosition = position;
  showCarryProblem(
    selection
      ? `Panorama shows ${selection.text}. The scan needs lot ${expectedLot}. ${retryLot ? 'Clear the selected Lot to retry.' : lotInstruction} Choose Delete to skip this immunization.`
      : decision.lotEvidence === 'conflicting_selection'
        ? DIFFERENT_GRID_DETAIL_LOT
        : lotProblem && listedLot
          ? PANORAMA_LISTED_LOT_INSTRUCTION
          : lotProblem && decision.lotEvidence === 'native_no_match'
            ? 'The scanned Lot is unavailable in the current list. Choose Delete in Panorama to skip this immunization.'
            : 'Autofill paused for this dose. Check the Agent and date, then choose the matching dose from the Immunization tray.',
    selection ? clearLot : null,
    {
      lotProblem,
      deleteDetail,
      retryLot,
      row,
      deleteAllowed: decision.uniqueExactIdentity
    }
  );
}
