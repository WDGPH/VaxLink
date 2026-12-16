const repeatedGridStyles = `
  .vl-repeated-lot { margin-top: 8px; }
  .vl-repeated-lot .vl-toast-actions {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 148px), 1fr));
    margin-top: 4px;
  }
  .vl-repeated-lot .vl-toast-action {
    min-width: 0;
    padding-inline: 5px;
    overflow-wrap: anywhere;
  }
`;

let repeatedGridConfirmation = null;
let repeatedGridCorrection = false;
let updateRepeatedGridNotice;

function gridHasRepeatedAgents(rows) {
  return new Set(rows.map(({ agent }) => agent)).size < rows.length;
}

function snapshotGridConfirmation(form, rows) {
  return {
    form,
    url: location.href,
    rows,
    gridRows: getPanoramaMultipleGridRows()
      .filter(isVisible)
      .map((row) => ({
        row,
        index: row.getAttribute('data-ri'),
        key: row.getAttribute('data-rk')
      })),
    dates: [
      ...document.querySelectorAll(
        'tbody[id*="historicalfactoryTable:dataTable_data"] input[id*="dateIn"][id$="dateInput_input"]'
      )
    ].map((field) => ({
      field,
      // Blurring a cleared Panorama date can remove its empty input mask
      // between pointerdown and click. Keep partial and entered dates exact.
      value: field.value === '____/__/__' ? '' : field.value
    })),
    assignments: [...gridAssignments.values()]
  };
}

function matchesGridConfirmation(confirmation, current) {
  return (
    confirmation &&
    current &&
    confirmation.form === current.form &&
    confirmation.url === current.url &&
    current.rows.length === confirmation.rows.length &&
    current.gridRows.length === confirmation.gridRows.length &&
    current.gridRows.every((row, i) =>
      sameGridAssignment(row, confirmation.gridRows[i])
    ) &&
    current.dates.length === confirmation.dates.length &&
    current.dates.every(
      ({ field, value }, i) =>
        field === confirmation.dates[i].field &&
        value === confirmation.dates[i].value
    ) &&
    current.assignments.length === confirmation.assignments.length &&
    current.assignments.every(
      (entry, i) => entry === confirmation.assignments[i]
    ) &&
    current.rows.every((row, index) =>
      sameGridAssignment(row, confirmation.rows[index])
    )
  );
}

function repeatedGridChoices(form, rows) {
  if (
    !form ||
    activeWorkflowMode !== 'immunization' ||
    panoramaEntryBlockReason()
  )
    return [];
  const groups = new Map();
  for (const row of rows) {
    const entry = gridAssignments.get(row.index);
    if (
      !entry ||
      !sameGridAssignment(row, entry) ||
      !canClearGridAssignment(entry, form)
    )
      continue;
    if (!groups.has(row.agent)) groups.set(row.agent, []);
    groups.get(row.agent).push(entry);
  }
  return [...groups.values()].filter(
    (entries) =>
      entries.length > 1 &&
      new Set(entries.map(({ dose }) => dose.recordId)).size === entries.length
  );
}

async function keepRepeatedGridAssignment(keep, group, snapshot) {
  const { form, url } = snapshot;
  const targets = group.filter((entry) => entry !== keep);
  const trace = chartActivity?.begin('multiple', 'grid');
  const report = (result) =>
    chartActivity?.record(trace, 'grid_keep_choice', {
      row: Number(keep.index) + 1,
      alternatives: targets.length,
      result
    });
  report('selected');
  repeatedGridCorrection = true;
  for (const entry of targets) entry.removing = true;
  updateRepeatedGridNotice?.();
  if (hudInitialized) updateHudState();

  const data = beginPanoramaAutofill({}, true, { automatic: true });
  const sameChart = () => isRepeatedGridCurrent(form, url);
  const current = () =>
    sameChart() &&
    isPanoramaAutofillCurrent(data) &&
    canClearGridAssignment(keep, form);
  let removed = 0;
  try {
    for (const entry of targets) {
      const beforeClear = () =>
        targets
          .slice(removed)
          .every((target) => canClearGridAssignment(target, form)) &&
        (removed > 0 ||
          matchesGridConfirmation(
            snapshot,
            snapshotGridConfirmation(form, visiblePopulatedGridRows())
          ));
      const outcome = await removeRepeatedGridAssignment(
        entry,
        data,
        current,
        beforeClear,
        targets.length > 1
      );
      if (outcome !== true) {
        if (outcome !== false && sameChart())
          showVaxlinkToast({
            _entryWarning: `Check the Agent and dates on row ${Number(entry.index) + 1} before continuing. Check the Immunization tray and Recent Scans.`
          });
        return;
      }
      removed += 1;
    }
  } finally {
    report(removed === targets.length ? 'completed' : 'interrupted');
    repeatedGridCorrection = false;
    for (const entry of targets) entry.removing = false;
    updateRepeatedGridNotice?.();
    if (hudInitialized) updateHudState();
  }
}

