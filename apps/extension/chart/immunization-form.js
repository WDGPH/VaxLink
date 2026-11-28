function getPanoramaAddImmunizationTypes(section, shown) {
  if (!/immunization\s+type\s*:/i.test(section.textContent)) return null;
  const types = new Set();
  let hasAddHeading = false;
  for (const node of section.querySelectorAll(
    'h1, h2, h3, legend, [role="heading"], div, span, p, label, strong, b, dl, tr, td, th'
  )) {
    const text = node.textContent.trim();
    if (
      text.length > 100 ||
      !/^(add\s+immunization|immunization\s+type\s*:)/i.test(text) ||
      !shown(node)
    )
      continue;

    // Panorama can place the type label and value in separate elements.
    // Use the rendered text so hidden fields cannot identify a form.
    const visibleText = normalizeLabelText(
      (node.innerText || '').replace(/[-–—]/g, ' ')
    );
    if (visibleText === 'add immunization') hasAddHeading = true;
    if (visibleText === 'immunization type provider recorded')
      types.add('provider_single');
    if (visibleText === 'immunization type non provider recorded')
      types.add('non_provider_single');
  }
  return hasAddHeading ? types : null;
}

function getPanoramaFormContext({ checkReadiness = true } = {}) {
  const blocked = (kind, blockedBy) => ({ kind, ready: false, blockedBy });
  const form = getPanoramaAutofillForm();
  if (!form?.isConnected)
    return blocked('unknown', 'form_missing_or_ambiguous');

  const shown = (node) =>
    isVisible(node) && getComputedStyle(node).visibility === 'visible';
  const agent = getPanoramaDetailAgentFields(form).find((field) =>
    shown(field.closest('.ui-selectonemenu') || field)
  );
  const date = getPanoramaAdministeredDateTimeFields(
    { _vaxlinkOwner: { form } },
    { includeDisabled: true }
  ).dateField;
  const detailVisible = !!agent && shown(date);
  const gridVisible = isPanoramaMultipleImmunizationGridPage({
    visibleOnly: true
  });
  if (gridVisible) {
    if (detailVisible) return blocked('unknown', 'conflicting_controls');
    if (!checkReadiness) return { kind: 'multiple_grid', ready: false };
    if (isPrimeFacesAjaxBusy())
      return blocked('multiple_grid', 'panorama_busy');
    if (!getPanoramaMultipleGridRows().some(shown))
      return blocked('multiple_grid', 'no_grid_rows');
    if (!canFillPanoramaControl(getPanoramaMultipleGridAgentField(0)))
      return blocked('multiple_grid', 'agent_control_unavailable');
    if (!canFillPanoramaControl(getPanoramaMultipleGridDate1Field(0)))
      return blocked('multiple_grid', 'date_control_unavailable');
    return { kind: 'multiple_grid', ready: true };
  }

  const section = form.closest('.ui-dialog') || form;
  const titles = [
    ...section.querySelectorAll('h1, h2, h3, legend, .ui-dialog-title')
  ]
    .filter(shown)
    .map((title) =>
      normalizeLabelText(title.textContent.replace(/[-–—]/g, ' '))
    );
  const hasProviderTitle = titles.includes('add provider recorded');
  const hasNonProviderTitle = titles.includes('add non provider recorded');
  const step = getPanoramaMultiStepIndicatorKey({ visibleOnly: true });
  if (step && (hasProviderTitle || hasNonProviderTitle))
    return blocked('unknown', 'conflicting_titles');
  const addTypes = step
    ? null
    : getPanoramaAddImmunizationTypes(section, shown);
  const provider = hasProviderTitle || addTypes?.has('provider_single');
  const nonProvider =
    hasNonProviderTitle || addTypes?.has('non_provider_single');
  // The type line can also appear on a multiple detail step. A step hidden
  // inside this form is still a reason to avoid treating it as a single form.
  if (
    (provider && nonProvider) ||
    (addTypes?.size &&
      getPanoramaMultiStepIndicatorKey({ scope: section, exact: true }))
  )
    return blocked('unknown', 'conflicting_titles');
  const kind = step
    ? 'multiple_detail'
    : provider
      ? 'provider_single'
      : nonProvider
        ? 'non_provider_single'
        : null;
  if (!kind) return blocked('unknown', 'unrecognized_title');
  if (!checkReadiness) return { kind, ready: false };
  if (!agent || !canFillPanoramaControl(agent))
    return blocked(kind, 'agent_control_unavailable');
  if (!shown(date) || !canFillPanoramaControl(date))
    return blocked(kind, 'date_control_unavailable');
  if (isPrimeFacesAjaxBusy()) return blocked(kind, 'panorama_busy');
  if (step) return { kind, ready: true };

  if (
    getPanoramaCurrentAgentSelectionText(form) ||
    getPanoramaCurrentLotSelectionText(form) ||
    getPanoramaCurrentTradeSelectionText(form)
  )
    return blocked(kind, 'already_has_vaccine');
  return { kind, ready: true };
}

