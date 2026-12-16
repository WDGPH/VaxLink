const gridAssignments = new Map();

function isPanoramaMultipleImmunizationGridPage({ visibleOnly = false } = {}) {
  if (!isHandsFreeSupportedPage()) return false;
  const tableBody = document.querySelector(
    'tbody[id*="historicalfactoryTable:dataTable_data"]'
  );
  if (
    !tableBody ||
    (visibleOnly &&
      (!isVisible(tableBody) ||
        getComputedStyle(tableBody).visibility !== 'visible'))
  ) {
    return false;
  }
  const addRowsButton = document.querySelector(
    'button[id*="historicalfactoryTable:addButtonId:commandButtonId"]'
  );
  if (!addRowsButton) return false;
  if (visibleOnly)
    return (
      isVisible(addRowsButton) &&
      getComputedStyle(addRowsButton).visibility === 'visible'
    );
  const hasAgentField = !!document.querySelector(
    'select[id*="historicalfactoryTable:dataTable:0:immsAgentMenu:selectOneMenu_input"]'
  );
  const hasDateField = !!document.querySelector(
    'input[id*="historicalfactoryTable:dataTable:0:dateIn1:dateInput_input"]'
  );
  return hasAgentField && hasDateField;
}

function getPanoramaMultipleGridRows() {
  const body = document.querySelector(
    'tbody[id*="historicalfactoryTable:dataTable_data"]'
  );
  if (!body) return [];
  return Array.from(body.querySelectorAll('tr[data-ri]'));
}

function getPanoramaMultipleGridAgentField(rowIndex) {
  return document.querySelector(
    `select[id*="historicalfactoryTable:dataTable:${rowIndex}:immsAgentMenu:selectOneMenu_input"]`
  );
}

function getPanoramaMultipleGridAgentFocusField(rowIndex) {
  return document.querySelector(
    `input[id*="historicalfactoryTable:dataTable:${rowIndex}:immsAgentMenu:selectOneMenu_focus"]`
  );
}

function getPanoramaMultipleGridAgentLabel(rowIndex) {
  return document.querySelector(
    `label[id*="historicalfactoryTable:dataTable:${rowIndex}:immsAgentMenu:selectOneMenu_label"]`
  );
}

function getPanoramaMultipleGridDate1Field(rowIndex) {
  return document.querySelector(
    `input[id*="historicalfactoryTable:dataTable:${rowIndex}:dateIn1:dateInput_input"]`
  );
}

function panoramaGridAgentMatchesCandidate(rowIndex, candidate) {
  const field = getPanoramaMultipleGridAgentField(rowIndex);
  return (
    !!field?.value && isAgentTextAccepted(candidate, getFieldFilledText(field))
  );
}

function getPanoramaMultipleGridRowState(rowIndex) {
  const agentField = getPanoramaMultipleGridAgentField(rowIndex);
  const agentFocusField = getPanoramaMultipleGridAgentFocusField(rowIndex);
  const agentLabel = getPanoramaMultipleGridAgentLabel(rowIndex);
  const dateField = getPanoramaMultipleGridDate1Field(rowIndex);
  const labelText = agentLabel?.textContent?.trim();
  const selectText = getFieldFilledText(agentField);
  const focusText = getFieldFilledText(agentFocusField);
  return {
    agentField,
    agentFocusField,
    agentLabel,
    dateField,
    agentText: agentField
      ? agentField.value
        ? selectText
        : ''
      : labelText || focusText,
    dateText: String(dateField?.value || '').trim()
  };
}

function fillPanoramaMultipleGridAgent(rowIndex, data) {
  const agentField = getPanoramaMultipleGridAgentField(rowIndex);
  const agentFocusField = getPanoramaMultipleGridAgentFocusField(rowIndex);
  if (!agentField || !canFillPanoramaControl(agentField)) return false;
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent !== undefined)
    return !!agent && fillExactPanoramaAgentSelect(agentField, agent);
  const candidates = getPanoramaAgentCandidates(data);
  for (const candidate of candidates) {
    if (!candidate) continue;
    if (panoramaGridAgentMatchesCandidate(rowIndex, candidate)) return true;
    if (
      fillField(agentField, candidate) &&
      panoramaGridAgentMatchesCandidate(rowIndex, candidate)
    )
      return true;
    if (
      agentFocusField &&
      fillField(agentFocusField, candidate) &&
      panoramaGridAgentMatchesCandidate(rowIndex, candidate)
    ) {
      return true;
    }
  }
  return false;
}

