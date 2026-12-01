function parseAdministeredDateTime(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;

  const direct = new Date(raw);
  if (!Number.isNaN(direct.getTime())) {
    return direct;
  }

  const mdyHm = raw.match(
    /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:\s+(\d{1,2}):(\d{2}))?$/
  );
  if (mdyHm) {
    const month = Number(mdyHm[1]);
    const day = Number(mdyHm[2]);
    const year = Number(mdyHm[3]);
    const hour = Number(mdyHm[4] || 0);
    const minute = Number(mdyHm[5] || 0);
    return new Date(year, month - 1, day, hour, minute, 0, 0);
  }

  return null;
}

function formatPanoramaDateValue(dateValue) {
  const yyyy = dateValue.getFullYear();
  const mm = String(dateValue.getMonth() + 1).padStart(2, '0');
  const dd = String(dateValue.getDate()).padStart(2, '0');
  return `${yyyy}/${mm}/${dd}`;
}

function formatPanoramaTimeValue(dateValue) {
  const hh = String(dateValue.getHours()).padStart(2, '0');
  const mm = String(dateValue.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

// One timestamp belongs to this fill, never to the saved scan. Retain it when
// Panorama rerenders so retries cannot change the date or advance the time.
function markPanoramaAutofillStarted(data) {
  if (!data._vaxlinkAutofillAt)
    data._vaxlinkAutofillAt = new Date().toISOString();
}

function getPanoramaAdministeredDateTimeValues(data) {
  const parsed = parseAdministeredDateTime(data?._vaxlinkAutofillAt);
  if (!parsed) return { date: '', time: '' };
  return {
    date: adminDateAutofillEnabled ? formatPanoramaDateValue(parsed) : '',
    time: adminTimeAutofillEnabled ? formatPanoramaTimeValue(parsed) : ''
  };
}

const {
  decide: decidePanoramaAgent,
  evaluate: evaluatePanoramaAgentRules,
  normalizePanoramaAgentCode,
  panoramaProductName
} = globalThis.VaxLinkPanoramaAgentMapping;

function getAuthoritativePanoramaAgent(data) {
  if (globalThis.VaxLinkScanData?.productUseIssue?.(data)) return null;
  return decidePanoramaAgent(data).agent;
}

function getMappedPanoramaAgents(data) {
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent !== undefined) return agent ? [agent] : [];
  return evaluatePanoramaAgentRules(data).outputs;
}

function distinctVaccineNames(values) {
  const names = new Map();
  for (const value of values) {
    const name = String(value || '').trim();
    const key = normalizeForMatch(name);
    if (key && !names.has(key)) names.set(key, name);
  }
  return [...names.values()];
}

function getPanoramaAgentCandidates(data) {
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent !== undefined) return agent ? [agent] : [];
  return distinctVaccineNames([
    data?.tradename,
    data?.generic_name,
    panoramaProductName(data),
    ...getMappedPanoramaAgents(data),
    data?.din
  ]);
}

function getPanoramaTradeCandidates(data) {
  if (getAuthoritativePanoramaAgent(data) === null) return [];
  return distinctVaccineNames([
    data?.tradename,
    panoramaProductName(data),
    data?.generic_name
  ]);
}

function getPanoramaTradeSelectors() {
  return [
    'select[id*="immsDetailssection_createImms_tradenameinput:selectOneMenu_input"]',
    'input[id*="immsDetailssection_createImms_tradenameinput:selectOneMenu_focus"]',
    'select[id*="createImms_tradenameinput:selectOneMenu_input"]',
    'input[id*="createImms_tradenameinput:selectOneMenu_focus"]'
  ];
}

function hasPanoramaTradeSelection(data) {
  const candidates = getPanoramaTradeCandidates(data).map(normalizeForMatch);
  if (!candidates.length) return false;
  const fields = getFields(
    getPanoramaTradeSelectors(),
    data?._vaxlinkOwner?.form
  );
  return panoramaSelectionControls(fields)
    .filter((field) => field.tagName !== 'SELECT' || !!field.value)
    .some((field) =>
      candidates.includes(normalizeForMatch(getFieldFilledText(field)))
    );
}

function fillPanoramaTradeName(data) {
  const candidates = getPanoramaTradeCandidates(data);
  if (!candidates.length) return false;
  const fields = getFields(
    getPanoramaTradeSelectors(),
    data?._vaxlinkOwner?.form
  );
  for (const field of panoramaSelectionControls(fields).filter(
    canFillPanoramaControl
  )) {
    for (const candidate of candidates) {
      if (field.tagName === 'SELECT') {
        const matches = Array.from(field.options || []).filter(
          (option) =>
            option.value &&
            !option.disabled &&
            normalizeForMatch(option.text) === normalizeForMatch(candidate)
        );
        if (matches.length !== 1) continue;
        fillSelectField(field, matches[0].value);
      } else if (!fillField(field, candidate)) {
        continue;
      }
      return hasPanoramaTradeSelection(data);
    }
  }
  return false;
}

