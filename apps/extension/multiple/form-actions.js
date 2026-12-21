let pendingPanoramaReset;

function getPanoramaResetPanels(prefix) {
  return ['factoryArea', 'factoryActionPanel', 'factoryActionPanelBottom'].map(
    (panel) => document.getElementById(prefix + panel)
  );
}

function getPanoramaResetSurface(form, button) {
  const id = button.id || '';
  if (!/:(?:_btnReset|Bottom_btnReset)$/.test(id) || !form.contains(button))
    return null;
  const prefix = id.slice(0, id.lastIndexOf(':') + 1);
  const panels = getPanoramaResetPanels(prefix);
  return panels.every((panel) => panel?.isConnected && form.contains(panel)) &&
    [...document.querySelectorAll('.ui-confirm-dialog[role="dialog"]')].some(
      (dialog) => dialog.id.startsWith(prefix)
    )
    ? { prefix, panels }
    : null;
}

function getPanoramaResetDialog(button, prefix) {
  const dialog = button?.closest('.ui-confirm-dialog[role="dialog"]');
  return dialog?.id.startsWith(prefix) &&
    isVisible(dialog) &&
    dialog.getAttribute('aria-hidden') !== 'true'
    ? dialog
    : null;
}

function isPanoramaResetConfirmation(dialog) {
  return (
    normalizeLabelText(
      dialog?.querySelector('.ui-confirm-dialog-message')?.textContent
    ) === 'confirm page reset - any data entered will not be saved.'
  );
}

function isPanoramaResetInteraction(form, button) {
  const pending = pendingPanoramaReset;
  return !!(
    getPanoramaResetSurface(form, button) ||
    (pending?.form === form &&
      !pending.confirming &&
      isPanoramaResetConfirmation(
        getPanoramaResetDialog(button, pending.prefix)
      ))
  );
}

function stopPanoramaResetWork() {
  cancelPanoramaAutofill();
  endMultipleSession('grid_reset');
}

function settlePanoramaReset(reset, sameEntry) {
  pendingPanoramaReset = null;
  const session = reset.carry;
  if (!session || activeMultipleSession !== session) return;
  if (!sameEntry) endMultipleSession('grid_reset');
  else session.resetPending = false;
}

function samePanoramaResetDetail(before, after) {
  return (
    panoramaAgentIdentity(before.agent) ===
      panoramaAgentIdentity(after.agent) &&
    (before.date === after.date || sameGridDate(before.date, after.date))
  );
}

function observeConfirmedPanoramaReset(reset) {
  const { form, prefix, kind, panels, url, entry, position, detail } = reset;
  const sameChart = () =>
    form.isConnected &&
    location.href === url &&
    window.navigation?.currentEntry?.key === entry &&
    isPanoramaChartActive();
  const sameEntry = () => {
    if (
      getPanoramaAutofillForm() !== form ||
      getPanoramaFormContext({ checkReadiness: false }).kind !== kind
    )
      return false;
    if (kind !== 'multiple_detail') return true;
    const current = readGridDetailIdentity(form);
    return (
      getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) === position &&
      samePanoramaResetDetail(current, detail)
    );
  };

  const until = performance.now() + 10000;
  function check() {
    if (pendingPanoramaReset !== reset) return;
    if (!sameChart() || performance.now() >= until) {
      settlePanoramaReset(reset, false);
      return;
    }
    const replacement = getPanoramaResetPanels(prefix);
    // Reset replaces the factory area and both action panels. The Lot and
    // detail can also rerender after validation or a Holding Location change.
    if (
      !isPrimeFacesAjaxBusy() &&
      panels.every((panel) => !panel.isConnected) &&
      replacement.every((panel) => panel?.isConnected && form.contains(panel))
    ) {
      const confirmed = sameEntry();
      settlePanoramaReset(reset, confirmed);
      if (!confirmed) return;
      clearDuplicateLotSelectionWarning();
      reset.report('confirmed');
      if (kind !== 'multiple_grid')
        void reportConfirmedFormReset(
          reset.owner,
          () =>
            sameChart() &&
            sameEntry() &&
            replacement.every(
              (panel) => panel.isConnected && form.contains(panel)
            )
        );
      return;
    }
    setTimeout(check, 120);
  }
  setTimeout(check, 120);
}

