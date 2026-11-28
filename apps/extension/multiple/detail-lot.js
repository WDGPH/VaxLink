let pausedGridDetailChart = null;

function showCarryProblem(
  message,
  clearLot,
  { deleteDetail, retryLot, lotProblem, owner, row, deleteAllowed } = {}
) {
  if (toastRoutineSlot?.querySelector('[data-grid-added]')) {
    clearTimeout(toastDismissTimer);
    toastDismissTimer = null;
    toastRoutineSlot.innerHTML = '';
  }
  showVaxlinkToast({
    _entryWarning: message,
    _carrySupport: true,
    _detailLotProblem: lotProblem,
    _detailLotActions: {
      clearLot,
      retryLot,
      deleteDetail,
      owner,
      row,
      deleteAllowed
    }
  });
}

function clearCarryProblem() {
  pausedGridDetailChart = null;
  clearPreviousDetailLotNotice();
  if (toastCarrySlot) toastCarrySlot.innerHTML = '';
}

const DIFFERENT_GRID_DETAIL_LOT =
  'Panorama selected a different lot. Check Vaccine Details. If the scanned lot is unavailable, choose Delete in Panorama to skip this immunization.';

function getNativeDetailDelete(form) {
  const buttons = [
    ...form.querySelectorAll(
      'button[id$=":_btnRemoveNext"], button[id$=":Bottom_btnRemoveNext"]'
    )
  ];
  if (new Set(buttons.map(({ id }) => id)).size !== buttons.length) return;
  return buttons
    .reverse()
    .find(
      (button) =>
        button.isConnected &&
        button.form === form &&
        !button.disabled &&
        !button.matches(':disabled') &&
        isVisible(button) &&
        getComputedStyle(button).visibility === 'visible'
    );
}

function readDetailLotNoticeContext() {
  const form = getPanoramaAutofillForm();
  const { step, total } = currentGridDetailStep();
  if (!form?.isConnected || !step || step > total) return;
  const { agent, date } = readGridDetailIdentity(form);
  return {
    form,
    step,
    total,
    position: `${step}-of-${total}`,
    url: location.href,
    generation: panoramaContextGeneration,
    session: activeMultipleSession,
    navigation: activeMultipleSession?.navigation,
    agent,
    date,
    controls: readDetailLotNoticeControls(form)
  };
}

function readDetailLotNoticeControls(form) {
  const widget = getPanoramaLotWidget(form);
  return {
    button: getNativeDetailDelete(form),
    surface: widget?.select || widget?.root,
    label: widget?.label,
    value: widget?.select?.value,
    lot: getPanoramaDisplayedLot(widget)
  };
}

function sameDetailLotNoticeControls(left, right) {
  return (
    left.button === right.button &&
    left.surface === right.surface &&
    left.label === right.label &&
    left.value === right.value &&
    left.lot === right.lot
  );
}

function sameDetailLotNoticePosition({ form, position, url }) {
  return (
    location.href === url &&
    getPanoramaAutofillForm() === form &&
    getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) === position
  );
}

function sameDetailLotNoticeContext(detail, owner) {
  const { form, session, navigation, generation, agent, date } = detail;
  if (
    panoramaContextGeneration !== generation ||
    panoramaEntryBlockReason() ||
    !isPanoramaChartActive() ||
    activeMultipleSession !== session ||
    session?.navigation !== navigation ||
    session?.work?.stage === 'clear' ||
    (navigation && !navigation.resolved) ||
    (owner && panoramaAutofillOwner !== owner)
  )
    return false;
  const current = readGridDetailIdentity(form);
  return current.agent === agent && sameGridDate(current.date, date);
}

