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

const PANORAMA_AGENT_RULES = Array.isArray(
  globalThis.VAXLINK_PANORAMA_AGENT_RULES
)
  ? globalThis.VAXLINK_PANORAMA_AGENT_RULES
  : [];

function buildPanoramaAgentSourceText(data) {
  return normalizeForMatch(
    [
      panoramaProductName(data),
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

// NVC generic concepts distinguish formulations even when the picklist labels
// or strength fields are identical.
const PANORAMA_AGENT_BY_GENERIC_CODE = new Map([
  ['19371000087102', 'HA'],
  ['9811000087103', 'HA-pediatric'],
  ['871804001', 'HA-Typh-I'],
  ['8771000087109', 'HB'],
  ['9831000087108', 'HB-pediatric'],
  ['8781000087106', 'HB-dialysis'],
  ['24371000087105', 'HAHB'],
  ['9801000087100', 'HAHB-pediatric'],
  ['871806004', 'Hib-HB'],
  ['7731000087108', 'DTaP-HB-IPV-Hib'],
  ['7121000087107', 'Men-C-ACYW-135'],
  ['7101000087101', 'Men-P-ACYW-135'],
  ['56341000087108', 'Zos-Live'],
  ['56011000087109', 'Zos'],
  ['319941000221104', 'BCG vaccine'],
  ['58531000087106', 'RSVAb'],
  ['777050007', 'RSVIg'],
  ['871768005', 'LAIV'],
  ['19401000087100', 'Inf (QIV)'],
  ['21921000087108', 'Inf High Dose (TIV)'],
  ['33381000087107', 'Inf High Dose (QIV)'],
  ['7001000087102', 'H1N1'],
  ['1003499009', 'H5N1'],
  ['1119349007', 'COVID-19 mRNA'],
  ['33581000087104', 'COVID-19 mRNA'],
  ['29061000087103', 'COVID-19 non-replicating vector'],
  ['1162643001', 'COVID-19 recombinant spike protein'],
  ['1157024006', 'COVID-19 whole inactivated virus'],
  ['30141000087107', 'COVID-19 virus-like particle']
]);

function panoramaProductName(data) {
  if (
    (data?.nvc_product_status === 'unavailable' ||
      data?.nvc_product_status === 'unidentified') &&
    data?.name === data?.lot
  )
    return '';
  return data?.name;
}

// An exact Agent code limits selection to that Agent. Null means review is
// needed. Undefined leaves Agent matching to the existing general rules.
function getAuthoritativePanoramaAgent(data) {
  if (globalThis.VaxLinkScanData?.productUseIssue?.(data)) return null;

  const fromConcept = PANORAMA_AGENT_BY_GENERIC_CODE.get(
    data?.nvc_generic_code
  );
  if (fromConcept) return fromConcept;

  // The NVC trivalent generic covers both nasal and injectable formulations.
  if (data?.nvc_generic_code === '7691000087100') {
    const nasal =
      /\bflumist\b/i.test(data.tradename) || /\bintranasal\b/i.test(data.route);
    const injected = /\b(?:intramuscular|intradermal|subcutaneous)\b/i.test(
      data.route
    );
    if (nasal && injected) return null;
    return nasal ? 'LAIV' : injected ? 'Inf (TIV)' : null;
  }

  const formulation = classifyHepatitisAgent(data);
  if (formulation !== undefined || data?.nvc_product_status !== 'resolved')
    return formulation;

  // Use the published Agent abbreviation when it matches a supported Panorama
  // code. Shared abbreviations are handled with more specific evidence above.
  const bracket = extractBracketAgentCode(data.generic_name);
  if (
    bracket &&
    !['ha', 'hb', 'hahb', 'inf', 'covid 19', 'rsvab'].includes(bracket)
  ) {
    const mapped = PANORAMA_AGENTS_BY_CODE.get(bracket);
    if (mapped) return mapped;
  }

  // A sole established rule can identify a lot from an older catalogue with
  // missing generic evidence. Product-only results require explicit evidence.
  if (
    !data.nvc_generic_code &&
    (data.nvc_product_source === 'lot' ||
      data.nvc_product_source === 'lot_correction')
  ) {
    const agents = [...new Set(getRuleBasedPanoramaAgents(data))];
    if (agents.length === 1) return agents[0];
  }
  return null;
}

const PANORAMA_AGENTS_BY_CODE = new Map(
  PANORAMA_AGENT_RULES.flatMap(({ outputs }) =>
    outputs.map((agent) => [normalizePanoramaAgentCode(agent), agent])
  )
);

function classifyHepatitisAgent(data) {
  const labelledFormulation = normalizeForMatch(
    [
      data?.tradename,
      data?.generic_name,
      panoramaProductName(data),
      data?.disease
    ]
      .filter(Boolean)
      .join(' ')
  )
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '');
  const antigen = normalizeForMatch(data?.antigen);
  const text = labelledFormulation + ' ' + antigen;
  const hepatitisA = /\bhepatitis a\b/.test(text);
  const hepatitisB = /\bhepatitis b\b/.test(text);
  const hib = /\b(?:hib|haemophilus influenzae type b)\b/.test(text);
  const pediatric = /\b(?:pa?ediatric|pediatrique|junior)\b/.test(
    labelledFormulation
  );
  const adult = /\b(?:adult|regular strength)\b/.test(labelledFormulation);
  const dialysis = /\bdialysis\b/.test(labelledFormulation);

  if (
    /\b(?:vaxelis|infanrix hexa|hexaxim)\b/.test(text) ||
    (hepatitisB &&
      hib &&
      /\b(?:dtap|acellular pertussis)\b/.test(text) &&
      /\b(?:ipv|poliomyelitis|polio)\b/.test(text))
  )
    return 'DTaP-HB-IPV-Hib';

  // Other pertussis-containing combinations use their existing ordered rules.
  if (/\b(?:pertussis|dtap|dtwp|dpt|diphtheria|pediarix)\b/.test(text))
    return undefined;

  if (/\b(?:hepatitis b immune globulin|hbig)\b/.test(text)) return 'HBIg';
  if (
    /\bcomvax\b/.test(text) ||
    (hib && (hepatitisB || /\bhib hb\b/.test(text)))
  )
    return 'Hib-HB';
  if (/\bvivaxim\b/.test(text) || (hepatitisA && /\btyphoid\b/.test(text)))
    return 'HA-Typh-I';

  const combined =
    /\b(?:twinrix|hepatitis a and b)\b/.test(text) ||
    (hepatitisA && hepatitisB);
  const standaloneA = hepatitisA || /\b(?:vaqta|havrix|avaxim)\b/.test(text);
  const standaloneB =
    hepatitisB || /\b(?:recombivax|engerix|heplisav)\b/.test(text);
  if (!combined && !standaloneA && !standaloneB) {
    // These shared DINs cannot identify a presentation in older saved scans.
    return ['02229702', '02243676'].includes(data?.din) ? null : undefined;
  }
  if ((adult && (pediatric || dialysis)) || (pediatric && dialysis))
    return null;
  if (combined) return pediatric ? 'HAHB-pediatric' : adult ? 'HAHB' : null;
  if (standaloneA) return pediatric ? 'HA-pediatric' : adult ? 'HA' : null;
  if (pediatric) return 'HB-pediatric';
  if (dialysis) return 'HB-dialysis';
  if (adult || /\bheplisav\b/.test(text)) return 'HB';
  return null;
}

function getMappedPanoramaAgents(data) {
  const agent = getAuthoritativePanoramaAgent(data);
  if (agent !== undefined) return agent ? [agent] : [];
  return getRuleBasedPanoramaAgents(data);
}

function getRuleBasedPanoramaAgents(data) {
  const source = buildPanoramaAgentSourceText(data);
  const words = new Set(source.split(' '));
  function matchesTerm(term) {
    const phrase = normalizeForMatch(term);
    if (!phrase) return false;
    // A short code such as "tig" must match a whole word. Longer
    // terms also match inside product names in the catalogue.
    if (phrase.includes(' ') && source.includes(phrase)) return true;
    return phrase
      .split(' ')
      .every((word) =>
        word.length <= 3 ? words.has(word) : source.includes(word)
      );
  }
  function matchesClause({ any, all, notAny, notAll }) {
    return (
      (!any || any.some(matchesTerm)) &&
      (!all || all.every(matchesTerm)) &&
      !notAny?.some(matchesTerm) &&
      !notAll?.every(matchesTerm)
    );
  }
  return PANORAMA_AGENT_RULES.filter((rule) =>
    rule.clauses?.some(matchesClause)
  ).flatMap((rule) => rule.outputs || []);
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

function normalizePanoramaAgentCode(text) {
  // Parentheses carry the formulation in Panorama codes such as Inf (TIV).
  return normalizeForMatch(String(text || '').replace(/[()]/g, ' '));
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
