function sameGridDate(left, right) {
  // Panorama can display the same year-first date with either separator.
  const dateKey = (value) =>
    value?.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3');
  return !!left && dateKey(left) === dateKey(right);
}

function matchesGridDetailIdentity(row, detail, agent) {
  return (
    sameGridDate(row.date, detail.date) &&
    matchesMultipleAgent(row, detail, agent)
  );
}

function matchesMultipleAgent(row, detail, agent) {
  return (
    row.agent === agent ||
    (row.record &&
      queueRecordMatchesPanoramaAgentText(row.record, detail.agent))
  );
}

function classifyMultipleLot(observation, requestedLot, allowEmptyFinalLot) {
  const target = String(requestedLot || '')
    .trim()
    .toUpperCase();
  if (!observation || !target) return 'missing';
  const { selection, displayed, nativeOptions, panelOptions } = observation;
  const selected = nativeOptions.find(({ value }) => value === selection);
  const exact = ({ lot }) => lot === target;
  if (
    (selected && !exact(selected)) ||
    (displayed != null && displayed !== target)
  )
    return 'conflicting_selection';
  if (observation.disabled) return 'disabled';
  // A pending refresh can leave choices from the previous funding category.
  if (observation.refreshing) return 'refreshing';
  if (selection)
    return selected ? (selected.enabled ? 'selected' : 'disabled') : 'missing';
  // The final exact Agent/date assignment can use the normal Lot search.
  if (displayed == null && allowEmptyFinalLot && observation.canSearchBlankLot)
    return 'blank_final';
  if (nativeOptions.length) {
    const matches = nativeOptions.filter(exact);
    if (matches.some(({ enabled }) => enabled)) return 'native_option';
    return matches.length ? 'disabled' : 'native_no_match';
  }
  if (!panelOptions) return observation.panelStatus || 'missing';
  const matches = panelOptions.filter(exact);
  if (matches.some(({ enabled }) => enabled)) return 'panel_option';
  return matches.length ? 'panel_unavailable' : 'panel_no_match';
}

function multipleLotSupportsCarry(
  observation,
  lot,
  evidence,
  skippedLots = []
) {
  if (
    !['selected', 'native_option', 'panel_option', 'blank_final'].includes(
      evidence
    )
  )
    return false;
  const intended = normalizePanoramaLotToken(lot);
  return skippedLots.every((skipped) => {
    const token = normalizePanoramaLotToken(skipped);
    return (
      token &&
      token !== intended &&
      (evidence === 'selected' ||
        (evidence === 'native_option' &&
          classifyMultipleLot(observation, skipped, false) ===
            'native_no_match'))
    );
  });
}

function matchesGridDetail(entry) {
  const form = getPanoramaAutofillForm();
  const detail = readGridDetailIdentity(form);
  const sameAgent = panoramaAgentIdentity(detail.agent) === entry.agent;
  const lot =
    entry.requireLotEvidence || entry.orderedRepeat
      ? readMultipleLot(form)
      : null;
  const lotEvidence = classifyMultipleLot(
    lot,
    entry.lot,
    entry.allowEmptyFinalLot && sameAgent
  );
  return (
    sameGridDate(detail.date, entry.date) &&
    (sameAgent ||
      (!entry.beforeDeleteReorder &&
        queueRecordMatchesPanoramaAgentText(
          entry.dose.record,
          detail.agent
        ))) &&
    (!entry.orderedRepeat || lotEvidence !== 'conflicting_selection') &&
    ((!entry.requireLotEvidence && sameAgent) ||
      multipleLotSupportsCarry(lot, entry.lot, lotEvidence, entry.skippedLots))
  );
}

