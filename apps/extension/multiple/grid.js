const gridAssignments = new Map();
const gridExpiryNotices = new Map();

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
  const labelText = normalizeForMatch(agentLabel?.textContent || '');
  const selectText = normalizeForMatch(getFieldFilledText(agentField));
  const focusText = normalizeForMatch(getFieldFilledText(agentFocusField));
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
    data._vaxlinkOwner?.lockedResumeGridTarget
      ? () => isPanoramaAutofillCurrent(data)
      : undefined,
    true
  );
}

function fillPanoramaMultipleGridRow(rowIndex, data) {
  if (!data || globalThis.VaxLinkExpiryDate.blocksChartUse(data)) return false;
  const rowState = getPanoramaMultipleGridRowState(rowIndex);
  if (!rowState.agentText || !panoramaDateTimeHasValue(rowState.dateText))
    markPanoramaAutofillStarted(data);
  const agentChanged =
    !rowState.agentText && fillPanoramaMultipleGridAgent(rowIndex, data);
  if (
    data._vaxlinkOwner?.lockedResumeGridTarget &&
    !isPanoramaAutofillCurrent(data)
  )
    return false;
  const current = getPanoramaMultipleGridRowState(rowIndex);
  const candidates = getPanoramaAgentCandidates(data);
  const agentMatches =
    !!current.agentText &&
    (!candidates.length ||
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
  const { row, key, index } = assignment;
  return (
    row.isConnected &&
    form.contains(row) &&
    row.getAttribute('data-ri') === index &&
    row.getAttribute('data-rk') === key
  );
}

function gridExpiryNoticeCell(row, index) {
  const cell = getPanoramaMultipleGridAgentField(index)?.closest('td');
  return cell && row.contains(cell) ? cell : null;
}

function showGridExpiryNotice(assignment, data) {
  const { row, index } = assignment;
  gridExpiryNotices.get(row)?.notice.remove();
  gridExpiryNotices.delete(row);
  const { flag, daysRemaining } =
    VaxLinkExpiryDate.getVaccineExpiryStatus(data);
  if (flag !== 'expiring_soon') return false;
  const cell = gridExpiryNoticeCell(row, index);
  if (!cell) return false;

  const notice = document.createElement('span');
  notice.dataset.vlGridExpiry = '';
  notice.setAttribute('role', 'status');
  notice.textContent =
    daysRemaining === 0
      ? 'Expires today'
      : `Expires in ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'}`;
  Object.assign(notice.style, {
    display: 'block',
    color: '#92400e',
    backgroundColor: '#fffbeb',
    borderRadius: '3px',
    padding: '2px 5px',
    marginTop: '3px',
    width: 'fit-content',
    fontWeight: '700'
  });
  cell.append(notice);
  gridExpiryNotices.set(row, { assignment, notice });
  logAnalyticsEvent('expiry_notice_shown', { workflow: 'multiple' });
  return true;
}

function syncGridExpiryNotices(rows) {
  for (const [row, { assignment, notice }] of gridExpiryNotices) {
    const current = rows.find((entry) => entry.row === row);
    const cell =
      current &&
      current.index === assignment.index &&
      current.key === assignment.key &&
      current.agent === assignment.agent &&
      gridExpiryNoticeCell(row, current.index);
    if (!cell) {
      gridExpiryNotices.delete(row);
      notice.remove();
    } else if (notice.parentElement !== cell) {
      cell.append(notice);
    }
  }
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
  const assignment = { row, index, key };
  const before = readGridRemovalControls(row, index);
  const wasBlank =
    before &&
    !before.agentField.value &&
    before.dates.every(({ value }) => !panoramaDateTimeHasValue(value));
  owner.gridAssignment = assignment;
  fillPanoramaMultipleGridRow(index, data);
  if (!isPanoramaAutofillCurrent(data)) return null;
  const { agentText, dateText } = getPanoramaMultipleGridRowState(index);
  if (
    !candidates.some((candidate) => isAgentTextAccepted(candidate, agentText))
  )
    return null;
  assignment.agent = panoramaAgentIdentity(agentText);
  assignment.date = dateText;
  assignment.expiryNoticeShown = showGridExpiryNotice(assignment, data);
  if (wasBlank) {
    const controls = readGridRemovalControls(row, index);
    if (sameGridRemovalControls(controls, before))
      assignment.removal = {
        ...controls,
        value: controls.agentField.value,
        label: controls.agentLabel.textContent
      };
  }
  return assignment;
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
  const trace = chartActivity?.begin('multiple', 'grid');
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
      !assignment.date ? 'date_missing' : 'detail_disabled',
      0,
      assignment.expiryNoticeShown
    );
    return false;
  }
  log('assigned', 0, assignment.expiryNoticeShown);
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
