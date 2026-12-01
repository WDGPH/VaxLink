function toIsoDate(value) {
  if (!value) return null;
  const raw = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return raw;
  }
  const mdy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (mdy) {
    const mm = mdy[1].padStart(2, '0');
    const dd = mdy[2].padStart(2, '0');
    return `${mdy[3]}-${mm}-${dd}`;
  }
  return null;
}

function getFields(selectors, scope = document) {
  const seen = new Set();
  const fields = [];
  for (const selector of selectors) {
    const matches = scope.querySelectorAll(selector);
    for (const el of matches) {
      if (!seen.has(el)) {
        seen.add(el);
        fields.push(el);
      }
    }
  }
  return fields;
}

function isPanoramaAgentControl(field) {
  const hint = `${field?.id || ''} ${field?.name || ''}`.toLowerCase();
  // 'agentiterm'       → single-immunization detail page (immsDetailssection_recordImms_agentiterm)
  // 'recordimms_agent' → legacy selector variant
  // 'agentmenu'        → multi-immunization grid page  (historicalfactoryTable:…:immsAgentMenu)
  //                      NOTE: \bagent\b does NOT fire here because 'immsAgentMenu' lowercases to
  //                      'immsagentmenu' where 'agent' has no word boundaries on either side.
  return (
    hint.includes('agentiterm') ||
    hint.includes('recordimms_agent') ||
    hint.includes('agentmenu') ||
    /\bagent\b/.test(hint)
  );
}

function extractBracketAgentCode(optionText) {
  const m = String(optionText || '').match(/^\s*\[([^\]]+)\]/);
  if (!m) return '';
  return normalizePanoramaAgentCode(m[1]);
}

function fillField(field, value) {
  if (!field || value === undefined || value === null || value === '') {
    return false;
  }

  if (field.tagName === 'SELECT') {
    return fillSelectField(field, value);
  }

  const role = (field.getAttribute && field.getAttribute('role')) || '';
  const ariaAuto =
    (field.getAttribute && field.getAttribute('aria-autocomplete')) || '';
  const ariaHasPopup =
    (field.getAttribute && field.getAttribute('aria-haspopup')) || '';
  const classHint = (field.className || '').toLowerCase();
  const idHint = (field.id || '').toLowerCase();
  if (
    role === 'combobox' ||
    ariaAuto ||
    ariaHasPopup === 'listbox' ||
    classHint.includes('select') ||
    classHint.includes('combo') ||
    idHint.includes('selectbox') ||
    hasExtComboTrigger(field)
  ) {
    return fillComboTextField(field, value);
  }

  let nextValue = String(value);
  if (field.type === 'date') {
    const iso = toIsoDate(nextValue);
    if (!iso) {
      console.warn(
        'Could not convert date for field:',
        field.name || field.id,
        nextValue
      );
      return false;
    }
    nextValue = iso;
  }

  assertPanoramaAutofillWrite();
  field.focus();
  assertPanoramaAutofillWrite();
  field.value = nextValue;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  assertPanoramaAutofillWrite();
  field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  field.blur();
  return true;
}

