(function () {
  const carryLotEvidence = [
    'selected',
    'native_option',
    'panel_option',
    'blank_final'
  ];

  function decision(action, reason, row, details) {
    return { action, reason, ...(row && { row: row.row }), ...details };
  }

  function allowsDetailLot(
    evidence,
    { orderedRepeat, requireLotEvidence },
    lotGroup,
    removed
  ) {
    if (orderedRepeat && evidence === 'conflicting_selection') return false;
    if (!requireLotEvidence) return true;
    return (
      carryLotEvidence.includes(evidence) &&
      removed.every(
        (lot) =>
          lot.lotGroup &&
          lot.lotGroup !== lotGroup &&
          (evidence === 'selected' ||
            (evidence === 'native_option' && lot.nativeAbsent))
      )
    );
  }

  function chooseDetail(input) {
    const { step, total, rows, removed, reordered, deleting, verifiedThrough } =
      input;
    if (!input.ready) return reviewDetail(input, 'detail_not_ready');
    if (!input.identityReady)
      return reviewDetail(input, 'detail_fields_loading');

    const ordered = total === rows.length ? rows[step - 1] : null;
    const matches = rows.filter((row) => row.agent !== 'different');
    const dated = matches.filter((row) => row.date);
    const removedAgents = removed.filter((row) => row.agent !== 'different');
    const removedDated = removedAgents.filter((row) => row.date);
    const skipped = removed.flatMap((row, index) =>
      row.agent !== 'different' && row.date && (row.uncertain || deleting)
        ? [index]
        : []
    );
    const beforeDeleteReorder =
      !!ordered && !removed.length && !deleting && !dated.includes(ordered);
    const useOrder =
      ordered &&
      !reordered &&
      !beforeDeleteReorder &&
      !skipped.some((index) => removed[index].uncertain) &&
      (!removed.length || (ordered.agent === 'exact' && ordered.date));
    const candidates = useOrder
      ? matches.filter((row) => row === ordered)
      : matches;
    if (!candidates.length)
      return reviewDetail(input, 'detail_agent_unmatched', ordered);
    const identities = useOrder ? candidates.filter((row) => row.date) : dated;
    if (!identities.length)
      return reviewDetail(input, 'detail_date_unmatched', ordered);

    // Repeated scans can follow grid order after verified details. Manual
    // rows make that order ambiguous because they have no scanned Lot.
    const reorderedScanOrder =
      identities.length > 1 &&
      !!ordered &&
      (reordered || beforeDeleteReorder) &&
      !removed.length &&
      !deleting &&
      verifiedThrough === step - 1 &&
      identities.every((row) => row.agent === 'exact' && row.scanned);
    const row = reorderedScanOrder
      ? identities.find((row) => row.active)
      : identities.length === 1 && identities[0];
    if (!row) return reviewDetail(input, 'duplicate_agent');
    if (beforeDeleteReorder && row.agent !== 'exact')
      return reviewDetail(input, 'detail_agent_unmatched', row);
    const scanOrder =
      reorderedScanOrder ||
      (!!useOrder && row.agent === 'exact' && dated.length > 1);
    if (!row.active)
      return reviewDetail(input, 'detail_unassigned', row, { scanOrder });

    const alias = row.agent !== 'exact';
    const index = rows.indexOf(row);
    const outOfOrder =
      reorderedScanOrder ||
      index < step - 1 ||
      index > step - 1 + rows.length - total;
    const skippedRows = useOrder ? [] : skipped;
    const needsSkippedProof = skippedRows.length > 0;
    const requireLotEvidence = alias || outOfOrder || needsSkippedProof;
    const allowEmptyFinalLot =
      requireLotEvidence &&
      !beforeDeleteReorder &&
      !reorderedScanOrder &&
      step === total &&
      !alias &&
      !needsSkippedProof &&
      rows.every((other) => other === row || !other.active);
    const orderedRepeat =
      !!ordered && (matches.length > 1 || removedAgents.length > 0);
    const lotEvidence =
      requireLotEvidence || orderedRepeat
        ? allowEmptyFinalLot && row.blankFinal
          ? 'blank_final'
          : row.lotEvidence
        : 'not_required';
    const evidence = {
      alias,
      reordered: outOfOrder,
      lotEvidence,
      scanOrder,
      orderedRepeat
    };
    if (
      !allowsDetailLot(
        lotEvidence,
        { orderedRepeat, requireLotEvidence },
        row.lotGroup,
        skippedRows.map((index) => removed[index])
      )
    ) {
      return reviewDetail(input, 'detail_lot_unconfirmed', row, {
        ...evidence,
        uniqueExactIdentity:
          !alias && dated.length === 1 && !removedDated.length
      });
    }
    return decision('fill', 'candidate_ready', row, {
      ...evidence,
      beforeDeleteReorder: beforeDeleteReorder || reorderedScanOrder,
      requireLotEvidence,
      skippedRows,
      allowEmptyFinalLot
    });
  }

  function reviewDetail(input, reason, row, details = {}) {
    const { expired, incoming, reported, deletePresent, staffRetry } =
      input.review;
    const conflict = details.lotEvidence === 'conflicting_selection';
    const clearAvailable =
      conflict &&
      !details.alias &&
      (details.uniqueExactIdentity ||
        (details.orderedRepeat && !details.reordered)) &&
      row.clearable;
    const retainedDefault =
      !expired &&
      conflict &&
      details.uniqueExactIdentity &&
      (row.defaultLot === 'current' ||
        (incoming && row.defaultLot === 'incoming'));
    const evidence = {
      ...details,
      clearAvailable,
      retainedDefault,
      matchReason: reason
    };
    if (staffRetry && clearAvailable)
      return decision('clear', 'staff_clear_requested', row, evidence);
    if (retainedDefault)
      return clearAvailable && row.visibleLot
        ? decision('clear', 'incoming_default_lot', row, evidence)
        : decision('wait', 'incoming_default_label', row, evidence);
    if (
      !reported &&
      reason !== 'detail_unassigned' &&
      input.rows.some((row) => row.active) &&
      (expired ||
        clearAvailable ||
        (details.uniqueExactIdentity && deletePresent))
    )
      return decision('review', reason, row, evidence);
    return decision('wait', reason, row, evidence);
  }

  function chooseNavigation(input) {
    if (input.chart === 'inactive') return decision('stop', 'chart_inactive');
    if (input.chart === 'changed') return decision('stop', 'chart_url_changed');
    if (input.interruption !== 'none')
      return decision('stop', input.interruption);
    if (input.chart === 'anchoring')
      return decision('wait', 'chart_anchor_pending');
    if (input.expired) return decision('stop', 'detail_navigation_changed');
    if (input.surface === 'overview')
      return decision('advance', 'overview_returned');
    if (input.formChanged) return decision('stop', 'detail_form_changed');
    if (input.surface === 'grid')
      return input.started
        ? decision('stop', 'grid_returned')
        : decision('wait', 'opening_grid');
    if (input.surface === 'single')
      return decision('stop', 'single_form_opened');
    if (input.surface !== 'detail') return decision('wait', 'no_detail_form');
    if (!input.step || input.step > input.total)
      return decision('wait', 'detail_counter_loading');
    if (input.position === 'invalid')
      return decision('stop', 'detail_navigation_changed');
    if (input.position === 'outgoing')
      return decision('wait', 'outgoing_detail');
    if (input.reversed) return decision('stop', 'detail_step_reversed');
    if (input.total > input.rowCount)
      return decision('stop', 'unexpected_step_total');
    if (input.position === 'incoming') {
      if (!input.replacement) return decision('wait', 'outgoing_surface');
      if (!input.ready) return decision('wait', 'incoming_detail_loading');
      return decision('advance', 'step_changed');
    }
    return decision('advance', 'detail_open');
  }

  function chooseArchive(input) {
    const row = input.row ? { row: input.row } : null;
    if (!input.record) return decision('retain', 'release_unconfirmed', row);
    if (!input.current || !input.route)
      return decision('retain', 'archive_context_changed', row);
    if (input.deleteProof === 'ambiguous')
      return decision('retain', 'delete_ambiguous', row);
    if (!input.singleUse) return decision('retain', 'archive_tracking', row);
    if (!input.token) return decision('retain', 'archive_token_missing', row);
    return decision('archive', 'delete_confirmed', row);
  }

  function chooseNativeAction(input) {
    if (input.navigation === 'previous')
      return decision('wait', 'previous_requested');
    if (input.navigation === 'next') return decision('wait', 'next_requested');
    const matches = input.rows.filter(
      (row) => row.agent !== 'different' && row.date
    );
    const owned = matches.find((row) => row.owned);
    const unique =
      matches.length === 1 &&
      matches[0].agent === 'exact' &&
      !input.removed.some(
        (row) => row.uncertain && row.agent !== 'different' && row.date
      ) &&
      matches[0];
    const ordered =
      input.total === input.rows.length && input.rows[input.step - 1];
    // An earlier unverified Delete can leave the same Agent competing
    // with the grid position. Keep the dose unless its identity is unique.
    const fallback =
      input.step === 1 &&
      !input.reordered &&
      !input.removed.length &&
      ordered?.agent === 'exact' &&
      matches.includes(ordered) &&
      ordered;
    const row = owned || unique || fallback;
    return decision('wait', 'delete_requested', row, {
      unique: !!unique,
      uncertain: !owned && !unique
    });
  }

  function chooseLotCleanup(input) {
    const row = input.row ? { row: input.row } : null;
    if (!input.requested) return decision('review', 'cleanup_no_lot', row);
    if (!input.current)
      return decision('review', 'cleanup_context_changed', row);
    if (input.busy) return decision('review', 'cleanup_busy', row);
    if (input.priorLot && !input.carriedSoleLot)
      return decision('review', 'cleanup_initial_lot', row);
    if (input.selected && !input.carriedSoleLot && !input.ownsSelection)
      return decision('review', 'cleanup_unowned_lot', row);
    if (
      input.visibleDiffers &&
      !(input.resetOwnedAgent && !input.nativeSelected)
    )
      return decision('review', 'cleanup_lot_disagreement', row);
    if (input.matchingLot)
      return decision('review', 'cleanup_matching_lot', row);
    if (input.resetOwnedAgent)
      return decision('clear', 'cleanup_reset_agent', row);
    return input.selected
      ? decision('clear', 'cleanup_conflicting_lot', row)
      : decision('retain', 'cleanup_already_blank', row);
  }

  function chooseNextDetailAction(input) {
    if (input.stage === 'navigation') return chooseNavigation(input);
    if (input.stage === 'native') return chooseNativeAction(input);
    if (input.stage === 'archive') return chooseArchive(input);
    if (input.stage === 'lot_cleanup') return chooseLotCleanup(input);
    return chooseDetail(input);
  }

  globalThis.VaxLinkDetailDecision = Object.freeze({
    chooseNextDetailAction,
    allowsDetailLot
  });
})();