function fillPanoramaMultipleGridDate1(rowIndex, data) {
  const dateField = getPanoramaMultipleGridDate1Field(rowIndex);
  if (!dateField || !canFillPanoramaControl(dateField)) return false;
  const administered = getPanoramaAdministeredDateTimeValues(data);
  if (!administered.date || panoramaDateTimeHasValue(dateField.value))
    return false;
  return fillPanoramaMaskedTextInput(
    dateField,
    administered.date,
    data._vaxlinkOwner?.gridAssignment
      ? () =>
          isPanoramaAutofillCurrent(data) &&
          getPanoramaMultipleGridDate1Field(rowIndex) === dateField
      : undefined,
    true
  );
}

function fillPanoramaMultipleGridRow(
  rowIndex,
  data,
  { agentOnly = false } = {}
) {
  if (!data || globalThis.VaxLinkExpiryDate.blocksChartUse(data)) return false;
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent === null) return false;
  const rowState = getPanoramaMultipleGridRowState(rowIndex);
  if (!rowState.agentText || !panoramaDateTimeHasValue(rowState.dateText))
    markPanoramaAutofillStarted(data);
  const agentChanged =
    !rowState.agentText && fillPanoramaMultipleGridAgent(rowIndex, data);
  if (agentOnly) return agentChanged;
  if (
    data._vaxlinkOwner?.lockedResumeGridTarget &&
    !isPanoramaAutofillCurrent(data)
  )
    return false;
  const current = getPanoramaMultipleGridRowState(rowIndex);
  const candidates = getPanoramaAgentCandidates(data);
  const agentMatches =
    !!current.agentText &&
    (agent
      ? panoramaSelectHasAgentCode(current.agentField, agent)
      : !candidates.length ||
        candidates.some((candidate) =>
          isAgentTextAccepted(candidate, current.agentText)
        ));
  // Panorama can populate the grid date while handling the Agent change.
  const dateChanged =
    agentMatches &&
    !panoramaDateTimeHasValue(current.dateText) &&
    !isPrimeFacesAjaxBusy() &&
    fillPanoramaMultipleGridDate1(rowIndex, data);
  return agentChanged || dateChanged;
}

function isGridAssignmentCurrent(assignment, form) {
  const { row, key, index, agentField } = assignment;
  return (
    row.isConnected &&
    form.contains(row) &&
    row.getAttribute('data-ri') === index &&
    row.getAttribute('data-rk') === key &&
    (!agentField ||
      getPanoramaMultipleGridRowState(index).agentField === agentField)
  );
}

function readGridRemovalControls(row, index) {
  const { agentField, agentLabel, dateField } =
    getPanoramaMultipleGridRowState(index);
  if (
    !agentField?.isConnected ||
    !agentLabel?.isConnected ||
    !dateField?.isConnected ||
    !row.contains(agentField) ||
    !row.contains(agentLabel)
  )
    return null;
  const dates = [
    ...row.querySelectorAll('input[id*="dateIn"][id$="dateInput_input"]')
  ];
  return dates.includes(dateField)
    ? { agentField, agentLabel, dateField, dates }
    : null;
}