function handlePanoramaResetClick(button, label) {
  const pending = pendingPanoramaReset;
  if (pending?.confirming) settlePanoramaReset(pending, false);
  else pendingPanoramaReset = null;
  if (pending && !pending.confirming) {
    const dialog = getPanoramaResetDialog(button, pending.prefix);
    if (dialog) {
      if (
        button.classList.contains('ui-confirmdialog-yes') &&
        pending.form.isConnected &&
        location.href === pending.url &&
        window.navigation?.currentEntry?.key === pending.entry &&
        pending.panels.every((panel) => panel.isConnected) &&
        isPanoramaChartActive()
      ) {
        if (isPanoramaResetConfirmation(dialog)) {
          cancelPanoramaAutofill();
          pending.carry =
            pending.kind === 'multiple_detail' &&
            pauseMultipleDetailForReset(pending);
          if (!pending.carry) endMultipleSession('grid_reset');
          pending.confirming = true;
          pendingPanoramaReset = pending;
          observeConfirmedPanoramaReset(pending);
        } else stopPanoramaResetWork();
      }
      return true;
    }
  }
  if (label !== 'reset') return false;

  const form = getPanoramaAutofillForm();
  if (!form?.contains(button) || !isPanoramaChartActive()) return true;
  const { kind } = getPanoramaFormContext({ checkReadiness: false });
  if (
    kind !== 'multiple_grid' &&
    kind !== 'multiple_detail' &&
    kind !== 'provider_single' &&
    kind !== 'non_provider_single'
  )
    return true;
  const inDetails = kind === 'multiple_detail';
  const single = kind === 'provider_single' || kind === 'non_provider_single';
  const trace = chartActivity?.begin(
    single ? 'single' : 'multiple',
    kind === 'multiple_grid' ? 'grid' : 'detail'
  );
  const { step, total } = inDetails
    ? currentGridDetailStep()
    : { step: 0, total: 0 };
  const report = (result) =>
    chartActivity?.record(trace, 'multiple_form_action', {
      action: 'reset',
      result,
      step,
      total
    });
  report('selected');

  const surface = getPanoramaResetSurface(form, button);
  if (!surface) {
    // Older Multiple forms still need to release their carried reservations.
    if (!single) stopPanoramaResetWork();
    return true;
  }
  pendingPanoramaReset = {
    form,
    ...surface,
    kind,
    url: location.href,
    entry: window.navigation?.currentEntry?.key,
    position: inDetails ? `${step}-of-${total}` : '',
    detail: inDetails ? readGridDetailIdentity(form) : null,
    owner: kind !== 'multiple_grid' ? currentDoseRecoveryOwner() : null,
    report
  };
  return true;
}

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
    case '_btnReset':
    case 'Bottom_btnReset':
      return 'reset';
  }
  const label = normalizeLabelText(
    button.textContent || button.value || button.title
  );
  if (label === 'finish') return;
  if (label === 'back') return 'previous';
  return label === 'reset form' ? 'reset' : label;
}

function handleMultipleFormClick(event) {
  if (!event.isTrusted) return;
  const button = event.target?.closest?.(
    'button, a, input[type="submit"], input[type="button"], input[type="reset"], [role="button"]'
  );
  const label = button && getPanoramaMultipleAction(button);
  if (handlePanoramaResetClick(button, label)) return;
  if (!button) return;
  if (['cancel', 'close'].includes(label)) {
    endMultipleSession(`grid_${label}`);
    return;
  }
  if (['next', 'previous', 'delete', 'finish'].includes(label)) {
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
    else if (
      entry.form !== form ||
      (entry.clientCurrent && !entry.clientCurrent())
    )
      reason = 'grid_form_changed';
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
