function isPanoramaSingleFill(data) {
  return ['provider_single', 'non_provider_single'].includes(
    data._vaxlinkOwner?.kind
  );
}

function hasPanoramaDeferredDetailData(data) {
  if (immunizationNotes) return true;
  const administered = getPanoramaAdministeredDateTimeValues(data);
  if (administered.date || administered.time) return true;
  if (
    reasonAutofillEnabled &&
    getFields(getPanoramaReasonForImmunizationSelectors()).length
  )
    return true;
  if (
    consentAutofillEnabled &&
    getFields(getPanoramaConsentReasonSelectors()).length
  )
    return true;
  return false;
}

function getPanoramaNotesField(owner) {
  if (!owner?.form) return null;
  const selector =
    owner.kind === 'multiple_grid'
      ? 'textarea[id$="histwizsection_otherReactioninput:inputTextarea"]'
      : 'textarea[id$="commentsection1_ImmsComment:commentText1"]';
  const fields = getFields([selector], owner.form);
  return fields.length === 1 ? fields[0] : null;
}

function preserveExistingPanoramaNotes(owner) {
  // A product or date refresh may replace the textarea with a blank one.
  if (!immunizationNotes || owner.preserveNotes) return;
  const field = getPanoramaNotesField(owner);
  if (field?.value && field.value !== owner.writtenNotes) {
    owner.preserveNotes = true;
    chartActivity?.record(owner.activity, 'immunization_notes', {
      result: 'preserved'
    });
  }
  return field;
}

function getPanoramaNotesFieldToFill(data) {
  const owner = data._vaxlinkOwner;
  if (!immunizationNotes || owner.preserveNotes || owner.detailReadOnly)
    return null;
  const field = preserveExistingPanoramaNotes(owner);
  if (
    !field?.isConnected ||
    field.value ||
    field.readOnly ||
    field.matches(':disabled') ||
    !isVisible(field) ||
    getComputedStyle(field).visibility !== 'visible' ||
    (field.maxLength >= 0 && immunizationNotes.length > field.maxLength)
  )
    return null;
  return field;
}

function fillPanoramaNotes(data) {
  if (!immunizationNotes || isPrimeFacesAjaxBusy()) return;
  const field = getPanoramaNotesFieldToFill(data);
  if (!field || !isPanoramaAutofillCurrent(data)) return;
  assertPanoramaAutofillWrite();
  const owner = data._vaxlinkOwner;
  owner.writtenNotes = immunizationNotes;
  field.value = immunizationNotes;
  chartActivity?.record(owner.activity, 'immunization_notes', {
    result: 'filled'
  });
  field.dispatchEvent(new Event('input', { bubbles: true }));
  // PrimeFaces updates the remaining character count on keyup.
  for (const type of ['keyup', 'change']) {
    if (
      !field.isConnected ||
      !isPanoramaAutofillCurrent(data) ||
      getPanoramaNotesField(owner) !== field ||
      field.value !== owner.writtenNotes
    )
      break;
    field.dispatchEvent(new Event(type, { bubbles: true }));
  }
  return true;
}

function getPanoramaAdministeredDateTimeFields(
  data,
  { includeDisabled = false } = {}
) {
  const scope = data?._vaxlinkOwner?.form;
  return {
    dateField: getFields(
      [
        'input[id*="immsDetailssection_dateAdministedDate:dateInput_input"]',
        'input[id*="dateAdministedDate:dateInput_input"]'
      ],
      scope
    ).find(
      (field) =>
        (includeDisabled || canFillPanoramaControl(field)) && isVisible(field)
    ),
    timeField: getFields(
      [
        'input[id*="immsDetailssection_dateAdministedDate:timeInput:timeInput"]',
        'input[id*="dateAdministedDate:timeInput:timeInput"]'
      ],
      scope
    ).find(
      (field) =>
        (includeDisabled || canFillPanoramaControl(field)) && isVisible(field)
    )
  };
}

function panoramaDateTimeHasValue(value) {
  return /[a-z0-9]/i.test(String(value || ''));
}

const PANORAMA_DETAIL_FIELD_LABELS = {
  date: 'administration date',
  time: 'administration time',
  reason: 'Reason for Immunization',
  consent: 'Consent for Service Override/Bypass Reason'
};

