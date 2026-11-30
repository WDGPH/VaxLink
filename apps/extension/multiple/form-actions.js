function getPanoramaMultipleAction(button) {
  const id = button.id?.split(':').at(-1);
  switch (id) {
    case '_btnNextPage':
    case 'Bottom_btnNextPage':
      return 'enter details';
    case '_btnApplyAddNext':
    case 'Bottom_btnApplyAddNext': {
      const label =
        button.tagName === 'INPUT'
          ? button.value
          : (button.innerText ?? button.textContent);
      return label?.trim().toLowerCase() === 'finish' ? 'finish' : 'next';
    }
    case '_btnRemoveNext':
    case 'Bottom_btnRemoveNext':
      return 'delete';
  }
  const label = normalizeLabelText(
    button.textContent || button.value || button.title
  );
  if (label === 'finish') return;
  return label === 'reset form' ? 'reset' : label;
}

function handleMultipleFormClick(event) {
  if (!event.isTrusted) return;
  const button = event.target?.closest?.(
    'button, a, input[type="submit"], input[type="button"], input[type="reset"], [role="button"]'
  );
  if (!button) return;
  const label = getPanoramaMultipleAction(button);
  if (label === 'reset') {
    const form = getPanoramaAutofillForm();
    if (!form?.contains(button) || !isPanoramaChartActive()) return;
    const { kind } = getPanoramaFormContext({ checkReadiness: false });
    if (kind !== 'multiple_grid' && kind !== 'multiple_detail') return;
    const inDetails = kind === 'multiple_detail';
    const trace = chartActivity?.begin(
      'multiple',
      inDetails ? 'detail' : 'grid'
    );
    const { step, total } = inDetails
      ? currentGridDetailStep()
      : { step: 0, total: 0 };
    chartActivity?.record(trace, 'multiple_form_action', {
      action: 'reset',
      result: 'selected',
      step,
      total
    });
    cancelPanoramaAutofill();
  }
  if (['cancel', 'close', 'reset'].includes(label)) {
    endMultipleSession(`grid_${label}`);
    return;
  }
  if (label === 'next' || label === 'delete' || label === 'finish') {
    markGridDetailNavigation(button, label);
    return;
  }
  if (label !== 'enter details') return;
  const trace = chartActivity?.begin('multiple', 'grid');
  const logClick = (result) =>
    chartActivity?.record(trace, 'grid_click', { result });
  const form = getPanoramaAutofillForm();
  if (!form?.contains(button)) return logClick('button_outside_form');
  if (!isPanoramaChartActive()) return logClick('chart_inactive');
  if (
    getPanoramaFormContext({ checkReadiness: false }).kind !== 'multiple_grid'
  )
    return logClick('grid_not_open');
  if (repeatedGridCorrection) {
    event.preventDefault();
    event.stopImmediatePropagation();
    return logClick('repeat_agents_review');
  }
  const rows = visiblePopulatedGridRows();
  if (gridHasRepeatedAgents(rows)) {
    const snapshot = snapshotGridConfirmation(form, rows);
    if (!matchesGridConfirmation(repeatedGridConfirmation, snapshot)) {
      repeatedGridConfirmation = null;
      const confirmed = window.confirm(
        'Continue with repeated agents? Choose Cancel to review rows.'
      );
      const current = visiblePopulatedGridRows();
      if (
        !confirmed ||
        !isPanoramaChartActive() ||
        !matchesGridConfirmation(
          snapshot,
          snapshotGridConfirmation(getPanoramaAutofillForm(), current)
        )
      ) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return logClick('repeat_agents_review');
      }
      repeatedGridConfirmation = snapshot;
      logClick('repeat_agents_confirmed');
    }
  }
  if (!gridAssignments.size) return logClick('no_assignments');
  clearCarryProblem();
  for (const row of rows) {
    const entry = gridAssignments.get(row.index);
    if (!entry) continue;
    let reason;
    if (entry.url !== location.href) reason = 'chart_url_changed';
    else if (entry.form !== form) reason = 'grid_form_changed';
    else if (row.row !== entry.row) reason = 'row_replaced';
    else if (!sameGridAssignment(row, entry)) reason = 'row_changed';
    if (reason) {
      gridAssignments.delete(row.index);
      void releaseGridAssignment(entry, reason);
      continue;
    }
    entry.log('enter_details');
    row.entry = entry;
    row.record = entry.dose.record;
    gridAssignments.delete(row.index);
  }
  endMultipleSession('row_missing');
  if (!rows.some((row) => row.entry)) {
    logClick('no_matching_rows');
    showCarryProblem(
      'VaxLink could not match the saved doses to the grid. Check the Immunization tray.'
    );
    return;
  }
  logClick('accepted');

  beginMultipleSession({ rows, form, trace });
}