function watchRepeatedGridAgents() {
  if (!document.body) return;
  let shownChoices = [];
  let shownSnapshot;
  let dismissedSnapshot;
  const update = () => {
    const inGrid =
      isPanoramaMultipleImmunizationGridPage({ visibleOnly: true }) &&
      getPanoramaFormContext({ checkReadiness: false }).kind ===
        'multiple_grid';
    const form = inGrid ? getPanoramaAutofillForm() : null;
    const rows = inGrid ? visiblePopulatedGridRows() : [];
    const snapshot = gridHasRepeatedAgents(rows)
      ? snapshotGridConfirmation(form, rows)
      : null;
    if (repeatedGridCorrection && form) {
      if (shownSnapshot !== null) toastRepeatedAgentSlot?.replaceChildren();
      shownSnapshot = null;
      shownChoices = [];
      return;
    }
    if (
      repeatedGridConfirmation &&
      !matchesGridConfirmation(repeatedGridConfirmation, snapshot)
    )
      repeatedGridConfirmation = null;
    if (
      dismissedSnapshot &&
      !matchesGridConfirmation(dismissedSnapshot, snapshot)
    )
      dismissedSnapshot = null;
    if (
      repeatedGridConfirmation ||
      dismissedSnapshot ||
      !snapshot ||
      panoramaEntryBlockReason() === MULTIPLE_INSTALLATIONS_WARNING
    ) {
      toastRepeatedAgentSlot?.replaceChildren();
      shownChoices = [];
      shownSnapshot = undefined;
      return;
    }
    ensureToastHost();
    const groups = repeatedGridChoices(form, rows);
    const choices = groups.flat();
    if (
      toastRepeatedAgentSlot.firstElementChild &&
      shownSnapshot?.form === form &&
      shownSnapshot.url === snapshot.url &&
      choices.length === shownChoices.length &&
      choices.every((entry, i) => entry === shownChoices[i])
    ) {
      // Keep the buttons in place when the same choices are still valid.
      // Replacing them between pointerdown and pointerup loses the click.
      shownSnapshot = snapshot;
      return;
    }
    shownChoices = choices;
    shownSnapshot = snapshot;
    const rowChoices = groups
      .map((group, index) => {
        const first = group[0];
        const sameLot = group.every(({ lot }) => lot === first.lot);
        const label = escapeToastHtml(first.removal.label);
        const lot = sameLot ? ` · Lot ${escapeToastHtml(first.lot)}` : '';
        return `<div class="vl-repeated-lot" role="group" aria-labelledby="vl-repeat-${index}">
          <div class="vl-toast-detail" id="vl-repeat-${index}">${label}${lot}</div>
          <div class="vl-toast-actions">${group.map((entry) => `<button class="vl-toast-action" type="button" data-keep-repeated-grid="${Number(entry.index)}">Keep row ${Number(entry.index) + 1}${sameLot ? '' : ` · Lot ${escapeToastHtml(entry.lot)}`}</button>`).join('')}</div>
        </div>`;
      })
      .join('');
    toastRepeatedAgentSlot.innerHTML = `<div class="vl-toast info persistent show" role="status" data-vl-notice="repeated_agent">
        <div class="vl-toast-title">Repeated Agent</div>
        <div class="vl-toast-detail">${choices.length ? 'Choose a row to keep. Other listed scans for that Agent move to Recent Scans.' : 'Check the rows with the same Agent before entering details.'}</div>
        ${rowChoices}
        <div class="vl-toast-actions">
          <button class="vl-toast-action secondary" type="button" data-dismiss-repeated-grid>Keep all rows</button>
        </div>
        ${toastCloseButton}
      </div>`;
    const current = () =>
      !repeatedGridCorrection &&
      shownChoices === choices &&
      isRepeatedGridCurrent(form, snapshot.url) &&
      matchesGridConfirmation(
        shownSnapshot,
        snapshotGridConfirmation(form, visiblePopulatedGridRows())
      );
    bindToastClose(toastRepeatedAgentSlot, (event) => {
      if (!event.isTrusted || !current()) return;
      dismissedSnapshot = shownSnapshot;
      update();
    });
    toastRepeatedAgentSlot
      .querySelector('[data-dismiss-repeated-grid]')
      .addEventListener('click', (event) => {
        if (!event.isTrusted || !current()) return;
        repeatedGridConfirmation = shownSnapshot;
        const trace = chartActivity?.begin('multiple', 'grid');
        chartActivity?.record(trace, 'grid_click', {
          result: 'repeat_agents_dismissed'
        });
        update();
      });
    for (const group of groups) {
      for (const keep of group) {
        toastRepeatedAgentSlot
          .querySelector(`[data-keep-repeated-grid="${Number(keep.index)}"]`)
          .addEventListener('click', (event) => {
            if (!event.isTrusted) return;
            if (
              current() &&
              group.every((entry) => canClearGridAssignment(entry, form))
            ) {
              void keepRepeatedGridAssignment(keep, group, shownSnapshot);
              return;
            }
            const trace = chartActivity?.begin('multiple', 'grid');
            chartActivity?.record(trace, 'grid_keep_choice', {
              row: Number(keep.index) + 1,
              alternatives: group.length - 1,
              result: 'stale_choice'
            });
            if (
              !repeatedGridCorrection &&
              isRepeatedGridCurrent(form, snapshot.url)
            ) {
              update();
              showVaxlinkToast({
                _entryWarning:
                  'The grid changed. Check the repeated Agent rows before choosing which scan to keep.'
              });
            }
          });
      }
    }
  };
  updateRepeatedGridNotice = update;
  for (const type of ['input', 'change'])
    document.addEventListener(type, update, true);
  new MutationObserver(update).observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: [
      'class',
      'style',
      'value',
      'data-ri',
      'data-rk',
      CHART_INSTALLATIONS_ATTRIBUTE
    ]
  });
  update();
}