function normalizeForMatch(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[:/,_-]/g, ' ')
    .replace(/\broute\b/g, ' ')
    .replace(/\bqualifier\b/g, ' ')
    .replace(/\bvalue\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getValueAliases(rawValue, contextField) {
  const aliases = [];
  const normalized = normalizeForMatch(rawValue);
  if (!normalized) return aliases;

  aliases.push(rawValue);
  aliases.push(normalized);

  const unitAliases = {
    ml: ['millilitre(s)', 'millilitres', 'milliliter(s)', 'milliliters'],
    mg: ['milligram(s)', 'milligrams'],
    g: ['gram(s)', 'grams'],
    mcg: ['microgram(s)', 'micrograms'],
    ug: ['microgram(s)', 'micrograms'],
    l: ['litre(s)', 'litres', 'liter(s)', 'liters'],
    iu: ['international unit(s)', 'iu'],
    units: ['unit(s)', 'units']
  };

  const compact = normalized.replace(/\s+/g, '');
  if (unitAliases[compact]) {
    aliases.push(...unitAliases[compact]);
  }

  return [...new Set(aliases.map((v) => normalizeForMatch(v)).filter(Boolean))];
}

function isLooseSelectTextMatch(optionTextNorm, desiredNorm) {
  if (!optionTextNorm || !desiredNorm) return false;
  if (optionTextNorm === desiredNorm) return true;

  const optionTokens = optionTextNorm.split(' ').filter(Boolean);
  const desiredTokens = desiredNorm.split(' ').filter(Boolean);

  // Allow short forms (e.g. "IM") only as full tokens, not fuzzy substring matches.
  if (desiredNorm.length <= 2 || optionTextNorm.length <= 2) {
    return (
      optionTokens.includes(desiredNorm) ||
      desiredTokens.includes(optionTextNorm)
    );
  }

  // Prevent downgrading specific values to broader ones (e.g., "mmr var" -> "mmr").
  if (desiredTokens.length > optionTokens.length) {
    const optionIsSubset = optionTokens.every((token) =>
      desiredTokens.includes(token)
    );
    if (optionIsSubset) {
      return false;
    }
  }

  // Single-token desired (e.g. "mmr", "hb") must not match a longer product line via substring
  // (pilot: MMR -> MMRV, HB -> combination agents).
  if (desiredTokens.length === 1 && optionTokens.length > 1) {
    return false;
  }

  return (
    optionTextNorm.includes(desiredNorm) || desiredNorm.includes(optionTextNorm)
  );
}

function fillSelectField(field, value, canWrite = () => true) {
  const rawValue = String(value).trim();
  if (!rawValue) return false;
  const candidates = getValueAliases(rawValue, field);
  const options = Array.from(field.options || []).filter(
    (opt) => opt && opt.value !== ''
  );
  if (!options.length) return false;
  const agentStrict = isPanoramaAgentControl(field);

  let matched = options.find(
    (opt) => opt.value === rawValue || opt.text.trim() === rawValue
  );
  if (!matched) {
    matched = options.find((opt) =>
      candidates.includes(normalizeForMatch(opt.text))
    );
  }
  if (!matched && agentStrict && candidates.length > 0) {
    matched = options.find((opt) => {
      const bracket = extractBracketAgentCode(opt.text);
      return bracket && candidates.includes(bracket);
    });
  }
  if (!matched && !agentStrict && candidates.length > 0) {
    matched = options.find((opt) => {
      const optNorm = normalizeForMatch(opt.text);
      return candidates.some((desired) =>
        isLooseSelectTextMatch(optNorm, desired)
      );
    });
  }
  return writePanoramaSelectOption(field, matched, canWrite);
}

function getExactPanoramaAgentOption(field, agent) {
  if (field?.tagName !== 'SELECT') return null;
  const options = Array.from(field.options || []);
  const [matched, duplicate] = options.filter(
    (option) =>
      option.value &&
      !option.disabled &&
      matchesPanoramaAgentCode(agent, option.text)
  );
  if (!matched || duplicate) return null;
  // A shared native value cannot establish which Agent Panorama will submit.
  return options.some(
    (option) => option !== matched && option.value === matched.value
  )
    ? null
    : matched;
}

function panoramaSelectHasAgentCode(field, agent) {
  if (field?.tagName !== 'SELECT' || !field.value) return false;
  const selected = field.options?.[field.selectedIndex];
  return (
    !!selected &&
    selected.value === field.value &&
    matchesPanoramaAgentCode(agent, selected.text) &&
    getExactPanoramaAgentOption(field, agent) === selected
  );
}

function fillExactPanoramaAgentSelect(field, agent) {
  const matched = getExactPanoramaAgentOption(field, agent);
  if (!matched) return false;
  if (field.value === matched.value)
    return panoramaSelectHasAgentCode(field, agent);
  return (
    writePanoramaSelectOption(
      field,
      matched,
      () => getExactPanoramaAgentOption(field, agent) === matched
    ) && panoramaSelectHasAgentCode(field, agent)
  );
}

function writePanoramaSelectOption(field, matched, canWrite) {
  if (!matched || matched.disabled || !canWrite()) return false;

  assertPanoramaAutofillWrite();
  field.focus();
  assertPanoramaAutofillWrite();
  // A focus handler can replace the options without replacing the select.
  if (
    field.isConnected === false ||
    !Array.from(field.options || []).includes(matched) ||
    matched.disabled ||
    !canWrite()
  )
    return false;
  field.value = matched.value;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (
    field.isConnected === false ||
    field.value !== matched.value ||
    !canWrite()
  )
    return false;
  field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  if (field.isConnected === false || field.value !== matched.value)
    return false;
  if (field.id && field.id.endsWith('_input')) {
    const labelId = `${field.id.slice(0, -6)}_label`;
    const label = document.getElementById(labelId);
    if (label) {
      label.textContent = matched.text;
      label.setAttribute('title', matched.text);
    }
  }
  field.blur();
  return true;
}

function fillComboTextField(field, value) {
  const rawValue = String(value).trim();
  if (!rawValue) return false;
  const candidates = getValueAliases(rawValue, field);
  if (!candidates.length) return false;
  const agentStrict = isPanoramaAgentControl(field);

  const unitTextAliases = {
    ml: 'Millilitre(s)',
    mg: 'Milligram(s)',
    mcg: 'Microgram(s)',
    ug: 'Microgram(s)',
    g: 'Gram(s)',
    l: 'Litre(s)',
    iu: 'International Unit(s)',
    units: 'Unit(s)'
  };
  const compactRaw = normalizeForMatch(rawValue).replace(/\s+/g, '');
  const preferredTypedValue = unitTextAliases[compactRaw] || rawValue;

  assertPanoramaAutofillWrite();
  field.focus();
  if ('value' in field) {
    assertPanoramaAutofillWrite();
    field.value = preferredTypedValue;
    field.dispatchEvent(new Event('input', { bubbles: true }));
    assertPanoramaAutofillWrite();
    field.dispatchEvent(
      new KeyboardEvent('keyup', { key: 'a', bubbles: true })
    );
  }
  assertPanoramaAutofillWrite();
  field.click();
  assertPanoramaAutofillWrite();
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
  );

  // Best-effort pick for custom dropdown implementations (ng-select/react-select).
  const optionSelectors = [
    '[role="option"]',
    'li[role="option"]',
    '.ng-option',
    '.mat-option',
    '.x-combo-list-item',
    '.x-boundlist-item',
    '.ui-selectonemenu-item',
    '.select-option',
    '.dropdown-item',
    '.ui-menu-item',
    '.p-dropdown-item'
  ];
  for (const selector of optionSelectors) {
    const options = Array.from(document.querySelectorAll(selector));
    const hit = options.find((opt) => {
      const text = opt.textContent || '';
      const optNorm = normalizeForMatch(text);
      if (agentStrict) {
        if (candidates.includes(optNorm)) return true;
        const bracket = extractBracketAgentCode(text);
        return !!(bracket && candidates.includes(bracket));
      }
      return candidates.some((desired) =>
        isLooseSelectTextMatch(optNorm, desired)
      );
    });
    if (hit) {
      assertPanoramaAutofillWrite();
      hit.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      assertPanoramaAutofillWrite();
      hit.click();
      assertPanoramaAutofillWrite();
      field.dispatchEvent(new Event('change', { bubbles: true }));
      assertPanoramaAutofillWrite();
      field.blur();
      return true;
    }
  }

  // Keyboard fallback for autocomplete controls.
  assertPanoramaAutofillWrite();
  field.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })
  );
  assertPanoramaAutofillWrite();
  field.dispatchEvent(new Event('change', { bubbles: true }));
  assertPanoramaAutofillWrite();
  field.blur();
  return String(field.value || '').trim().length > 0;
}