function assignTrayVaccineToGrid(data) {
  const candidates = getPanoramaAgentCandidates(data);
  if (!candidates.length) return null;
  const { _vaxlinkOwner: owner } = data;
  const [row] = availablePanoramaGridRows();
  if (!row) return null;
  const index = row.getAttribute('data-ri');
  const key = row.getAttribute('data-rk');
  const initial = getPanoramaMultipleGridRowState(index);
  const assignment = { row, index, key, agentField: initial.agentField };
  const before = readGridRemovalControls(row, index);
  const wasBlank =
    before &&
    !before.agentField.value &&
    before.dates.every(({ value }) => !panoramaDateTimeHasValue(value));
  owner.gridAssignment = assignment;
  preserveExistingPanoramaNotes(owner);
  fillPanoramaMultipleGridRow(index, data, { agentOnly: true });
  if (!isPanoramaAutofillCurrent(data)) return null;
  const state = getPanoramaMultipleGridRowState(index);
  const agent = getAuthoritativePanoramaAgent(data);
  if (
    agent === null ||
    (agent
      ? !panoramaSelectHasAgentCode(state.agentField, agent)
      : !candidates.some((candidate) =>
          isAgentTextAccepted(candidate, state.agentText)
        ))
  )
    return null;
  assignment.agent = panoramaAgentIdentity(state.agentText);
  assignment.requestDate = adminDateAutofillEnabled;
  assignment.expectedDate = assignment.requestDate
    ? initial.dateText && panoramaDateTimeHasValue(initial.dateText)
      ? initial.dateText
      : getPanoramaAdministeredDateTimeValues(data).date
    : '';
  if (wasBlank) assignment.before = before;
  return assignment;
}

function isCompleteGridDate(value) {
  const parts = /^(\d{4})([-/])(\d{2})\2(\d{2})$/.exec(value);
  return !!(
    parts &&
    globalThis.VaxLinkExpiryDate.parseDateToLocal(
      `${parts[1]}-${parts[3]}-${parts[4]}`
    )
  );
}

async function verifyTrayGridAssignment(assignment, data) {
  const { row, index, expectedDate, requestDate } = assignment;
  const owner = data._vaxlinkOwner;
  const hasAssignedAgent = ({ agentField, agentText }) =>
    agentField === assignment.agentField &&
    panoramaAgentIdentity(agentText) === assignment.agent;
  let didWait = false;
  let dateAttempted = false;
  // An Agent change can redraw Date asynchronously. Wait on the original
  // row and Agent, then write the current Date control at most once.
  for (let attempt = 0; attempt <= 12; attempt += 1) {
    if (!isPanoramaAutofillCurrent(data)) return 'row_changed';
    const state = getPanoramaMultipleGridRowState(index);
    if (!hasAssignedAgent(state)) return 'row_changed';
    const { dateField, dateText } = state;
    const validDate = isCompleteGridDate(dateText);
    if (!isPrimeFacesAjaxBusy()) {
      if (!requestDate || (validDate && sameGridDate(expectedDate, dateText))) {
        if (getPanoramaNotesFieldToFill(data)) {
          if (
            didWait &&
            owner.scannerRoute &&
            !(await checkPanoramaScannerRoute({
              scannerRoute: owner.scannerRoute
            }))
          )
            return 'route_changed';
          if (!isPanoramaAutofillCurrent(data)) return 'row_changed';
          const current = getPanoramaMultipleGridRowState(index);
          if (!hasAssignedAgent(current)) return 'row_changed';
          if (
            isPrimeFacesAjaxBusy() ||
            current.dateField !== dateField ||
            current.dateText !== dateText
          )
            continue;
          if (runPanoramaAutofill(data, () => fillPanoramaNotes(data))) {
            if (!isPanoramaAutofillCurrent(data)) return 'row_changed';
            const after = getPanoramaMultipleGridRowState(index);
            if (!hasAssignedAgent(after)) return 'row_changed';
            if (after.dateText !== dateText || isPrimeFacesAjaxBusy()) continue;
          }
        }
        assignment.date = validDate ? dateText : '';
        const controls =
          assignment.before && readGridRemovalControls(row, index);
        if (controls && sameGridRemovalControls(controls, assignment.before))
          assignment.removal = {
            ...controls,
            value: controls.agentField.value,
            label: controls.agentLabel.textContent
          };
        return 'verified';
      }
      if (validDate) return 'date_missing';
      if (
        !dateAttempted &&
        dateField?.isConnected &&
        row.contains(dateField) &&
        canFillPanoramaControl(dateField) &&
        !panoramaDateTimeHasValue(dateText)
      ) {
        if (
          didWait &&
          owner.scannerRoute &&
          !(await checkPanoramaScannerRoute({
            scannerRoute: owner.scannerRoute
          }))
        )
          return 'route_changed';
        if (!isPanoramaAutofillCurrent(data)) return 'row_changed';
        const current = getPanoramaMultipleGridRowState(index);
        if (
          current.dateField === dateField &&
          !isPrimeFacesAjaxBusy() &&
          hasAssignedAgent(current) &&
          !panoramaDateTimeHasValue(current.dateText)
        ) {
          dateAttempted = true;
          preserveExistingPanoramaNotes(owner);
          runPanoramaAutofill(data, () =>
            fillPanoramaMultipleGridDate1(index, data)
          );
        }
      }
    }
    if (attempt < 12) await new Promise((resolve) => setTimeout(resolve, 150));
    didWait = true;
  }
  return 'date_missing';
}

