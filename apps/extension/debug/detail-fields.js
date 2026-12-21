(function () {
  // Version 1 readers use these fields and result labels to replay earlier visits.
  const lotEvidence = [
    'missing',
    'conflicting_selection',
    'disabled',
    'refreshing',
    'selected',
    'native_option',
    'native_no_match',
    'panel_unlinked',
    'panel_hidden',
    'panel_option',
    'panel_unavailable',
    'panel_no_match'
  ];
  const agentRelationships = ['exact', 'alias', 'different'];
  const count = (value) =>
    Number.isSafeInteger(value) && value >= 0 && value <= 500;
  const boolean = (value) => typeof value === 'boolean';
  const oneOf =
    (...values) =>
    (value) =>
      values.includes(value);
  const shape = (value, fields) =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === Object.keys(fields).length &&
    Object.entries(fields).every(
      ([key, check]) => Object.hasOwn(value, key) && check(value[key])
    );
  const list = (fields) => (value) =>
    Array.isArray(value) &&
    value.length <= 100 &&
    Object.keys(value).length === value.length &&
    Array.from(value).every((item) => shape(item, fields));
  const relation = { agent: oneOf(...agentRelationships), date: boolean };
  const base = (stage) => ({ stage: oneOf(stage), step: count, total: count });
  const detailFields = {
    ...base('detail'),
    ready: boolean,
    identityReady: boolean,
    reordered: boolean,
    deleting: boolean,
    verifiedThrough: count,
    rows: list({
      ...relation,
      row: count,
      active: boolean,
      scanned: boolean,
      lotEvidence: oneOf(...lotEvidence),
      blankFinal: boolean,
      lotGroup: count,
      clearable: boolean,
      defaultLot: oneOf('none', 'current', 'incoming'),
      visibleLot: boolean
    }),
    removed: list({
      ...relation,
      uncertain: boolean,
      lotGroup: count,
      nativeAbsent: boolean
    }),
    review: (value) =>
      shape(value, {
        expired: boolean,
        incoming: boolean,
        reported: boolean,
        deletePresent: boolean,
        staffRetry: boolean
      })
  };
  const navigationFields = {
    ...base('navigation'),
    chart: oneOf('inactive', 'changed', 'anchoring', 'current'),
    navigation: oneOf('none', 'next', 'previous', 'delete'),
    surface: oneOf('overview', 'grid', 'single', 'detail', 'unknown'),
    position: oneOf('invalid', 'outgoing', 'incoming', 'current'),
    expired: boolean,
    formChanged: boolean,
    started: boolean,
    ready: boolean,
    reversed: boolean,
    rowCount: count,
    replacement: boolean,
    interruption: oneOf('none', 'detail_navigation_changed', 'history_rejected')
  };
  const archiveFields = {
    ...base('archive'),
    row: count,
    record: boolean,
    current: boolean,
    route: boolean,
    deleteProof: oneOf('unused_dose', 'exact_identity', 'ambiguous'),
    singleUse: boolean,
    token: boolean
  };
  const nativeFields = {
    ...base('native'),
    navigation: oneOf('next', 'previous', 'delete'),
    reordered: boolean,
    rows: list({ ...relation, row: count, owned: boolean }),
    removed: list({ ...relation, uncertain: boolean })
  };
  const lotCleanupFields = {
    ...base('lot_cleanup'),
    row: count,
    requested: boolean,
    current: boolean,
    busy: boolean,
    priorLot: boolean,
    carriedSoleLot: boolean,
    selected: boolean,
    ownsSelection: boolean,
    visibleDiffers: boolean,
    nativeSelected: boolean,
    matchingLot: boolean,
    resetOwnedAgent: boolean
  };

  const stages = {
    detail: detailFields,
    navigation: navigationFields,
    native: nativeFields,
    archive: archiveFields,
    lot_cleanup: lotCleanupFields
  };
  function validDetailInput(input) {
    const stage = input?.stage;
    return (
      typeof stage === 'string' &&
      Object.hasOwn(stages, stage) &&
      shape(input, stages[stage])
    );
  }

  const detailReasons = [
    'detail_not_ready',
    'detail_fields_loading',
    'detail_agent_unmatched',
    'detail_date_unmatched',
    'duplicate_agent',
    'detail_unassigned',
    'detail_lot_unconfirmed'
  ];
  const actionReasons = {
    wait: [
      ...detailReasons,
      'incoming_default_label',
      'chart_anchor_pending',
      'opening_grid',
      'no_detail_form',
      'detail_counter_loading',
      'outgoing_detail',
      'outgoing_surface',
      'incoming_detail_loading',
      'next_requested',
      'previous_requested',
      'delete_requested'
    ],
    review: [
      ...detailReasons,
      'cleanup_no_lot',
      'cleanup_context_changed',
      'cleanup_busy',
      'cleanup_initial_lot',
      'cleanup_unowned_lot',
      'cleanup_lot_disagreement',
      'cleanup_matching_lot'
    ],
    clear: [
      'incoming_default_lot',
      'staff_clear_requested',
      'cleanup_reset_agent',
      'cleanup_conflicting_lot'
    ],
    fill: ['candidate_ready'],
    advance: ['overview_returned', 'step_changed', 'detail_open'],
    stop: [
      'chart_inactive',
      'chart_url_changed',
      'detail_navigation_changed',
      'detail_form_changed',
      'grid_returned',
      'single_form_opened',
      'history_rejected',
      'detail_step_reversed',
      'unexpected_step_total'
    ],
    retain: [
      'release_unconfirmed',
      'archive_context_changed',
      'delete_ambiguous',
      'archive_tracking',
      'archive_token_missing',
      'cleanup_already_blank'
    ],
    archive: ['delete_confirmed']
  };

  function validDetailDecision(value) {
    const action = value?.action;
    return (
      typeof action === 'string' &&
      Object.hasOwn(actionReasons, action) &&
      shape(value, {
        action: oneOf(action),
        reason: oneOf(...actionReasons[action]),
        ...(Object.hasOwn(value, 'row') && { row: count })
      })
    );
  }

  function validRecordedAction(fields) {
    const { input, outcome, ...choice } = fields;
    if (!validDetailInput(input) || !validDetailDecision(choice)) return false;
    if (!Object.hasOwn(fields, 'outcome')) return true;
    if (choice.action === 'archive')
      return ['committed', 'unavailable'].includes(outcome);
    return (
      ['clear', 'fill'].includes(choice.action) &&
      ['submitted', 'verified', 'unavailable'].includes(outcome)
    );
  }

  globalThis.VaxLinkDetailFields = Object.freeze({
    validDetailInput,
    validDetailDecision,
    validRecordedAction
  });
})();
