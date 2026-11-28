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
      ['consentReadinessReason', 'reason'],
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
  const { step, total } = detail;
  const { row } = match;
  const waitExpired = !row && match.input.review.expired;
  if (session.trace) {
    const candidate = row || match.candidate;
    const funding = getPanoramaFundedRadioValue();
    const fields = {
      row: candidate ? Number(candidate.index) + 1 : 0,
      step,
      total,
      reason: match.reason || 'candidate_ready',
      waitExpired,
      alias: match.alias ?? false,
      reordered: match.reordered ?? false,
      scanOrder: match.scanOrder ?? false,
      lotEvidence: match.lotEvidence || 'not_checked',
      funding:
        funding === 'SHOW_ALL' || isExplicitPanoramaFundingValue(funding)
          ? funding
          : ''
    };
    const signature = JSON.stringify(fields);
    if (session.decision !== signature) {
      session.decision = signature;
      chartActivity.record(
        candidate?.entry?.trace ?? session.trace,
        'grid_detail_decision',
        fields
      );
    }
  }
}

function readMultipleReviewControls(session, detail, evidence, incoming) {
  const { form, position, surface } = detail;
  const { lot, agent, date } = evidence;
  const field =
    session.defaultLot || incoming ? getPanoramaLotWidget(form)?.select : null;
  return {
    field,
    selection:
      (lot?.selection || lot?.displayed) && !lot.refreshing
        ? getClearableGridLot(form)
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
  const { form, step, total, position } = detail;
  const conflict = match.lotEvidence === 'conflicting_selection';
  const expectedLot = match.candidate?.entry?.lot;
  const selection = match.clearAvailable && controls.selection;
  session.defaultLot = match.defaultLot;
  // The server default may need another read before its visible label
  // agrees. Don't bind notice actions to controls that are about to change.
  if (!session.retry && !match.input.review.expired) {
    session.retry = setTimeout(() => {
      session.retry = null;
      if (activeMultipleSession === session) void observeMultipleSession();
    }, 500);
  }
  if (match.action === 'clear') {
    session.defaultLot = null;
    const trace = match.candidate.entry.trace ?? session.trace;
    const cleared = await clearGridDetailLot(
      session,
      form,
      match.candidate,
      step,
      total,
      selection,
      match.defaultLot,
      () =>
        recordMultipleDetailAction(
          session,
          match.input,
          match.decision,
          'submitted'
        )
    );
    recordMultipleDetailAction(
      session,
      match.input,
      match.decision,
      cleared ? 'verified' : 'unavailable'
    );
    chartActivity?.record(trace, 'lot_cleanup', {
      result: cleared ? 'cleared' : 'review'
    });
    if (!cleared && activeMultipleSession === session)
      void observeMultipleSession();
    return;
  }
  if (match.action !== 'review') return;
  const selected = selection?.text;
  const lotProblem = match.reason === 'detail_lot_unconfirmed';
  const deleteDetail =
    match.uniqueExactIdentity &&
    createDetailLotDelete({ row: match.candidate });
  const retryLot = allowsGridDetailLotRetry(selection, expectedLot);
  const clearLot = selection
    ? async (currentSelection = selection) => {
        const trace = match.candidate.entry?.trace ?? session.trace;
        const report = (result) =>
          chartActivity?.record(trace, 'detail_notice_action', {
            action: 'retry',
            result,
            step,
            total
          });
        report('selected');
        const input = {
          ...match.input,
          review: { ...match.input.review, staffRetry: true }
        };
        const decision = chooseNextDetailAction(input);
        recordMultipleDetailAction(session, input, decision);
        let submitted = false;
        const cleared = await clearGridDetailLot(
          session,
          form,
          match.candidate,
          step,
          total,
          currentSelection,
          undefined,
          () => {
            submitted = true;
            report('submitted');
            recordMultipleDetailAction(session, input, decision, 'submitted');
          }
        );
        if (!submitted) report('unavailable');
        recordMultipleDetailAction(
          session,
          input,
          decision,
          cleared ? 'verified' : 'unavailable'
        );
        if (!cleared && activeMultipleSession === session)
          void observeMultipleSession();
        return cleared;
      }
    : null;
  session.reportedPosition = position;
  showCarryProblem(
    clearLot
      ? `Panorama shows ${selected}. The scan needs lot ${expectedLot}. ${retryLot ? 'Clear the selected Lot to retry.' : 'The scanned Lot is unavailable in the current list.'} Choose Delete to skip this immunization.`
      : conflict
        ? DIFFERENT_GRID_DETAIL_LOT
        : lotProblem && match.lotEvidence === 'native_no_match'
          ? 'The scanned Lot is unavailable in the current list. Choose Delete in Panorama to skip this immunization.'
          : 'Autofill paused for this dose. Check the Agent and date, then choose the matching dose from the Immunization tray.',
    clearLot,
    {
      lotProblem,
      deleteDetail,
      retryLot,
      row: match.candidate,
      deleteAllowed: match.uniqueExactIdentity
    }
  );
}