function getPanoramaDeferredDetailFieldsNeedingReview(data, observed) {
  const owner = data?._vaxlinkOwner;
  const scope = owner?.form;
  const administered = getPanoramaAdministeredDateTimeValues(data);
  const consent = consentAutofillEnabled
    ? getFields(getPanoramaConsentReasonSelectors(), scope)
    : [];
  const { dateField, timeField } = getPanoramaAdministeredDateTimeFields(data, {
    includeDisabled: true
  });
  const dateTimeStatus = (requested, field) =>
    !requested
      ? 'not_requested'
      : !field
        ? 'missing'
        : panoramaDateTimeHasValue(field.value)
          ? 'match'
          : canFillPanoramaControl(field)
            ? 'mismatch'
            : 'disabled';
  const statuses = {
    date: dateTimeStatus(administered.date, dateField),
    time: dateTimeStatus(administered.time, timeField),
    reason: reasonAutofillEnabled
      ? panoramaSelectAutofillStatus(
          getFields(getPanoramaReasonForImmunizationSelectors(), scope)
        )
      : 'not_requested',
    consent: consentAutofillEnabled
      ? panoramaSelectAutofillStatus(consent)
      : 'not_requested'
  };
  if (observed) Object.assign(observed, statuses);
  return Object.keys(statuses).filter((key) => {
    const status = statuses[key];
    return (
      status === 'mismatch' ||
      ((key === 'date' || key === 'time') &&
        (status === 'missing' || status === 'disabled')) ||
      (key === 'consent' &&
        status === 'disabled' &&
        administered.date &&
        ['provider_single', 'non_provider_single'].includes(owner?.kind) &&
        consent.length === 1 &&
        !consent[0].value &&
        isPanoramaConsentReadinessPending(scope))
    );
  });
}

function isPanoramaConsentReadinessPending(form) {
  // The Single date response can enable a required Consent field after the
  // date input already has a value. Panorama leaves readiness blank until then.
  const required = form?.querySelector(
    '[id$="immsDetailssection_createImms_consentReadinessReason_label_requiredIndicator"]'
  );
  if (!required) return false;
  const readiness = form.querySelector(
    '[id$="immsDetailssection_consentReadinessText"]'
  );
  return readiness?.textContent.trim() === '';
}

function hasPanoramaDeferredDetailFieldsFilled(data, observed) {
  return (
    getPanoramaDeferredDetailFieldsNeedingReview(data, observed).length === 0
  );
}

