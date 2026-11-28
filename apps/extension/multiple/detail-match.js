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
  return supportsDetailCarry(
    evidence,
    normalizePanoramaLotToken(lot),
    skippedLots.map((skipped) => ({
      lotGroup: normalizePanoramaLotToken(skipped),
      nativeAbsent:
        evidence === 'native_option' &&
        classifyMultipleLot(observation, skipped, false) === 'native_no_match'
    }))
  );
}

const { chooseNextDetailAction, supportsDetailCarry } =
  globalThis.VaxLinkDetailDecision;

function recordMultipleDetailAction(session, input, decision, outcome) {
  if (!chartActivity?.isCurrent?.(session.detailTrace)) return;
  if (
    outcome === undefined &&
    input.stage !== 'native' &&
    input.stage !== 'archive'
  ) {
    const signature = JSON.stringify(input);
    session.detailDecisions ??= {};
    if (session.detailDecisions[input.stage] === signature) return;
    session.detailDecisions[input.stage] = signature;
  }
  chartActivity?.recordDetailAction?.(
    session.detailTrace,
    input,
    decision,
    outcome
  );
}

function readMultipleRowRelation(row, detail, agent) {
  return {
    agent: !detail.agent
      ? 'different'
      : row.agent === agent
        ? 'exact'
        : matchesMultipleAgent(row, detail, agent)
          ? 'alias'
          : 'different',
    date: sameGridDate(detail.date, row.date)
  };
}

function matchMultipleDetail(session, detail, review = {}) {
  const { rows, deletedRows, navigation } = session;
  const { step, total, lot, ready = true } = detail;
  const agent = panoramaAgentIdentity(detail.agent);
  const relation = (row) => readMultipleRowRelation(row, detail, agent);
  const { selection, defaultOption, field, deletePresent, incoming, reported } =
    review;
  const previousDefault = session.defaultLot;
  const currentDefault =
    previousDefault &&
    isGridDefaultLotCurrent(previousDefault, field, previousDefault.row)
      ? previousDefault
      : null;
  const visibleLot = !!isGridLotLabelVisible(selection?.label);
  const blankLot = !!(
    lot &&
    !lot.selection &&
    lot.displayed == null &&
    !lot.disabled &&
    !lot.refreshing &&
    lot.canSearchBlankLot
  );
  const lotEvidence = new Map();
  const classify = (target) => {
    if (!lotEvidence.has(target))
      lotEvidence.set(target, classifyMultipleLot(lot, target, false));
    return lotEvidence.get(target);
  };
  // Group equal Lots within this observation. The normalized tokens stay
  // local and the group numbers have no meaning outside this snapshot.
  const lotGroups = new Map();
  const lotGroup = (target) => {
    const token = normalizePanoramaLotToken(target);
    if (!token) return 0;
    if (!lotGroups.has(token)) lotGroups.set(token, lotGroups.size + 1);
    return lotGroups.get(token);
  };
  const input = {
    stage: 'detail',
    step,
    total,
    rows: rows.map((row) => {
      const entry = row.entry;
      const defaultState =
        currentDefault?.row === row
          ? 'current'
          : entry &&
              incoming &&
              defaultOption &&
              !panoramaLotLabelMatches(defaultOption.text, entry.lot)
            ? 'incoming'
            : 'none';
      return {
        ...relation(row),
        row: row.detailRow,
        active: !!entry,
        scanned: !!row.record,
        lotEvidence: classify(entry?.lot),
        blankFinal: blankLot && !!String(entry?.lot || '').trim(),
        lotGroup: lotGroup(entry?.lot),
        clearable: !!(
          selection &&
          entry &&
          !panoramaLotLabelMatches(selection.text, entry.lot)
        ),
        defaultLot: defaultState,
        visibleLot
      };
    }),
    removed: deletedRows.map((row) => ({
      ...relation(row),
      uncertain: !!row.uncertainDelete,
      lotGroup: lotGroup(row.record?.lot),
      nativeAbsent: classify(row.record?.lot) === 'native_no_match'
    })),
    ready,
    identityReady: !!(detail.agent && detail.date),
    reordered: !!session.detailReordered,
    verifiedThrough: session.verifiedThrough,
    deleting: !!navigation?.deleting,
    review: {
      expired: performance.now() >= session.retryUntil,
      incoming: !!incoming,
      reported: !!reported,
      deletePresent: !!deletePresent,
      staffRetry: false
    }
  };
  const decision = chooseNextDetailAction(input);
  const row =
    decision.row && rows.find((row) => row.detailRow === decision.row);
  return {
    input,
    decision,
    ...decision,
    ...(decision.action === 'fill'
      ? { row, reason: undefined }
      : {
          row: undefined,
          candidate: row,
          reason: decision.matchReason || decision.reason
        }),
    skippedLots:
      decision.skippedRows?.map((index) => deletedRows[index].record?.lot) ||
      [],
    defaultLot: !decision.retainedDefault
      ? null
      : currentDefault?.row === row
        ? currentDefault
        : {
            field,
            option: defaultOption,
            value: defaultOption.value,
            text: defaultOption.text,
            row,
            entry: row.entry,
            generation: panoramaContextGeneration
          }
  };
}