function isPanoramaImmunizationPage() {
  const markerSelectors = [
    'select[id*="immsDetailssection_recordImms_agentiterm:selectOneMenu_input"]',
    'select[id*="immsDetailssection_createImms_tradenameinput:selectOneMenu_input"]',
    'select[id*="immsDetailssection_LotInfo:lotNumberSelect:selectOneMenu_input"]',
    'input[id*="addimmsdetails_vaccDetailssection1_decimal:inputText"]',
    'select[id*="addimmsdetails_vaccDetailssection1createImms_dosageuomsel1:iTermSelectOneMenu_input"]',
    'select[id*="addimmsdetails_vaccDetailssection1createImms_routeSelOne:iTermSelectOneMenu_input"]',
    'input[id*="addimmsdetails_vaccDetailssection1_createImms_manufacturerinput:inputText"]'
  ];
  if (markerSelectors.some((selector) => document.querySelector(selector))) {
    return true;
  }

  const hasTitle = Array.from(
    document.querySelectorAll('h1, h2, h3, legend, div, span, td, th, strong')
  ).some((el) => normalizeLabelText(el.textContent || '') === 'immunizations');
  if (!hasTitle) return false;

  const hasDateAdminLabel = Array.from(
    document.querySelectorAll('label, span, div, td, th, strong')
  ).some(
    (el) => normalizeLabelText(el.textContent || '') === 'date administered'
  );
  return hasDateAdminLabel;
}

function fillPanoramaImmunizationFields(data) {
  const blocked = blockIneligibleChartUse(data);
  if (blocked) return blocked;
  const owner = data._vaxlinkOwner;
  owner.activity ??= chartActivity?.begin(
    owner.kind === 'multiple_detail' ? 'multiple' : 'single',
    'detail'
  );
  if (chartActivity?.isCurrent(owner.activity)) {
    observePanoramaAjax();
    observePanoramaDetail(data);
  }
  if (data.lot) {
    if (!Object.hasOwn(owner, 'initialLot')) {
      const widget = getPanoramaLotWidget();
      owner.initialLot = widget ? getPanoramaDisplayedLot(widget) : null;
      owner.initialAgreedLot = readAgreedNativeLot(widget);
      owner.initialAgent = getPanoramaCurrentAgentSelectionText(owner.form);
    }
    const selectedFunding = getPanoramaFundedRadioValue();
    if (
      !data._fundedRadioChoice &&
      isExplicitPanoramaFundingValue(selectedFunding)
    )
      data._fundedRadioChoice = selectedFunding;
    if (!owner.autoResolveFunding && !data._fundedRadioChoice) {
      showVaxlinkToast({ ...data, _fundingChoiceRequired: 'manual' });
      return createAutofillResult('pending', {
        reason: 'funding_choice_required'
      });
    }
    markPanoramaAutofillStarted(data);
    schedulePanoramaLotOrTradeSelection(data, 0, { finalizeOnResolved: true });
    return createAutofillResult('pending', {
      reason: 'waiting_for_required_selection'
    });
  }

  markPanoramaAutofillStarted(data);

  const agentRequested = getPanoramaAgentCandidates(data).length > 0;
  let agentMatches = hasPanoramaAgentSelection(data);
  if (agentRequested && !agentMatches && !isPrimeFacesAjaxBusy()) {
    tryFillPanoramaAgent(data);
    agentMatches = hasPanoramaAgentSelection(data);
  }

  const tradeRequested = getPanoramaTradeCandidates(data).length > 0;
  let fillCount = agentMatches ? 1 : 0;
  if ((!agentRequested || agentMatches) && tradeRequested) {
    if (!panoramaDetailProductMatches(data) && !isPrimeFacesAjaxBusy())
      tryFillPanoramaLotOrTrade(data);
    if (panoramaDetailProductMatches(data)) fillCount += 1;
  }
  fillCount += fillPanoramaDeferredDetailFields(data);
  if (!isPanoramaAutofillCurrent(data))
    return createAutofillResult('failed', {
      error: 'Autofill stopped: form changed or manual takeover'
    });

  const waitingForSelection =
    !panoramaDetailAgentMatches(data) || !panoramaDetailProductMatches(data);
  const pending = waitingForSelection || !!data._vaxlinkQueueContext?.dose;
  if (agentRequested || tradeRequested || hasPanoramaDeferredDetailData(data)) {
    schedulePanoramaLotOrTradeSelection(data, agentMatches ? 200 : 100, {
      finalizeOnResolved: pending
    });
  }

  return pending
    ? createAutofillResult('pending', {
        reason: 'waiting_for_required_selection',
        fillCount
      })
    : createAutofillResult(fillCount > 0 ? 'success' : 'failed', { fillCount });
}

