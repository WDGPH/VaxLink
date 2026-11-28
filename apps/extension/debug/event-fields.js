(() => {
  const operationRange = 1000000;
  const choices =
    (...values) =>
    (value) =>
      values.includes(value);
  const integer = (min, max) => (value) =>
    Number.isSafeInteger(value) && value >= min && value <= max;
  const count = integer(0, 100000);
  const outcome = choices('match', 'mismatch', 'not_requested', 'not_checked');
  const deferredFieldNames = ['date', 'time', 'reason', 'consent'];
  const deferredOutcome = choices(
    'match',
    'mismatch',
    'not_requested',
    'missing',
    'disabled'
  );
  const deferredFields = (fields) =>
    fields &&
    Object.keys(fields).length === deferredFieldNames.length &&
    deferredFieldNames.every(
      (key) => Object.hasOwn(fields, key) && deferredOutcome(fields[key])
    );
  const funding = choices(
    '',
    'SHOW_ALL',
    'PUBLICLY_FUNDED',
    'NON_PUBLICLY_FUNDED'
  );
  const validBarcode = (value) =>
    typeof value === 'string' &&
    value.length <= 128 &&
    (/^(?:01\d{14}|17\d{6}|10[!-~]|21[!-~])[!-~\x1d]*$/.test(value) ||
      globalThis.VaxLinkGS1Parser.isRetailBarcode(value));
  const catalogueVersion = (value) =>
    value === null ||
    (typeof value === 'string' &&
      /^\d+(?:\.\d+)*$/.test(value) &&
      value.length <= 32);
  const wake = choices(
    'initial',
    'timer',
    'fallback',
    'dom',
    'stability',
    'late'
  );
  const lotList = {
    count: integer(0, 100000),
    funding,
    control: choices('select', 'panel', 'missing'),
    site: choices('training', 'production')
  };
  const trayUseResult = choices(
    'selected',
    'grid_added',
    'pending',
    'applied',
    'blocked',
    'error'
  );
  const noticeType = choices(
    null,
    'inventory_mode',
    'repeated_agent',
    'scan_removed',
    'scan_kept',
    'tray_unconfirmed',
    'scan_order',
    'carry_warning',
    'detail_lot',
    'entry_warning',
    'fill_progress',
    'barcode_feedback',
    'grid_added',
    'mode_changed',
    'autofill_review',
    'funding',
    'expired',
    'expiring',
    'scan_feedback',
    'duplicate_scan',
    'dose_review'
  );
  const details = {
    notice_change: { notice: noticeType, previous: noticeType },
    tray_mutation: {
      action: choices('archive', 'restore', 'consume', 'remove', 'clear'),
      source: choices(
        'grid',
        'detail',
        'verified_fill',
        'chart_review',
        'hud',
        'popup',
        'chart'
      ),
      result: choices(
        'archived',
        'restored',
        'decremented',
        'removed',
        'cleared'
      )
    },
    grid_keep_choice: {
      row: integer(1, 100000),
      alternatives: integer(1, 100000),
      result: choices('selected', 'completed', 'interrupted')
    },
    detail_notice_action: {
      action: choices('retry', 'delete'),
      result: choices('selected', 'unavailable', 'submitted'),
      step: count,
      total: count
    },
    tray_storage: {
      rows: count,
      reservations: count,
      review: count
    },
    hud_render: {
      rows: count,
      displayed: count,
      removing: count
    },
    detail_validation: {
      step: integer(1, 100000),
      total: integer(1, 100000),
      field: choices(
        'site',
        'lot',
        'agent',
        'date',
        'time',
        'route',
        'consent',
        'reason',
        'other'
      )
    },
    scan: { decision: choices('accepted', 'held', 'workflow_mismatch') },
    lock_observed: {},
    lock_released: {},
    locked_capture: { result: choices('held', 'tray', 'save_failed') },
    locked_resume_offer: {
      result: choices(
        'available',
        'lock_active',
        'no_lock_witness',
        'interrupted',
        'chart_mismatch',
        'foreground_changed',
        'route_unavailable',
        'anchor_unavailable',
        'autofill_disabled',
        'single_batch',
        'no_grid_rows',
        'no_eligible_scans'
      ),
      count: integer(0, 250),
      eligible: integer(0, 250)
    },
    locked_resume_claim: {
      result: choices(
        'reserved',
        'route_unavailable',
        'anchor_unavailable',
        'capture_changed',
        'lock_active',
        'no_lock_witness',
        'interrupted',
        'chart_mismatch',
        'autofill_disabled',
        'single_batch',
        'scan_unavailable',
        'save_failed'
      )
    },
    locked_resume_declined: {
      reason: choices('chart_changed', 'row_changed', 'tray_in_progress')
    },
    locked_resume: {
      result: choices(
        'started',
        'assigned',
        'chart_changed',
        'no_grid_rows',
        'resume_unavailable',
        'missing_lot',
        'parse_error',
        'expired',
        'unknown_agent',
        'fill_stopped',
        'error'
      ),
      count: integer(0, 250)
    },
    tray_use: { source: choices('hud', 'popup'), result: trayUseResult },
    skipped_dose: {
      action: choices('remove', 'restore'),
      result: choices('removed', 'restored', 'kept', 'unavailable', 'error')
    },
    barcode: {
      result: choices('parsed', 'malformed', 'missing_lot'),
      barcode: (value) => value === '' || validBarcode(value)
    },
    nvc_lookup: {
      result: choices(
        'found',
        'not_found',
        'incomplete',
        'initializing',
        'unavailable',
        'no_lot'
      ),
      catalogueVersion
    },
    options: { ...lotList, target: choices(true, false) },
    lot_search_end: {
      ...lotList,
      result: choices('target_absent', 'target_listed', 'unreadable')
    },
    lot_miss: { funding: choices('PUBLICLY_FUNDED', 'NON_PUBLICLY_FUNDED') },
    lot_cleanup: { result: choices('empty', 'cleared', 'review') },
    lot_tray_release: { result: choices('released', 'unconfirmed') },
    funding_comparison: { outcome: choices('single', 'both', 'unmatched') },
    funding_prompt: { reason: choices('manual', 'both', 'other') },
    funding_choice: {
      funding: choices('PUBLICLY_FUNDED', 'NON_PUBLICLY_FUNDED')
    },
    grid_handoff: {
      row: integer(1, 100000),
      step: integer(0, 100000),
      result: choices(
        'date_missing',
        'detail_disabled',
        'assigned',
        'superseded',
        'route_changed',
        'context_changed',
        'row_replaced',
        'row_changed',
        'duplicate_agent',
        'enter_details',
        'row_missing',
        'detail_timeout',
        'manual_use',
        'skipped',
        'reservation_released',
        'release_unconfirmed',
        'detail_identity_unmatched',
        'detail_fields_loading',
        'detail_agent_unmatched',
        'detail_unassigned',
        'detail_date_unmatched',
        'detail_lot_unconfirmed',
        'detail_not_ready',
        'detail_matched',
        'grid_blurred',
        'window_blur',
        'tab_hidden',
        'pagehide',
        'popstate',
        'hashchange',
        'workflow_changed',
        'grid_cancel',
        'grid_close',
        'grid_reset',
        'chart_inactive',
        'chart_url_changed',
        'grid_form_changed',
        'grid_returned',
        'detail_finished',
        'single_form_opened',
        'detail_step_reversed',
        'detail_navigation_changed',
        'unexpected_step_total',
        'detail_form_changed'
      )
    },
    grid_click: {
      result: choices(
        'accepted',
        'repeat_agents_confirmed',
        'repeat_agents_dismissed',
        'repeat_agents_review',
        'no_assignments',
        'button_outside_form',
        'chart_inactive',
        'grid_not_open',
        'no_matching_rows'
      )
    },
    multiple_form_action: {
      action: choices('reset', 'delete', 'next'),
      result: choices(
        'selected',
        'marker_armed',
        'marker_declined',
        'anchor_popstate',
        'anchor_hashchange',
        'same_url_popstate',
        'history_rejected',
        'step_changed',
        'overview_returned',
        'step_unconfirmed'
      ),
      step: integer(0, 100000),
      total: integer(0, 100000)
    },
    grid_detail_decision: {
      row: integer(0, 100000),
      step: integer(1, 100000),
      total: integer(1, 100000),
      reason: choices(
        'candidate_ready',
        'detail_not_ready',
        'detail_fields_loading',
        'detail_agent_unmatched',
        'duplicate_agent',
        'detail_unassigned',
        'detail_date_unmatched',
        'detail_lot_unconfirmed'
      ),
      waitExpired: choices(true, false),
      alias: choices(true, false),
      reordered: choices(true, false),
      lotEvidence: choices(
        'not_checked',
        'not_required',
        'selected',
        'native_option',
        'panel_option',
        'blank_final',
        'missing',
        'conflicting_selection',
        'disabled',
        'refreshing',
        'native_no_match',
        'panel_unlinked',
        'panel_hidden',
        'panel_unavailable',
        'panel_no_match'
      ),
      funding
    },
    grid_takeover: {
      row: integer(0, 100000),
      step: integer(1, 100000),
      total: integer(1, 100000),
      trigger: choices('staff_input', 'tray_use'),
      reservation: choices(
        'no_matching_assignment',
        'not_reserved',
        'released',
        'unconfirmed'
      )
    },
    detail_position: { step: integer(1, 9999), total: integer(1, 9999) },
    detail_readback: {
      funding,
      native: choices('missing', 'blank', 'requested', 'other'),
      visible: choices('missing', 'blank', 'requested', 'other'),
      time: choices('missing', 'blank', 'partial', 'complete'),
      changed: (names) =>
        Array.isArray(names) &&
        names.length <= 6 &&
        new Set(names).size === names.length &&
        names.every(
          choices('lot', 'reason', 'label', 'time', 'date', 'consent')
        )
    },
    ajax_complete: { source: choices('funding', 'lot', 'consent', 'unknown') },
    late_readback: {
      delay: choices(1500, 3500),
      result: choices(
        'still_populated',
        'restored',
        'needs_review',
        'detail_changed',
        'product_changed',
        'route_unavailable',
        'expired',
        'busy',
        'error'
      )
    },
    check: {
      wake,
      agent: outcome,
      lot: outcome,
      trade: outcome,
      deferred: outcome
    },
    stop: {
      reason: choices(
        'settled',
        'deadline',
        'takeover',
        'context',
        'replaced',
        'route_unavailable',
        'funding',
        'funding_exhausted',
        'lot_not_matched',
        'different_lot_selected',
        'expired',
        'error'
      )
    }
  };
  const common = {
    operation: integer(1, operationRange - 1),
    ms: integer(0, 24 * 60 * 60 * 1000),
    mode: choices('single', 'multiple', 'inventory'),
    stage: choices('grid', 'detail', 'none')
  };
  const detailReplayVersion = 1;
  const detailReplayOutcome = (value, action) =>
    action === 'archive'
      ? choices('committed', 'unavailable')(value)
      : (action === 'clear' || action === 'fill') &&
        choices('submitted', 'verified', 'unavailable')(value);
  function validDetailReplayEvent(row, exported = true) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
    const fields = {
      ...common,
      event: choices('detail_action', 'detail_action_gap'),
      operation: exported
        ? (value) =>
            integer(operationRange + 1, Number.MAX_SAFE_INTEGER)(value) &&
            value % operationRange !== 0
        : common.operation,
      mode: choices('multiple'),
      stage: choices('detail'),
      observedAt: integer(1, Number.MAX_SAFE_INTEGER),
      version: choices(detailReplayVersion),
      sequence: integer(1, Number.MAX_SAFE_INTEGER)
    };
    if (exported) fields.receivedAt = integer(1, Number.MAX_SAFE_INTEGER);
    if (row.event === 'detail_action_gap')
      fields.reason = choices('input_unavailable');
    else if (row.event === 'detail_action') {
      const { validDetailInput, validDetailDecision } =
        globalThis.VaxLinkDetailFields;
      fields.input = validDetailInput;
      fields.action = () => true;
      fields.reason = () => true;
      const decision = { action: row.action, reason: row.reason };
      if (Object.hasOwn(row, 'row')) {
        fields.row = () => true;
        decision.row = row.row;
      }
      if (!validDetailDecision(decision)) return false;
      if (Object.hasOwn(row, 'outcome'))
        fields.outcome = (value) => detailReplayOutcome(value, row.action);
    }
    return (
      Object.keys(row).length === Object.keys(fields).length &&
      Object.entries(fields).every(
        ([key, valid]) => Object.hasOwn(row, key) && valid(row[key])
      )
    );
  }
  const scanRouting = {
    workflow: choices('immunization', 'inventory'),
    form: choices(
      null,
      'unknown',
      'provider_single',
      'non_provider_single',
      'multiple_grid',
      'multiple_detail'
    ),
    formBlockedBy: choices(
      null,
      'form_missing_or_ambiguous',
      'conflicting_controls',
      'detail_controls_not_visible',
      'conflicting_titles',
      'unrecognized_title',
      'controls_unavailable',
      'agent_control_unavailable',
      'date_control_unavailable',
      'panorama_busy',
      'no_grid_rows',
      'already_has_vaccine'
    ),
    chartReady: choices(true, false),
    formReady: choices(true, false),
    singleAutofill: choices(true, false),
    gridAutofill: choices(true, false)
  };
  function validEvent(row, worker = false) {
    if (row?.event === 'detail_action' || row?.event === 'detail_action_gap')
      return !worker && validDetailReplayEvent(row, false);
    if (
      !row ||
      typeof row.event !== 'string' ||
      !Object.hasOwn(details, row.event)
    )
      return false;
    if (
      (row.event === 'tray_mutation' && !worker) ||
      (row.event === 'notice_change' && row.notice === row.previous)
    )
      return false;
    if (
      row.event === 'barcode' &&
      row.result === 'malformed' &&
      row.barcode !== ''
    )
      return false;
    const fields = { ...common, ...details[row.event] };
    if (Object.hasOwn(row, 'observedAt'))
      fields.observedAt = integer(1, Number.MAX_SAFE_INTEGER);
    if (
      ['grid_handoff', 'skipped_dose', 'tray_mutation'].includes(row.event) &&
      Object.hasOwn(row, 'scanKey')
    )
      fields.scanKey = validScanKey;
    if (row.event === 'lock_observed' && Object.hasOwn(row, 'witness'))
      fields.witness = choices(
        'matched',
        'missing',
        'not_checked',
        'foreground_changed',
        'focus_lost',
        'anchor_unavailable'
      );
    if (row.event === 'locked_resume' && Object.hasOwn(row, 'trigger'))
      fields.trigger = choices('automatic', 'manual');
    if (row.event === 'grid_detail_decision' && Object.hasOwn(row, 'scanOrder'))
      fields.scanOrder = choices(true, false);
    if (row.event === 'scan' && Object.hasOwn(row, 'routing')) {
      fields.routing = (routing) =>
        routing &&
        Object.keys(routing).length === Object.keys(scanRouting).length &&
        Object.entries(scanRouting).every(
          ([key, valid]) => Object.hasOwn(routing, key) && valid(routing[key])
        );
    }
    if (
      row.event === 'check' &&
      row.stage === 'detail' &&
      Object.hasOwn(row, 'deferredCheck')
    )
      fields.deferredCheck = (check) =>
        check &&
        Object.keys(check).length === 2 &&
        Object.hasOwn(check, 'before') &&
        deferredFields(check.before) &&
        Object.hasOwn(check, 'after') &&
        deferredFields(check.after);
    if (row.event === 'stop' && Object.hasOwn(row, 'repeatedChecks'))
      fields.repeatedChecks = integer(1, 100000);
    if (
      row.event === 'stop' &&
      row.reason === 'deadline' &&
      Object.hasOwn(row, 'lastDeferredFields')
    ) {
      fields.lastDeferredFields = (names) =>
        Array.isArray(names) &&
        names.length > 0 &&
        names.length <= deferredFieldNames.length &&
        new Set(names).size === names.length &&
        names.every((name) => deferredFieldNames.includes(name));
    }
    return (
      Object.keys(row).length === Object.keys(fields).length + 1 &&
      Object.entries(fields).every(
        ([key, valid]) => Object.hasOwn(row, key) && valid(row[key])
      )
    );
  }

  function validScanKey(id) {
    return (
      typeof id === 'string' &&
      /^(?:\d{13}-[a-z0-9]{1,8}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})$/i.test(
        id
      )
    );
  }

  globalThis.VaxLinkDebugFields = Object.freeze({
    detailReplayVersion,
    detailReplayOutcome,
    operationRange,
    validEvent,
    validDetailReplayEvent,
    validBarcode,
    validScanKey,
    catalogueVersion,
    trayUseResult,
    noticeType
  });
})();
