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

function reportMultipleDetail(session, detail, match, incoming) {
  const { step, total } = detail;
  const { row } = match;
  const waitExpired = !row && performance.now() >= session.retryUntil;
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
  if (!row)
    return reviewMultipleDetail(session, detail, match, waitExpired, incoming);
}

async function reviewMultipleDetail(
  session,
  detail,
  match,
  waitExpired,
  incoming
) {
  const { form, step, total, position } = detail;
  const conflict = match.lotEvidence === 'conflicting_selection';
  const expectedLot = match.candidate?.entry?.lot;
  const idle = !isPrimeFacesAjaxBusy();
  const selection =
    idle && canClearGridDetailConflict(match) && getClearableGridLot(form);
  const field = getPanoramaLotWidget(form)?.select;
  // Panorama can install the native default before painting its label.
  // Keep that exact incoming option while waiting for the two to agree.
  if (incoming && conflict && match.uniqueExactIdentity && expectedLot) {
    const option = getGridDefaultLotOption(field);
    if (option && !panoramaLotLabelMatches(option.text, expectedLot))
      session.defaultLot = {
        field,
        option,
        value: option.value,
        text: option.text,
        row: match.candidate,
        entry: match.candidate.entry,
        generation: panoramaContextGeneration
      };
  }
  const defaultLot = session.defaultLot;
  if (
    defaultLot &&
    (waitExpired ||
      !conflict ||
      !match.uniqueExactIdentity ||
      !isGridDefaultLotCurrent(defaultLot, field, match.candidate))
  )
    session.defaultLot = null;
  // The server default may need another read before its visible label
  // agrees. Don't bind notice actions to controls that are about to change.
  if (!session.retry && !waitExpired) {
    session.retry = setTimeout(() => {
      session.retry = null;
      if (activeMultipleSession === session) void observeMultipleSession();
    }, 500);
  }
  if (session.defaultLot) {
    if (!isGridLotLabelVisible(selection?.label)) return;
    session.defaultLot = null;
    const trace = match.candidate.entry.trace ?? session.trace;
    const cleared = await clearGridDetailLot(
      session,
      form,
      match.candidate,
      step,
      total,
      selection,
      defaultLot
    );
    chartActivity?.record(trace, 'lot_cleanup', {
      result: cleared ? 'cleared' : 'review'
    });
    if (!cleared && activeMultipleSession === session)
      void observeMultipleSession();
    return;
  }
  const selected = selection?.text;
  const lotProblem = match.reason === 'detail_lot_unconfirmed';
  const deleteDetail =
    match.uniqueExactIdentity &&
    createDetailLotDelete({ row: match.candidate });
  const retryLot = allowsGridDetailLotRetry(selection, expectedLot);
  const clearLot =
    selection && expectedLot && !panoramaLotLabelMatches(selected, expectedLot)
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
            }
          );
          if (!submitted) report('unavailable');
          if (!cleared && activeMultipleSession === session)
            void observeMultipleSession();
          return cleared;
        }
      : null;
  if (
    (waitExpired || clearLot || deleteDetail) &&
    session.reportedPosition !== position &&
    match.reason !== 'detail_unassigned' &&
    session.rows.some(({ entry }) => entry)
  ) {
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
  return;
}