function getPanoramaAgentSelectors() {
  return [
    'select[id*="immsDetailssection_recordImms_agentiterm:selectOneMenu_input"]',
    'input[id*="immsDetailssection_recordImms_agentiterm:selectOneMenu_focus"]'
  ];
}

function panoramaSelectionControls(fields) {
  // The native selection can update before the visible widget label.
  const selects = fields.filter((field) => field.tagName === 'SELECT');
  return selects.length ? selects : fields;
}

function getPanoramaDetailAgentFields(scope) {
  const fields = getFields(getPanoramaAgentSelectors(), scope);
  if (fields.length || !scope) return fields;
  const controls = [...scope.querySelectorAll('label')]
    .filter((label) => normalizeLabelText(label.textContent) === 'agent')
    .map((label) => label.control)
    .filter((control) => control && scope.contains(control));
  return controls.length === 1 ? controls : [];
}

function getPanoramaSelectedAgentTexts(scope) {
  const fields = getPanoramaDetailAgentFields(scope);
  return panoramaSelectionControls(fields)
    .filter((field) => field.tagName !== 'SELECT' || !!field.value)
    .map(getFieldFilledText)
    .filter((text) => {
      const normalized = normalizeForMatch(text);
      return (
        normalized && normalized !== 'select' && normalized !== 'select one'
      );
    });
}

function getPanoramaCurrentAgentSelectionText(scope) {
  return getPanoramaSelectedAgentTexts(scope)[0] || '';
}

function hasPanoramaAgentSelection(data) {
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent === null) return false;
  const scope = data?._vaxlinkOwner?.form;
  if (agent)
    return getPanoramaDetailAgentFields(scope).some((field) =>
      panoramaSelectHasAgentCode(field, agent)
    );
  const selected = getPanoramaSelectedAgentTexts(scope);
  const candidates = getPanoramaAgentCandidates(data);
  if (!candidates.length) return selected.length > 0;
  const mappedAgents = getMappedPanoramaAgents(data);
  return selected.some((text) =>
    matchesExactPanoramaAgent(text, candidates, mappedAgents)
  );
}

function panoramaAgentIdentity(text) {
  const code = String(text || '').match(/\[([^\]]+)\]/)?.[1];
  return normalizePanoramaAgentCode(code || text);
}

function queueRecordMatchesPanoramaAgentText(record, agentText) {
  const payload = buildAutofillPayloadFromQueueRecord(record);
  if (!payload) return false;
  const agent = getAuthoritativePanoramaAgent(record);
  if (agent !== undefined)
    return !!agent && matchesPanoramaAgentCode(agent, agentText);
  return matchesExactPanoramaAgent(
    agentText,
    getPanoramaAgentCandidates(payload),
    getMappedPanoramaAgents(payload)
  );
}

function matchesExactPanoramaAgent(agentText, candidates, mappedAgents) {
  const selected = panoramaAgentIdentity(agentText);
  const compatible =
    /\[[^\]]+\]/.test(agentText) && mappedAgents.length
      ? mappedAgents
      : candidates;
  return compatible.some(
    (candidate) => normalizePanoramaAgentCode(candidate) === selected
  );
}

function matchesPanoramaAgentCode(agent, text) {
  const expected = normalizePanoramaAgentCode(agent);
  return (
    !!expected &&
    (expected === panoramaAgentIdentity(text) ||
      expected === normalizePanoramaAgentCode(text))
  );
}

function tryFillPanoramaAgent(data) {
  if (data?._vaxlinkOwner?.kind === 'multiple_detail') return false;
  const scope = data?._vaxlinkOwner?.form;
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent === null) return false;
  if (agent) {
    const fields = getPanoramaDetailAgentFields(scope).filter(
      canFillPanoramaControl
    );
    return (
      fields.some((field) => fillExactPanoramaAgentSelect(field, agent)) &&
      hasPanoramaAgentSelection(data)
    );
  }
  const candidates = getPanoramaAgentCandidates(data);
  if (!candidates.length) return false;
  for (const candidate of candidates) {
    const fields = panoramaSelectionControls(
      getPanoramaDetailAgentFields(scope)
    ).filter(canFillPanoramaControl);
    if (fillPanoramaAgentField(fields, candidate, scope)) return true;
  }
  return false;
}

function getPanoramaCurrentTradeSelectionText(scope) {
  const fields = getFields(getPanoramaTradeSelectors(), scope);
  for (const field of panoramaSelectionControls(fields)) {
    if (field.tagName === 'SELECT' && !field.value) continue;
    const text = normalizeForMatch(getFieldFilledText(field));
    if (text && text !== 'select' && text !== 'select one') return text;
  }
  return '';
}