function matchMultipleDetail(
  { rows, deletedRows = [], navigation, detailReordered, verifiedThrough },
  detail
) {
  const { step, total, lot } = detail;
  if (!detail.agent || !detail.date) return { reason: 'detail_fields_loading' };
  const agent = panoramaAgentIdentity(detail.agent);
  // Keep manual rows in the grid order so a gap cannot shift a scanned dose.
  const ordered = total === rows.length ? rows[step - 1] : null;
  const matchesAgent = (row) => matchesMultipleAgent(row, detail, agent);
  const matchesDate = (row) => sameGridDate(detail.date, row.date);
  const agentMatches = rows.filter(matchesAgent);
  const identityMatches = agentMatches.filter(matchesDate);
  const deletedAgentMatches = deletedRows.filter(matchesAgent);
  const deletedIdentityMatches = deletedAgentMatches.filter(matchesDate);
  // Panorama can change the order without changing the number of rows.
  const beforeDeleteReorder =
    !!ordered &&
    !deletedRows.length &&
    !navigation?.deleting &&
    !identityMatches.includes(ordered);
  // Next can return to an Agent whose earlier Delete was ambiguous.
  const skippedMatches = deletedIdentityMatches.filter(
    (row) => row.uncertainDelete || navigation?.deleting
  );
  // After Delete, use scan order only when the remaining row count and the
  // expected Agent and date still line up with the detail.
  const useOrder =
    ordered &&
    !detailReordered &&
    !beforeDeleteReorder &&
    !skippedMatches.some((row) => row.uncertainDelete) &&
    (!deletedRows.length || (ordered.agent === agent && matchesDate(ordered)));
  const candidates = useOrder ? [ordered].filter(matchesAgent) : agentMatches;
  if (!candidates.length)
    return { candidate: ordered, reason: 'detail_agent_unmatched' };
  // When order is uncertain, include earlier rows when checking for repeats.
  const dated = useOrder ? candidates.filter(matchesDate) : identityMatches;
  if (!dated.length)
    return { candidate: ordered, reason: 'detail_date_unmatched' };
  // Repeated scans can follow grid order when each earlier detail verified.
  // A manual row could belong to either detail.
  const reorderedScanOrder =
    dated.length > 1 &&
    !!ordered &&
    (detailReordered || beforeDeleteReorder) &&
    !deletedRows.length &&
    !navigation?.deleting &&
    verifiedThrough === step - 1 &&
    dated.every((row) => row.agent === agent && row.record);
  const row = reorderedScanOrder
    ? dated.find((row) => row.entry)
    : dated.length === 1 && dated[0];
  if (!row) return { reason: 'duplicate_agent' };
  if (beforeDeleteReorder && row.agent !== agent)
    return { candidate: row, reason: 'detail_agent_unmatched' };
  const scanOrder =
    reorderedScanOrder ||
    (!!useOrder && row.agent === agent && identityMatches.length > 1);
  if (!row.entry)
    return { candidate: row, reason: 'detail_unassigned', scanOrder };
  const index = rows.indexOf(row);
  // A different display order or Agent label needs independent confirmation
  // from the Lot selected or offered on this detail.
  const alias = row.agent !== agent;
  const reordered =
    reorderedScanOrder ||
    index < step - 1 ||
    index > step - 1 + rows.length - total;
  const skippedLots = !useOrder
    ? skippedMatches.map((row) => row.record?.lot)
    : [];
  const requireLotEvidence = alias || reordered || skippedLots.length > 0;
  // The normal search can handle a final assignment with a blank Lot.
  // A reorder before Delete still needs an exact Lot to confirm the move.
  const allowEmptyFinalLot =
    requireLotEvidence &&
    !beforeDeleteReorder &&
    !reorderedScanOrder &&
    step === total &&
    !alias &&
    !skippedLots.length &&
    rows.every((other) => other === row || !other.entry);
  // A repeated Agent can start with a blank Lot. A conflicting selection
  // may belong to the other dose, so leave it for staff to check.
  const orderedRepeat =
    !!ordered && (agentMatches.length > 1 || deletedAgentMatches.length > 0);
  const lotEvidence =
    requireLotEvidence || orderedRepeat
      ? classifyMultipleLot(lot, row.entry.lot, allowEmptyFinalLot)
      : 'not_required';
  const evidence = { alias, reordered, lotEvidence, scanOrder };
  if (
    (orderedRepeat && lotEvidence === 'conflicting_selection') ||
    (requireLotEvidence &&
      !multipleLotSupportsCarry(lot, row.entry.lot, lotEvidence, skippedLots))
  )
    return {
      candidate: row,
      reason: 'detail_lot_unconfirmed',
      orderedRepeat,
      uniqueExactIdentity:
        !alias &&
        identityMatches.length === 1 &&
        !deletedIdentityMatches.length,
      ...evidence
    };
  return {
    row,
    beforeDeleteReorder: beforeDeleteReorder || reorderedScanOrder,
    requireLotEvidence,
    skippedLots,
    orderedRepeat,
    allowEmptyFinalLot,
    ...evidence
  };
}

function getPanoramaMultiStepIndicatorKey({
  scope = document,
  visibleOnly = false,
  exact = visibleOnly
} = {}) {
  const nodes = scope.querySelectorAll('div, span, td, th, strong, label');
  const pattern = exact
    ? /^(\d+)\s+of\s+(\d+)\s+immunizations?$/i
    : /\b(\d+)\s+of\s+(\d+)\s+immunizations?\b/i;
  for (const node of nodes) {
    const text = String(node.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    const match = text.match(pattern);
    if (
      match &&
      (!visibleOnly ||
        (isVisible(node) && getComputedStyle(node).visibility === 'visible'))
    ) {
      return `${match[1]}-of-${match[2]}`;
    }
  }
  return '';
}
