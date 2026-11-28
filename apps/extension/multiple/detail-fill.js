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
    const confirmed = matchMultipleDetail(
      session,
      readMultipleDetailEvidence(form, step, total)
    );
    if (confirmed.row !== row) return;
    if (!active) {
      endMultipleSession('route_changed');
      failedGridCarry = { form, step: position, recordId: entry.dose.recordId };
      showCarryProblem(
        'VaxLink could not confirm the original chart. Check the chart and the Immunization tray.'
      );
      return;
    }

    // After a reorder, later details need more than the original position.
    if (confirmed.beforeDeleteReorder) session.detailReordered = true;

    // Unvisited rows may still appear later in a different order.
    const index = session.rows.indexOf(row);
    if (
      confirmed.skippedLots.length &&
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
      beforeDeleteReorder: confirmed.beforeDeleteReorder,
      requireLotEvidence: confirmed.requireLotEvidence,
      skippedLots: confirmed.skippedLots,
      orderedRepeat: confirmed.orderedRepeat,
      allowEmptyFinalLot: confirmed.allowEmptyFinalLot,
      scanOrder: confirmed.scanOrder,
      detailRow: row.detailRow,
      onLotCleanup(input, decision, outcome) {
        recordMultipleDetailAction(session, input, decision, outcome);
      },
      onStarted() {
        recordMultipleDetailAction(
          session,
          confirmed.input,
          confirmed.decision,
          'submitted'
        );
      },
      onVerified() {
        recordMultipleDetailAction(
          session,
          confirmed.input,
          confirmed.decision,
          'verified'
        );
        // The write was verified before the worker recorded the outcome.
        // Staff can already be moving to the next detail when it replies.
        if (
          activeMultipleSession === session &&
          step === session.verifiedThrough + 1
        )
          session.verifiedThrough = step;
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