async function readGridAssignmentRoute() {
  try {
    const reply = await chrome.runtime.sendMessage({
      action: 'checkScannerChart'
    });
    return reply?.success ? reply.scannerRoute : null;
  } catch (_) {
    return null;
  }
}

function rememberGridAssignment(assignment, dose, record, source) {
  const { owner } = dose;
  const trace = owner.activity;
  const expiryNoticeShown = assignment.scanNotice === 'expiring';
  const log = (result, step = 0, expiryNoticeShown = false) =>
    chartActivity?.record(trace, 'grid_handoff', {
      ...(globalThis.VaxLinkRecentActivity?.validScanKey?.(record.id) && {
        scanKey: record.id
      }),
      row: Number(assignment.index) + 1,
      ...(expiryNoticeShown && { expiryNoticeShown: true }),
      step,
      result
    });
  if (
    !assignment.date ||
    autofillSettings[GRID_DETAIL_AUTOFILL_KEY] === false
  ) {
    log(
      assignment.date
        ? 'detail_disabled'
        : assignment.requestDate === false
          ? 'date_disabled'
          : 'date_missing',
      0,
      expiryNoticeShown
    );
    return false;
  }
  log('assigned', 0, expiryNoticeShown);
  const route = owner.scannerRoute
    ? Promise.resolve({
        epoch: owner.scannerRoute.epoch,
        generation: owner.scannerRoute.generation
      })
    : readGridAssignmentRoute();
  const prior = gridAssignments.get(assignment.index);
  if (prior) {
    gridAssignments.delete(assignment.index);
    void releaseGridAssignment(prior, 'superseded');
  }
  const entry = {
    ...assignment,
    clientCurrent: owner.lockedResumeGridTarget?.clientCurrent,
    trace,
    log,
    form: owner.form,
    url: owner.url,
    route,
    dose,
    lot: record.lot,
    source
  };
  gridAssignments.set(entry.index, entry);
  repeatedGridConfirmation = null;
  // A verified Agent/date assignment is not a product write. Keep its
  // reservation separate from the grid owner as the form changes to details.
  owner.trayDose = null;
  void route.then((active) => {
    if (gridAssignments.get(entry.index) !== entry) return;
    if (active) entry.activeRoute = active;
    else {
      gridAssignments.delete(entry.index);
      repeatedGridConfirmation = null;
      void releaseGridAssignment(entry, 'route_changed');
    }
    updateRepeatedGridNotice?.();
  });
  return true;
}

async function releaseGridAssignment(
  entry,
  reason = 'context_changed',
  step = 0
) {
  entry.log(reason, step);
  const reserved = entry.dose.reserved;
  const released = await stopTrayDose(entry.dose.owner, true, entry.dose);
  if (reserved)
    entry.log(released ? 'reservation_released' : 'release_unconfirmed', step);
  return released;
}

function visiblePopulatedGridRows() {
  return getPanoramaMultipleGridRows()
    .filter(isVisible)
    .flatMap((row) => {
      const index = row.getAttribute('data-ri');
      const { agentText, dateText } = getPanoramaMultipleGridRowState(index);
      const agent = panoramaAgentIdentity(agentText);
      return agent
        ? [
            {
              row,
              index,
              key: row.getAttribute('data-rk'),
              agent,
              date: dateText
            }
          ]
        : [];
    });
}

function sameGridAssignment(left, right) {
  return (
    right &&
    left.row === right.row &&
    left.index === right.index &&
    left.key === right.key &&
    left.agent === right.agent &&
    left.date === right.date
  );
}