function createDetailLotDelete(
  { owner, row } = {},
  detail = readDetailLotNoticeContext()
) {
  const entry = row?.entry;
  if (!detail || (!owner && !entry)) return;
  const { form, step, total, position, agent, date, url, session, controls } =
    detail;
  const { button } = controls;
  if (
    !button ||
    !controls.surface ||
    !agent ||
    !date ||
    (owner &&
      (owner.form !== form ||
        owner.step !== position ||
        owner.url !== url ||
        owner.detailAgent !== panoramaAgentIdentity(agent)))
  )
    return;
  const trace =
    owner?.activity ??
    entry?.trace ??
    session?.trace ??
    chartActivity?.begin('multiple', 'detail');
  const current = () => {
    const context = getPanoramaFormContext();
    if (
      !sameDetailLotNoticePosition(detail) ||
      !sameDetailLotNoticeContext(detail, owner) ||
      context.kind !== 'multiple_detail' ||
      !context.ready ||
      isPrimeFacesAjaxBusy() ||
      !sameDetailLotNoticeControls(controls, readDetailLotNoticeControls(form))
    )
      return false;
    if (!entry) return true;
    const match = matchMultipleDetail(
      session,
      readMultipleDetailEvidence(form, step, total)
    );
    return (
      row.entry === entry &&
      match.candidate === row &&
      match.uniqueExactIdentity
    );
  };
  return async () => {
    const report = (result) => {
      chartActivity?.record(trace, 'detail_notice_action', {
        action: 'delete',
        result,
        step,
        total
      });
      return result === 'submitted';
    };
    report('selected');
    const route =
      current() &&
      (await (entry?.route ||
        owner?.scannerRoute ||
        readGridAssignmentRoute()));
    if (
      !route ||
      !(await checkPanoramaScannerRoute({ scannerRoute: route })) ||
      !current()
    )
      return report('unavailable');
    // A script click cannot arm the trusted native listener. Use the same
    // navigation marker, then let Panorama run its own Delete handler.
    if (session && !markGridDetailNavigation(button, 'delete'))
      return report('unavailable');
    try {
      button.click();
    } catch (_) {
      return report('unavailable');
    }
    return report('submitted');
  };
}

function hasDifferentGridDetailLot(entry) {
  const lot = getPanoramaDisplayedLot(getPanoramaLotWidget());
  if (!lot) return false;
  const intended = normalizePanoramaLotToken(entry.lot);
  const displayed = normalizePanoramaLotToken(
    getPanoramaManufacturerLotText(lot, getPanoramaFundedRadioValue())
  );
  return !intended || displayed !== intended;
}

function getClearableGridLot(form) {
  const widget = getPanoramaLotWidget(form);
  const field = widget?.select;
  const surface = widget?.root || field;
  if (
    !field?.isConnected ||
    !canFillPanoramaControl(field) ||
    field.matches?.(':disabled') ||
    widget.root?.getAttribute('aria-disabled') === 'true' ||
    widget.root?.classList.contains('ui-state-disabled') ||
    !surface?.getBoundingClientRect ||
    !isVisible(surface) ||
    getComputedStyle(surface).visibility !== 'visible'
  )
    return null;
  const text = readAgreedNativeLot(widget);
  return text ? { field, label: widget.label, value: field.value, text } : null;
}

function allowsGridDetailLotRetry(selection, lot) {
  return (
    selection &&
    panoramaLotSelectOptions(selection.field).some(
      (option) =>
        !option.disabled &&
        !option.matches?.(':disabled') &&
        panoramaLotLabelMatches(option.text, lot)
    )
  );
}

function getGridDefaultLotOption(field) {
  const options = panoramaLotSelectOptions(field).filter((option) =>
    getPanoramaNonemptyLotLabel(option.text)
  );
  const [option] = options;
  return options.length === 1 &&
    field.isConnected &&
    option.value === field.value &&
    option.defaultSelected &&
    !option.disabled &&
    !option.matches?.(':disabled')
    ? option
    : null;
}

function isGridDefaultLotCurrent(defaultLot, field, row) {
  return (
    defaultLot.generation === panoramaContextGeneration &&
    defaultLot.row === row &&
    defaultLot.entry === row.entry &&
    defaultLot.field === field &&
    defaultLot.option === getGridDefaultLotOption(field) &&
    defaultLot.option.value === defaultLot.value &&
    defaultLot.option.text === defaultLot.text
  );
}

function isGridLotLabelVisible(label) {
  return (
    label?.isConnected &&
    isVisible(label) &&
    getComputedStyle(label).visibility === 'visible'
  );
}

function canClearGridDetailConflict(match) {
  return (
    match.lotEvidence === 'conflicting_selection' &&
    !match.alias &&
    (match.uniqueExactIdentity || (match.orderedRepeat && !match.reordered))
  );
}