const PANORAMA_AGENT_RULES = Array.isArray(
  globalThis.VAXLINK_PANORAMA_AGENT_RULES
)
  ? globalThis.VAXLINK_PANORAMA_AGENT_RULES
  : [];

function buildPanoramaAgentSourceText(data) {
  return normalizeForMatch(
    [
      data?.name,
      data?.generic_name,
      data?.tradename,
      data?.disease,
      data?.antigen,
      data?.manufacturer,
      data?.route,
      data?.strength
    ]
      .filter(Boolean)
      .join(' ')
  );
}

function getNormalizedSourceTokens(sourceText) {
  return String(sourceText || '')
    .split(' ')
    .map((token) => token.trim())
    .filter(Boolean);
}

function panoramaSourceHasNormalizedTerm(sourceText, sourceTokens, term) {
  const normalizedTerm = normalizeForMatch(term);
  if (!normalizedTerm) return false;

  const termTokens = normalizedTerm.split(' ').filter(Boolean);
  if (!termTokens.length) return false;

  if (termTokens.length === 1) {
    const token = termTokens[0];
    // Keep short rule terms strict (e.g., "tig", "hb", "mmr") so they do not
    // match inside longer words like "antigen".
    if (token.length <= 3) {
      return sourceTokens.includes(token);
    }
    return sourceTokens.includes(token) || sourceText.includes(token);
  }

  if (sourceText.includes(normalizedTerm)) {
    return true;
  }

  return termTokens.every((token) =>
    token.length <= 3
      ? sourceTokens.includes(token)
      : sourceTokens.includes(token) || sourceText.includes(token)
  );
}

function panoramaSourceHasAll(sourceText, sourceTokens, terms) {
  return terms.every((term) =>
    panoramaSourceHasNormalizedTerm(sourceText, sourceTokens, term)
  );
}

function panoramaSourceHasAny(sourceText, sourceTokens, terms) {
  return terms.some((term) =>
    panoramaSourceHasNormalizedTerm(sourceText, sourceTokens, term)
  );
}

function panoramaAgentRuleClauseMatches(sourceText, clause) {
  const sourceTokens = getNormalizedSourceTokens(sourceText);
  if (clause.any && !panoramaSourceHasAny(sourceText, sourceTokens, clause.any))
    return false;
  if (clause.all && !panoramaSourceHasAll(sourceText, sourceTokens, clause.all))
    return false;
  if (
    clause.notAny &&
    panoramaSourceHasAny(sourceText, sourceTokens, clause.notAny)
  )
    return false;
  if (
    clause.notAll &&
    panoramaSourceHasAll(sourceText, sourceTokens, clause.notAll)
  )
    return false;
  return true;
}

function panoramaAgentRuleMatches(sourceText, rule) {
  return (rule.clauses || []).some((clause) =>
    panoramaAgentRuleClauseMatches(sourceText, clause)
  );
}

function getMappedPanoramaAgents(data) {
  const sourceText = buildPanoramaAgentSourceText(data);
  return PANORAMA_AGENT_RULES.filter((rule) =>
    panoramaAgentRuleMatches(sourceText, rule)
  ).flatMap((rule) => rule.outputs || []);
}

function getPanoramaAgentCandidates(data) {
  const values = [];
  const seen = new Set();
  const add = (value) => {
    const raw = String(value || '').trim();
    if (!raw) return;
    const key = normalizeForMatch(raw);
    if (!key || seen.has(key)) return;
    seen.add(key);
    values.push(raw);
  };

  add(data?.tradename);
  add(data?.generic_name);
  add(data?.name);

  for (const output of getMappedPanoramaAgents(data)) add(output);
  add(data?.din);
  return values;
}
