function normalizeCodeKey(value) {
  return String(value || '')
    .trim()
    .toLowerCase();
}

function conceptRichness(concept) {
  if (!concept || typeof concept !== 'object') return 0;
  const extCount = Array.isArray(concept.extension)
    ? concept.extension.length
    : 0;
  const propCount = Array.isArray(concept.property)
    ? concept.property.length
    : 0;
  const desigCount = Array.isArray(concept.designation)
    ? concept.designation.length
    : 0;
  const hasDisplay = concept.display ? 1 : 0;
  return extCount * 4 + propCount * 3 + desigCount * 2 + hasDisplay;
}

function normalizeDinKey(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const digitsOnly = raw.replace(/\D/g, '');
  if (digitsOnly) {
    return digitsOnly.replace(/^0+/, '') || '0';
  }
  return raw.toLowerCase();
}

function normalizeGtinKey(value) {
  const digitsOnly = String(value || '').replace(/\D/g, '');
  return digitsOnly || '';
}

function normalizeNameKey(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/\(.*?\)/g, ' ')
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function indexTradenameNames(map, concept) {
  const candidates = [];
  if (concept && concept.display) {
    candidates.push(concept.display);
  }
  for (const designation of (concept && concept.designation) || []) {
    if (designation && designation.value) {
      candidates.push(designation.value);
    }
  }
  for (const value of candidates) {
    const key = normalizeNameKey(value);
    if (!key) continue;
    const existing = map[key];
    if (!existing || conceptRichness(concept) >= conceptRichness(existing)) {
      map[key] = concept;
    }
  }
}

function mergeDefinedVaccineFields(target, source) {
  if (!source || typeof source !== 'object') return;
  const keys = [
    'tradename',
    'generic_name',
    'disease',
    'antigen',
    'manufacturer',
    'route',
    'strength',
    'dose_value',
    'dose_unit'
  ];
  for (const key of keys) {
    const value = source[key];
    if (value === undefined || value === null) continue;
    if (!String(value).trim()) continue;
    target[key] = value;
  }
}

function extractLotDirectVaccineInfo(concept) {
  const refs = getLotTradenameReferences(concept);
  return {
    tradename: refs[0]?.display || refs[0]?.raw || '',
    generic_name: extractTradenameGeneric(concept) || '',
    disease: extractTradenameDisease(concept) || '',
    antigen: extractTradenameAntigen(concept) || '',
    route: extractTradenameRoute(concept) || '',
    strength: extractTradenameStrength(concept) || '',
    dose_value: extractTradenameDoseValue(concept) || '',
    dose_unit: extractTradenameDoseUnit(concept) || ''
  };
}

function extractTrademenameDisplay(concept) {
  // Look for enPublicPicklist designation
  for (const designation of concept.designation || []) {
    const use = designation.use || {};
    if (use.code === 'enPublicPicklist') {
      return designation.value;
    }
  }
  return concept.display;
}

function extractTradenameGeneric(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept'
    ) {
      const cc = ext.valueCodeableConcept;
      if (cc && cc.coding && cc.coding[0]) {
        return cc.coding[0].display || cc.coding[0].code;
      }
    }
  }
  return null;
}

function extractTradenameDisease(concept) {
  const diseases = [];
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-protects-against-disease'
    ) {
      const cc = ext.valueCodeableConcept;
      if (cc && cc.coding && cc.coding[0]) {
        const display = cc.coding[0].display || cc.coding[0].code;
        if (!diseases.includes(display)) {
          diseases.push(display);
        }
      }
    }
  }
  return diseases.length > 0 ? diseases.join(', ') : null;
}

function extractTradenameAntigen(concept) {
  const values = [];
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-contains-antigen'
    ) {
      const display = extractCodeableConceptDisplay(ext.valueCodeableConcept);
      if (display) {
        values.push(display);
      }
    }
  }
  // Remove duplicates and join
  const uniqueValues = [...new Set(values)];
  return uniqueValues.length > 0 ? uniqueValues.join(', ') : null;
}

function extractTradenameManufacturer(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-to-market-authorization-holder'
    ) {
      return extractCodeableConceptDisplay(ext.valueCodeableConcept);
    }
  }
  return null;
}

function extractTradenameRoute(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-route-of-admin'
    ) {
      return extractCodeableConceptDisplay(ext.valueCodeableConcept);
    }
  }
  return null;
}

function collectTradenameStringValues(concept, extensionUrl) {
  const values = [];
  for (const ext of concept.extension || []) {
    if (ext.url !== extensionUrl) continue;
    const raw = String(ext.valueString || '').trim();
    if (!raw) continue;
    if (!values.includes(raw)) {
      values.push(raw);
    }
  }
  return values;
}

function extractStrengthFromTradenameDisplay(concept) {
  const display = String(concept?.display || '').trim();
  if (!display) return null;
  const match = display.match(
    /(\d+(?:\.\d+)?)\s*(?:microgram|micrograms|mcg)\b/i
  );
  return match ? match[1] : null;
}

function extractTradenameStrength(concept) {
  const values = collectTradenameStringValues(
    concept,
    'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-strength'
  );
  if (!values.length) {
    return extractStrengthFromTradenameDisplay(concept);
  }
  if (values.length === 1) {
    return values[0];
  }

  const fromDisplay = extractStrengthFromTradenameDisplay(concept);
  if (fromDisplay) {
    for (const value of values) {
      if (value === fromDisplay) {
        return value;
      }
    }
    return fromDisplay;
  }
  return values[0];
}

function extractTradenameDoseValue(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-typical-dose-size'
    ) {
      return ext.valueString || null;
    }
  }
  return null;
}

function extractTradenameDoseUnit(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-typical-dose-size-uom'
    ) {
      return ext.valueString || null;
    }
  }
  return null;
}

function extractCodeableConceptDisplay(cc) {
  if (!cc) return null;
  const coding = cc.coding || [];
  if (coding.length > 0 && coding[0].display) {
    return coding[0].display;
  }
  if (coding.length > 0 && coding[0].code) {
    return coding[0].code;
  }
  return cc.text || null;
}

function looksLikeGtinOrNumericId(key) {
  const k = String(key || '').trim();
  return /^\d{8,14}$/.test(k);
}
