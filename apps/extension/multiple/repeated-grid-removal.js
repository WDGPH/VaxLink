function isRepeatedGridCurrent(form, url) {
  return (
    isPanoramaChartActive() &&
    location.href === url &&
    form === getPanoramaAutofillForm() &&
    getPanoramaFormContext({ checkReadiness: false }).kind === 'multiple_grid'
  );
}

function sameGridRemovalControls(current, original) {
  return (
    current?.agentField === original.agentField &&
    current.agentLabel === original.agentLabel &&
    current.dateField === original.dateField &&
    current.dates.length === original.dates.length &&
    current.dates.every((date, index) => date === original.dates[index])
  );
}

function otherGridDatesAreBlank({ dates, dateField }) {
  return dates.every(
    (date) => date === dateField || !panoramaDateTimeHasValue(date.value)
  );
}

function unchangedGridRemovalControls(entry) {
  const original = entry.removal;
  const current = readGridRemovalControls(entry.row, entry.index);
  return (
    sameGridRemovalControls(current, original) &&
    current.agentField.value === original.value &&
    current.agentLabel.textContent === original.label &&
    current.dateField.value.trim() === entry.date &&
    otherGridDatesAreBlank(current)
  );
}

function canClearGridAssignment(entry, form) {
  const { dose, removal, row } = entry;
  const { record } = dose;
  return (
    entry.activeRoute &&
    removal &&
    entry.form === form &&
    entry.url === location.href &&
    isGridAssignmentCurrent(entry, form) &&
    isVisible(row) &&
    getPanoramaMultipleGridRows().includes(row) &&
    gridAssignments.get(entry.index) === entry &&
    dose.reserved &&
    activeTrayReservations.has(dose.token) &&
    record?.id === dose.recordId &&
    record.dose_tracking === 'single_use' &&
    (record.remaining_doses == null || record.remaining_doses === 1) &&
    (record.total_doses == null || record.total_doses === 1) &&
    typeof record.lot === 'string' &&
    record.lot.trim() &&
    unchangedGridRemovalControls(entry) &&
    canFillPanoramaControl(removal.agentField) &&
    !removal.agentField.matches?.(':disabled') &&
    [...removal.agentField.options].filter(
      (option) => !option.disabled && option.value === ''
    ).length === 1
  );
}

function clearAssignedGridDate(field, current) {
  if (!current(false)) return;
  assertPanoramaAutofillWrite();
  field.focus();
  if (!current(false)) return;
  assertPanoramaAutofillWrite();
  field.value = '';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  if (!current(true)) return;
  assertPanoramaAutofillWrite();
  field.dispatchEvent(new Event('change', { bubbles: true }));
  if (current(true)) field.blur();
}

async function removeRepeatedGridAssignment(
  entry,
  data,
  current,
  beforeClear,
  quiet
) {
  const { activeRoute: route, dose, form, index, row } = entry;
  const owner = data._vaxlinkOwner;
  const currentRow = () =>
    current() &&
    gridAssignments.get(index) === entry &&
    isGridAssignmentCurrent(entry, form) &&
    getPanoramaMultipleGridRows().includes(row) &&
    isVisible(row);
  const blankAgent = () => {
    const controls = readGridRemovalControls(row, index);
    return sameGridRemovalControls(controls, entry.removal) &&
      controls.agentField.value === '' &&
      controls.agentField.options[controls.agentField.selectedIndex]?.value ===
        '' &&
      controls.agentLabel.textContent.trim() ===
        getFieldFilledText(controls.agentField) &&
      otherGridDatesAreBlank(controls)
      ? controls
      : null;
  };
  const cleared = () => {
    const controls = blankAgent();
    return controls && !panoramaDateTimeHasValue(controls.dateField.value);
  };
  owner.gridAssignment = entry;
  owner.writeAttempted = false;
  try {
    if (!(await ensureSkippedDoseWorkerSupport(route, currentRow)))
      return false;
    if (
      !currentRow() ||
      isPrimeFacesAjaxBusy() ||
      !beforeClear() ||
      !canClearGridAssignment(entry, form)
    )
      return;

    const { agentField, agentLabel, dateField } = entry.removal;
    const sameAgentControls = () => {
      const current = readGridRemovalControls(row, index);
      return (
        currentRow() &&
        sameGridRemovalControls(current, entry.removal) &&
        document.getElementById(agentField.id.replace(/_input$/, '_label')) ===
          agentLabel
      );
    };
    const readConsentArea = () =>
      form.querySelector?.('[id$=":immsDetailsRecordConsent"]');
    const previousConsentArea = readConsentArea();
    if (
      !runPanoramaAutofill(data, () =>
        clearPanoramaSelection(agentField, false, sameAgentControls)
      )
    )
      return;

    // Give Panorama time to clear the dates. If it leaves the original Date 1
    // intact, the row action can clear that field once after checking it again.
    const dateCurrent = (expectBlank) =>
      currentRow() &&
      !isPrimeFacesAjaxBusy() &&
      blankAgent() &&
      canFillPanoramaControl(dateField) &&
      !dateField.readOnly &&
      (expectBlank
        ? !panoramaDateTimeHasValue(dateField.value)
        : dateField.value.trim() === entry.date);
    let blank = false;
    let clearedDate = false;
    for (let attempt = 0; attempt < 16; attempt++) {
      await new Promise((resolve) => setTimeout(resolve, 125));
      if (!currentRow()) return;
      const empty = !isPrimeFacesAjaxBusy() && cleared();
      if (empty && blank) break;
      blank = empty;
      if (attempt === 15) return;
      // The Agent response replaces the grid's consent area. Let that
      // replacement end the wait early if Panorama leaves Date 1 intact.
      const consentArea = readConsentArea();
      const agentResponseObserved =
        previousConsentArea?.isConnected === false &&
        consentArea?.id === previousConsentArea.id;
      if (
        (agentResponseObserved || attempt >= 5) &&
        !blank &&
        !clearedDate &&
        dateCurrent(false)
      ) {
        clearedDate = true;
        runPanoramaAutofill(data, () =>
          clearAssignedGridDate(dateField, dateCurrent)
        );
      }
    }
    entry.log('skipped');
    const released = await stopTrayDose(dose.owner, true, dose, true);
    entry.log(released ? 'reservation_released' : 'release_unconfirmed');
    if (!released) return;
    if (!(await checkPanoramaScannerRoute({ scannerRoute: route }))) {
      entry.log('route_changed');
      return;
    }
    if (!currentRow() || isPrimeFacesAjaxBusy() || !cleared()) {
      entry.log('row_changed');
      return;
    }
    return await handleUnusedSkippedDose(
      dose.record,
      true,
      dose.token,
      undefined,
      { quiet, archiveSource: 'grid', gridRow: Number(index) + 1 }
    );
  } catch (_) {
    // A Panorama change handler can replace the form during the write.
  } finally {
    if (owner.writeAttempted && gridAssignments.get(index) === entry) {
      gridAssignments.delete(index);
      if (!dose.stopping) void releaseGridAssignment(entry, 'row_changed');
    }
  }
}
