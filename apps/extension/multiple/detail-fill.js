let failedGridCarry = null;

async function fillMultipleDetail(session, detail, row) {
  const { form, step, total, position, navigation } = detail;
  const entry = row.entry;
  if (
    session.work?.entry === entry &&
    isMultipleDetailWorkCurrent(session, session.work)
  )
    return;
  const work = claimMultipleDetailWork(session, detail, entry, 'check');
  if (!entry.carryCounted) {
    entry.carryCounted = true;
    logAnalyticsEvent('chart_carry_attempt', { workflow: 'multiple' });
  }

  try {
    const route = await entry.route;
    if (!isMultipleDetailWorkCurrent(session, work)) return;
    const active =
      route && (await checkPanoramaScannerRoute({ scannerRoute: route }));
    if (
      !isMultipleDetailWorkCurrent(session, work) ||
      row.entry !== entry ||
      !getPanoramaFormContext().ready ||
      session.attempted === position
    )
      return;
    const evidence = readMultipleDetailEvidence(form, step, total);
    const confirmed = matchMultipleDetail(session, evidence);
    const { decision, input, skippedLots } = confirmed;
    if (decision.action !== 'fill' || confirmed.row !== row) return;
    if (!active) {
      endMultipleSession('route_changed');
      failedGridCarry = { form, step: position, recordId: entry.dose.recordId };
      showCarryProblem(
        'Autofill paused. Check Immunization Details and the tray.'
      );
      return;
    }

    // After a reorder, later details need more than the original position.
    if (decision.beforeDeleteReorder) session.detailReordered = true;

    // Unvisited rows may still appear later in a different order.
    const index = session.rows.indexOf(row);
    if (
      skippedLots.length &&
      total === session.rows.length &&
      index > step - 1
    ) {
      // This dose was confirmed at an earlier counter than its grid row.
      // Leave the remaining rows in their relative grid order.
      session.rows.splice(index, 1);
      session.rows.splice(step - 1, 0, row);
    }
    session.attempted = position;
    clearCarryProblem();
    if (step === total) {
      for (const other of session.rows) {
        if (other === row || !other.entry) continue;
        void releaseGridAssignment(other.entry, 'skipped', step);
        other.entry = null;
      }
    }

    const data = beginPanoramaAutofill({}, true, { automatic: true });
    const owner = data._vaxlinkOwner;
    work.stage = 'fill';
    assignMultipleDetailOwner(session, work, owner);
    if (!isPanoramaAutofillCurrent(data)) return;
    owner.scannerRoute = route;
    if (navigation) navigation.incomingOwner = owner;
    owner.gridDetail = {
      ...entry,
      beforeDeleteReorder: decision.beforeDeleteReorder,
      requireLotEvidence: decision.requireLotEvidence,
      skippedLots,
      orderedRepeat: decision.orderedRepeat,
      allowEmptyFinalLot: decision.allowEmptyFinalLot,
      scanOrder: decision.scanOrder,
      detailRow: row.detailRow,
      onLotCleanup(input, decision, outcome) {
        recordMultipleDetailAction(session, input, decision, outcome);
      },
      onStarted() {
        recordMultipleDetailAction(session, input, decision, 'submitted');
      },
      onVerified() {
        recordMultipleDetailAction(session, input, decision, 'verified');
        if (activeMultipleSession !== session || step <= session.reviewThrough)
          return;
        // The write was verified before the worker recorded the outcome.
        // Staff can already be moving to the next detail when it replies.
        if (step === session.verifiedThrough + 1)
          session.verifiedThrough = step;
        if (session.position === position)
          session.verifiedDetail = {
            position,
            agent: evidence.agent,
            date: evidence.date
          };
      }
    };
    entry.log('detail_matched', step);
    if (entry.trace)
      owner.activity = {
        ...entry.trace,
        stage: 'detail'
      };
    row.entry = null;
    await fillReservedTrayRecord(
      entry.dose.recordId,
      data,
      entry.source,
      'multiple_detail',
      entry.dose
    );
  } catch (error) {
    if (isMultipleDetailWorkCurrent(session, work)) {
      const owner = work.owner;
      const lotProblem = owner?.lotMissNotice;
      showCarryProblem(error.message, null, {
        lotProblem,
        owner: lotProblem ? owner : undefined,
        deleteDetail: lotProblem && createDetailLotDelete({ owner })
      });
    }
  } finally {
    if (work.stage === 'check' && session.work === work) session.work = null;
    if (work.stage === 'fill' && row.entry === entry) {
      row.entry = null;
      await releaseGridAssignment(entry);
    }
  }
}