function fillPanoramaMaskedTextInput(
  field,
  nextValue,
  canWrite = () => true,
  preserveExisting = false
) {
  if (!field || !nextValue || !canWrite()) return false;
  const value = String(nextValue).trim();
  if (!value) return false;
  assertPanoramaAutofillWrite();
  field.focus();
  assertPanoramaAutofillWrite();
  if (
    field.isConnected === false ||
    !canWrite() ||
    (preserveExisting && panoramaDateTimeHasValue(field.value))
  )
    return false;
  field.value = '';
  field.dispatchEvent(new Event('input', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (field.isConnected === false || !canWrite()) return false;
  field.value = value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  assertPanoramaAutofillWrite();
  field.dispatchEvent(
    new KeyboardEvent('keyup', { key: value.slice(-1) || '0', bubbles: true })
  );
  assertPanoramaAutofillWrite();
  if (field.isConnected === false || !canWrite()) return false;
  field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  field.blur();
  return String(field.value || '').trim() === value;
}

function fillPanoramaAdministeredDateTimeFields(data, canWrite = () => true) {
  const administered = getPanoramaAdministeredDateTimeValues(data);
  if (!administered.date && !administered.time) return 0;
  let fillCount = 0;
  const { dateField } = getPanoramaAdministeredDateTimeFields(data);
  if (
    administered.date &&
    !panoramaDateTimeHasValue(dateField?.value) &&
    canWrite() &&
    fillPanoramaMaskedTextInput(dateField, administered.date, canWrite, true)
  ) {
    fillCount += 1;
  }
  const { timeField } = getPanoramaAdministeredDateTimeFields(data);
  if (
    administered.time &&
    !panoramaDateTimeHasValue(timeField?.value) &&
    canWrite() &&
    fillPanoramaMaskedTextInput(timeField, administered.time, canWrite, true)
  ) {
    fillCount += 1;
  }
  return fillCount;
}

// Reason for Immunization and consent are PrimeFaces selectonemenu widgets whose
// hidden native <select> carries the real options. Reason defaults to "Routine";
// Panorama can enable consent ("Consent obtained") after the Lot or Date
// refresh, so both fields are deferred and retried by the scheduler.
function getPanoramaReasonForImmunizationSelectors() {
  return ['select[id*="reasonForImmunizationSelect:iTermSelectOneMenu_input"]'];
}

function getPanoramaConsentReasonSelectors() {
  return [
    'select[id*="consentReadinessReasonSelect:iTermSelectOneMenu_input"]'
  ];
}

function getPanoramaReasonForImmunizationValue(data) {
  const explicit = String(data?.reason_for_immunization || '').trim();
  return explicit || 'Routine';
}

function getPanoramaConsentReasonValue(data) {
  const explicit = String(data?.consent_reason || '').trim();
  return explicit || 'Consent obtained';
}

function panoramaSelectAutofillStatus(fields) {
  if (!fields.length) return 'missing';
  const editable = fields.filter(canFillPanoramaControl);
  if (!editable.length) return 'disabled';
  return editable.every((field) => field.value) ? 'match' : 'mismatch';
}

function getPanoramaDefaultOption(field, desiredText) {
  const desired = normalizeForMatch(desiredText);
  const options = [...field.options].filter(
    (option) =>
      option.value &&
      !option.disabled &&
      normalizeForMatch(option.text) === desired
  );
  return options.length === 1 ? options[0] : null;
}

function fillPanoramaReasonForImmunization(data, canWrite = () => true) {
  if (!reasonAutofillEnabled) return 0;
  const fields = getFields(
    getPanoramaReasonForImmunizationSelectors(),
    data?._vaxlinkOwner?.form
  ).filter(canFillPanoramaControl);
  if (fields.length !== 1 || fields[0].value) return 0;
  const [field] = fields;
  const option = getPanoramaDefaultOption(
    field,
    getPanoramaReasonForImmunizationValue(data)
  );
  if (!option) return 0;
  return fillSelectField(
    field,
    option.value,
    () => canWrite() && (!field.value || field.value === option.value)
  )
    ? 1
    : 0;
}

function fillPanoramaConsentReason(data, canWrite = () => true) {
  if (!consentAutofillEnabled) return 0;
  const owner = data._vaxlinkOwner;
  const now = performance.now();
  if (owner?.consentWrites >= 2 || now < (owner?.consentReadyAt ?? 0)) return 0;
  const fields = getFields(
    getPanoramaConsentReasonSelectors(),
    owner?.form
  ).filter(canFillPanoramaControl);
  if (fields.length !== 1 || fields[0].value) return 0;
  const [field] = fields;
  const requested = getPanoramaConsentReasonValue(data);
  const option = getPanoramaDefaultOption(field, requested);
  if (!option) return 0;
  const desired = normalizeForMatch(requested);
  const noteWrite = () => {
    if (!owner) return;
    owner.consentWrites = (owner.consentWrites || 0) + 1;
    owner.consentReadyAt = now + 700;
  };

  const widget = field.closest('.ui-selectonemenu');
  if (!widget) {
    if (!isVisible(field) || !canWrite()) return 0;
    noteWrite();
    return fillSelectField(
      field,
      option.value,
      () =>
        // Focusing a blank select can let Panorama assign its own value.
        canWrite() && (!field.value || field.value === option.value)
    )
      ? 1
      : 0;
  }

  // Use the visible menu so PrimeFaces runs its own item selection handler.
  const widgetId = field.id.replace(/_input$/, '');
  const findPanel = () =>
    findPanoramaWidgetPart(
      document,
      'consentReadinessReasonSelect:iTermSelectOneMenu',
      widgetId,
      'panel'
    );
  let panel = findPanel();
  if (!isVisible(panel)) {
    const trigger = widget.querySelector('.ui-selectonemenu-trigger');
    if (
      !isVisible(trigger) ||
      now < (owner?.consentOpenAgainAt ?? 0) ||
      !canWrite()
    )
      return 0;
    if (owner) owner.consentOpenAgainAt = now + 700;
    assertPanoramaAutofillWrite();
    trigger.click();
    panel = findPanel();
  }
  if (!isVisible(panel) || field.isConnected === false || field.value) return 0;
  const items = panoramaLotPanelItems(panel).filter(
    (item) =>
      isVisible(item) &&
      !item.classList.contains('ui-state-disabled') &&
      normalizeForMatch(panoramaLotPanelItemText(item)) === desired
  );
  if (items.length !== 1 || !canWrite()) return 0;
  assertPanoramaAutofillWrite();
  noteWrite();
  items[0].click();
  return 1;
}

function isPrimeFacesAjaxBusy() {
  try {
    const queue =
      globalThis.PrimeFaces &&
      globalThis.PrimeFaces.ajax &&
      globalThis.PrimeFaces.ajax.Queue;
    if (!queue) return false;
    if (typeof queue.isEmpty === 'function') {
      return !queue.isEmpty();
    }
    if (Array.isArray(queue.requests)) {
      return queue.requests.length > 0;
    }
  } catch (_) {
    return false;
  }
  return false;
}

function panoramaDetailAgentMatches(data) {
  if (getAuthoritativePanoramaAgent(data) !== undefined)
    return hasPanoramaAgentSelection(data);
  return (
    !getPanoramaAgentCandidates(data).length || hasPanoramaAgentSelection(data)
  );
}

function readPanoramaLotList(
  widget = getPanoramaLotWidget(),
  panelOnly = false
) {
  const options = panelOnly ? [] : panoramaLotSelectOptions(widget?.select);
  const control = options.length ? widget.select : widget?.panel;
  if (!control) return null;
  const rows = options.length
    ? options.map((option) => ({
        node: option,
        text: option.text,
        value: option.value,
        disabled: !isPanoramaNativeLotEnabled(option)
      }))
    : panoramaLotPanelItems(widget.panel).map((item) => ({
        node: item,
        text: panoramaLotPanelItemText(item),
        disabled: !isPanoramaPanelLotEnabled(item)
      }));
  return rows.length ? { control, rows } : null;
}

function samePanoramaLotList(before, after) {
  if (!before || !after) return before === after;
  return (
    after.control === before.control &&
    before.rows.length === after.rows.length &&
    after.rows.every((row, i) => {
      const old = before.rows[i];
      return (
        row.node === old.node &&
        row.text === old.text &&
        row.value === old.value &&
        row.disabled === old.disabled
      );
    })
  );
}

function isPanoramaLotListAwaitingRefresh(data) {
  const owner = data._vaxlinkOwner;
  const before = owner?.lotListBeforeRefresh;
  if (!before) return false;
  const after = readPanoramaLotList();
  if (!after) return true;
  const unchanged = samePanoramaLotList(before, after);
  if (!unchanged) owner.lotListBeforeRefresh = null;
  return unchanged;
}

function panoramaDetailProductMatches(data) {
  return (
    !!data.lot?.trim() &&
    !isPanoramaLotListAwaitingRefresh(data) &&
    hasPanoramaLotSelection(data.lot)
  );
}

// Reading the Lot may confirm that Panorama has refreshed its options.
// Wait for the matching Agent before inspecting the Lot.
function readPanoramaVaccineMatch(data, canRead = true) {
  const agent = canRead && panoramaDetailAgentMatches(data);
  return { agent, product: agent && panoramaDetailProductMatches(data) };
}

function matchesPanoramaDetailReadback(data, shouldFillDeferredFields) {
  const funding = getPanoramaFundedRadioValue();
  return (
    readPanoramaVaccineMatch(data).product &&
    !(
      data._fundedRadioChoice &&
      isExplicitPanoramaFundingValue(funding) &&
      funding !== data._fundedRadioChoice
    ) &&
    (!shouldFillDeferredFields || hasPanoramaDeferredDetailFieldsFilled(data))
  );
}

function fillPanoramaDeferredDetailFields(data) {
  if (!data) return 0;
  // A field event can replace the selected product or the later controls.
  const canWrite = () =>
    (!data._vaxlinkOwner || isPanoramaAutofillCurrent(data)) &&
    !isPrimeFacesAjaxBusy() &&
    readPanoramaVaccineMatch(data).product;
  if (!canWrite()) return 0;
  let count = fillPanoramaAdministeredDateTimeFields(data, canWrite);
  if (reasonAutofillEnabled && canWrite())
    count += fillPanoramaReasonForImmunization(data, canWrite);
  // A detail write can refresh the consent menu and briefly expose old options.
  if (count && data._vaxlinkOwner)
    data._vaxlinkOwner.consentReadyAt = performance.now() + 700;
  else if (consentAutofillEnabled && canWrite())
    count += fillPanoramaConsentReason(data, canWrite);
  return count;
}