function isVisible(el) {
  if (!el) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function hasExtComboTrigger(field) {
  if (!field || field.tagName !== 'INPUT') return false;
  const container =
    field.closest('.x-form-trigger-wrap, .x-form-field-wrap') ||
    field.parentElement;
  if (!container) return false;
  return !!container.querySelector('.x-form-trigger, .x-form-arrow-trigger');
}

function normalizeLabelText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\*/g, ' ')
    .replace(/[:]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function canFillPanoramaControl(field) {
  if (!field || field.disabled) return false;
  if (
    field.tagName === 'INPUT' &&
    String(field.type || '').toLowerCase() === 'hidden'
  ) {
    return false;
  }
  return true;
}

function getFieldFilledText(field) {
  if (!field) return '';
  if (field.tagName === 'SELECT') {
    const selected =
      field.options && field.selectedIndex >= 0
        ? field.options[field.selectedIndex]
        : null;
    return String(selected?.text || field.value || '').trim();
  }
  const id = String(field.id || '');
  if (id.endsWith('_focus')) {
    const label = document.getElementById(id.slice(0, -6) + '_label');
    return String(label?.textContent || '').trim();
  }
  if (id.endsWith('_input')) {
    const label = document.getElementById(id.slice(0, -6) + '_label');
    if (label && String(label.textContent || '').trim()) {
      return String(label.textContent || '').trim();
    }
  }
  return String(field.value || field.textContent || '').trim();
}

function isAgentTextAccepted(candidate, selected) {
  return !!candidate && matchesPanoramaAgentCode(candidate, selected);
}

function fillPanoramaAgentField(fields, candidate, scope) {
  for (const field of fields) {
    if (!fillField(field, candidate)) {
      continue;
    }
    if (
      getPanoramaSelectedAgentTexts(scope).some((text) =>
        isAgentTextAccepted(candidate, text)
      )
    ) {
      return true;
    }
  }
  return false;
}
