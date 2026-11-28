function sameGridDate(left, right) {
  // Panorama can display the same year-first date with either separator.
  const dateKey = (value) =>
    value?.replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3');
  return !!left && dateKey(left) === dateKey(right);
}

function isBlankMultipleLot(lot) {
  return !!(
    lot?.canSearchBlankLot &&
    !lot.selection &&
    lot.displayed == null &&
    !lot.disabled &&
    !lot.refreshing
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
  if (allowEmptyFinalLot && isBlankMultipleLot(observation))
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

const { chooseNextDetailAction, allowsDetailLot } =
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
        : row.record &&
            queueRecordMatchesPanoramaAgentText(row.record, detail.agent)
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
  const blankLot = isBlankMultipleLot(lot);
  const lotEvidence = new Map();
  const classify = (target) => {
    if (!lotEvidence.has(target))
      lotEvidence.set(target, classifyMultipleLot(lot, target));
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
    row,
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