async function clearGridDetailLot(
  session,
  form,
  row,
  step,
  total,
  selection,
  defaultLot,
  onClear
) {
  const entry = row.entry;
  const position = `${step}-of-${total}`;
  const detail = readMultipleDetailSurface(form, session.navigation);
  if (
    !entry ||
    session.work?.stage === 'clear' ||
    detail.position !== position ||
    detail.surface !== selection.field ||
    !isMultipleDetailStillOpen(session, detail)
  )
    return false;
  const work = claimMultipleDetailWork(session, detail, entry, 'clear');
  const { navigation } = detail;
  if (defaultLot) {
    clearCarryProblem();
    session.reportedPosition = null;
  }
  try {
    const route = await entry?.route;
    if (
      !route ||
      !isMultipleDetailWorkCurrent(session, work) ||
      !(await checkPanoramaScannerRoute({ scannerRoute: route }))
    )
      return false;
    const current = getPanoramaFormContext();
    if (
      !isMultipleDetailWorkCurrent(session, work) ||
      row.entry !== entry ||
      session.attempted === position ||
      !current.ready ||
      isPrimeFacesAjaxBusy()
    )
      return false;
    const match = matchMultipleDetail(
      session,
      readMultipleDetailEvidence(form, step, total)
    );
    const currentLot = getClearableGridLot(form);
    if (
      match.candidate !== row ||
      !canClearGridDetailConflict(match) ||
      (defaultLot &&
        (!match.uniqueExactIdentity ||
          (navigation && !navigation.resolved) ||
          !isGridDefaultLotCurrent(defaultLot, currentLot?.field, row) ||
          !isGridLotLabelVisible(currentLot.label))) ||
      currentLot?.field !== selection.field ||
      currentLot.label !== selection.label ||
      currentLot.value !== selection.value ||
      currentLot.text !== selection.text ||
      panoramaLotLabelMatches(selection.text, entry.lot)
    )
      return false;

    // Panorama updates the dependent fields. The ordinary carry checks still
    // govern any fill after this one selection is cleared.
    if (!defaultLot) {
      clearCarryProblem();
      session.reportedPosition = null;
    }
    const data = beginPanoramaAutofill({}, true, { automatic: true });
    assignMultipleDetailOwner(session, work, data._vaxlinkOwner);
    if (navigation?.resolved) navigation.incomingOwner = data._vaxlinkOwner;
    if (
      !runPanoramaAutofill(data, () =>
        clearPanoramaSelection(
          selection.field,
          true,
          () =>
            isMultipleDetailWorkCurrent(session, work) &&
            getPanoramaLotWidget(form)?.select === selection.field
        )
      )
    )
      return false;
    work.clearSubmitted = true;
    onClear?.();
    // Let Panorama replace dependent controls before retrying. It may put
    // the old Lot back, so a successful change event alone proves little.
    await new Promise((resolve) => setTimeout(resolve, 700));
    if (!isMultipleDetailWorkCurrent(session, work)) return false;
    const active = await checkPanoramaScannerRoute({ scannerRoute: route });
    const after = getPanoramaLotWidget(form);
    if (
      !active ||
      !isMultipleDetailWorkCurrent(session, work) ||
      !isPanoramaAutofillCurrent(data) ||
      isPrimeFacesAjaxBusy() ||
      !sameGridDate(readGridDetailIdentity(form).date, entry.date) ||
      !after?.select?.isConnected ||
      (defaultLot && !isGridLotLabelVisible(after.label)) ||
      after.select.value ||
      getPanoramaNonemptyLotLabel(after.label?.textContent)
    )
      return false;
  } catch (_) {
    return false;
  } finally {
    if (session.work === work) session.work = null;
  }
  clearCarryProblem();
  const afterMatch = matchMultipleDetail(
    session,
    readMultipleDetailEvidence(form, step, total)
  );
  if (!afterMatch.row) {
    session.reportedPosition = position;
    showCarryProblem(
      'VaxLink cleared the preselected Lot. Check Vaccine Details. If the scanned lot is unavailable, choose Delete to skip this immunization.',
      null,
      {
        lotProblem: true,
        row,
        deleteAllowed: afterMatch.uniqueExactIdentity,
        deleteDetail:
          afterMatch.uniqueExactIdentity && createDetailLotDelete({ row })
      }
    );
  } else session.reportedPosition = null;
  session.retryUntil = performance.now() + 10000;
  void observeMultipleSession();
  return true;
}
