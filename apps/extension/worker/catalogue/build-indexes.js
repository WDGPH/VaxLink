function buildNVCIndexes(bundle) {
  bgLog('buildNVCIndexes called');
  if (!bundle || !bundle.entry) {
    console.error('bundle not loaded or no entries');
    return;
  }

  bgLog('bundle has', bundle.entry.length, 'entries');

  const tradenames = collectTradenameConceptsFromBundle(bundle);
  const lots = collectLotConceptsFromBundle(bundle);
  const lotAgentRows = collectLotAgentMappingRowsFromBundle(bundle);

  bgLog('Collected', tradenames.length, 'tradename concepts');
  bgLog('Collected', lots.length, 'lot concepts');
  bgLog('Collected', lotAgentRows.length, 'lot-agent mapping rows');

  // Index tradenames by code and by DIN
  const tradenameByCode = Object.create(null);
  const tradenameByDin = Object.create(null);
  const tradenameByName = Object.create(null);

  for (const concept of tradenames) {
    const codeKey = normalizeCodeKey(concept.code);
    if (codeKey) {
      const existingByCode = tradenameByCode[codeKey];
      if (
        !existingByCode ||
        conceptRichness(concept) >= conceptRichness(existingByCode)
      ) {
        tradenameByCode[codeKey] = concept;
      }
    }
    const din = extractTradenameDIN(concept);
    const dinKey = normalizeDinKey(din);
    if (dinKey) {
      const existingByDin = tradenameByDin[dinKey];
      if (
        !existingByDin ||
        conceptRichness(concept) >= conceptRichness(existingByDin)
      ) {
        tradenameByDin[dinKey] = concept;
      }
    }
    indexTradenameNames(tradenameByName, concept);
  }

  bgLog('Indexed', Object.keys(tradenameByCode).length, 'tradenames by code');
  bgLog('Indexed', Object.keys(tradenameByDin).length, 'tradenames by DIN');
  bgLog('Indexed', Object.keys(tradenameByName).length, 'tradenames by name');

  // Index lots by lot number and by code
  const lotByLotNumber = Object.create(null);
  const lotByCode = Object.create(null);
  const lotByCodePrefix = Object.create(null);

  for (const concept of lots) {
    const codeKey = normalizeCodeKey(concept.code);
    if (!codeKey || /[\s\x00-\x1f\x7f]/.test(codeKey)) continue;
    lotByCode[codeKey] = concept;
    const underscoreIdx = codeKey.indexOf('_');
    const prefix =
      underscoreIdx > 0 ? codeKey.substring(0, underscoreIdx) : codeKey;
    if (prefix && !lotByCodePrefix[prefix]) {
      lotByCodePrefix[prefix] = concept;
    }
    const lotNumber = extractLotNumber(concept);
    if (lotNumber) {
      lotByLotNumber[normalizeCodeKey(lotNumber)] = concept;
    }
  }

  bgLog('Indexed', Object.keys(lotByLotNumber).length, 'lots by lot number');
  bgLog('Indexed', Object.keys(lotByCode).length, 'lots by code');
  const lotAgentMappingByLot = buildLotAgentMappingIndex(lotAgentRows);
  bgLog(
    'Indexed',
    Object.keys(lotAgentMappingByLot).length,
    'lot-agent mappings by lot key'
  );

  const lotResource = bundle.entry.find(
    ({ resource }) =>
      resource.resourceType === 'CodeSystem' &&
      resource.id === 'nvc-vaccine-lot-id'
  )?.resource;
  return {
    catalogueInfo: {
      lotCount: Object.keys(lotByCode).length,
      releaseVersion:
        typeof lotResource?.version === 'string'
          ? lotResource.version.trim() || null
          : null,
      releaseDate:
        typeof lotResource?.date === 'string'
          ? lotResource.date.trim() || null
          : null
    },
    tradenameByCode,
    tradenameByDin,
    tradenameByName,
    tradenameConceptsArray: tradenames,
    lotByLotNumber,
    lotByCode,
    lotByCodePrefix,
    lotAgentMappingByLot
  };
}

function collectTradenameConceptsFromBundle(bundle) {
  const concepts = [];
  if (!bundle.entry) return concepts;

  for (const entry of bundle.entry) {
    const resource = entry.resource;
    if (!resource || !resource.resourceType) continue;
    if (resource.resourceType === 'ValueSet' && resource.id === 'Tradename') {
      for (const include of resource.compose?.include || []) {
        concepts.push(...(include.concept || []));
      }
      for (const item of resource.expansion?.contains || []) {
        concepts.push(item);
      }
    } else if (resource.resourceType === 'CodeSystem') {
      const idKey = normalizeCodeKey(resource.id);
      const titleKey = normalizeCodeKey(resource.title);
      const nameKey = normalizeCodeKey(resource.name);
      const urlKey = normalizeCodeKey(resource.url);
      const looksLikeTradename =
        idKey.includes('tradename') ||
        titleKey.includes('tradename') ||
        nameKey.includes('tradename') ||
        urlKey.includes('tradename');
      if (looksLikeTradename) {
        concepts.push(...(resource.concept || []));
      }
    }
  }
  return concepts;
}

function collectLotConceptsFromBundle(bundle) {
  const concepts = [];
  if (!bundle.entry) return concepts;

  for (const entry of bundle.entry) {
    const resource = entry.resource;
    if (
      resource.resourceType === 'CodeSystem' &&
      resource.id === 'nvc-vaccine-lot-id'
    ) {
      concepts.push(...(resource.concept || []));
    }
  }
  return concepts;
}

function collectLotAgentMappingRowsFromBundle(bundle) {
  const rows = [];
  if (!bundle.entry) return rows;

  for (const entry of bundle.entry) {
    const resource = entry.resource;
    if (!resource || !resource.resourceType) continue;
    const identity = normalizeCodeKey(
      [resource.id, resource.name, resource.title, resource.url]
        .filter(Boolean)
        .join(' ')
    );
    if (!identity.includes('lotagentmapping')) {
      continue;
    }

    if (resource.resourceType === 'CodeSystem') {
      for (const concept of resource.concept || []) {
        rows.push({ concept, sourceType: 'codesystem' });
      }
      continue;
    }

    if (resource.resourceType === 'ValueSet') {
      for (const include of resource.compose?.include || []) {
        for (const concept of include.concept || []) {
          rows.push({ concept, sourceType: 'valueset-compose' });
        }
      }
      for (const concept of resource.expansion?.contains || []) {
        rows.push({ concept, sourceType: 'valueset-expansion' });
      }
    }
  }
  return rows;
}

function normalizeLotMapKey(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .trim();
}

function readPropertyScalar(prop) {
  if (!prop || typeof prop !== 'object') return '';
  if (prop.valueString !== undefined) return String(prop.valueString);
  if (prop.valueCode !== undefined) return String(prop.valueCode);
  if (prop.valueDateTime !== undefined) return String(prop.valueDateTime);
  if (prop.valueInteger !== undefined) return String(prop.valueInteger);
  if (prop.valueDecimal !== undefined) return String(prop.valueDecimal);
  if (prop.valueBoolean !== undefined) return String(prop.valueBoolean);
  if (prop.valueCoding)
    return prop.valueCoding.display || prop.valueCoding.code || '';
  if (prop.valueCodeableConcept)
    return extractCodeableConceptDisplay(prop.valueCodeableConcept) || '';
  return '';
}

function normalizeMappingPropKey(value) {
  return normalizeCodeKey(value).replace(/[^a-z0-9]/g, '');
}

function parseLotAgentMappingConcept(concept) {
  if (!concept || typeof concept !== 'object') {
    return null;
  }

  const lotKeys = [];
  const addLotKey = (value) => {
    const key = normalizeLotMapKey(value);
    if (!key) return;
    if (!lotKeys.includes(key)) lotKeys.push(key);
  };

  const mapped = {
    tradename: '',
    generic_name: '',
    disease: '',
    antigen: '',
    manufacturer: '',
    route: '',
    strength: '',
    dose_value: '',
    dose_unit: '',
    din: ''
  };

  addLotKey(concept.code || '');
  if (!mapped.tradename && concept.display) {
    mapped.tradename = concept.display;
  }

  for (const prop of concept.property || []) {
    const key = normalizeMappingPropKey(prop.code);
    const value = readPropertyScalar(prop);
    if (!key || !value) continue;

    if (
      (key.includes('source') || key.includes('lot')) &&
      key.includes('lot')
    ) {
      addLotKey(value);
    }

    if (key.includes('target') && key.includes('tradename'))
      mapped.tradename = value;
    else if (key.includes('tradename') && !mapped.tradename)
      mapped.tradename = value;
    else if (key.includes('generic')) mapped.generic_name = value;
    else if (key.includes('disease')) mapped.disease = value;
    else if (key.includes('antigen')) mapped.antigen = value;
    else if (key.includes('manufacturer')) mapped.manufacturer = value;
    else if (key.includes('route')) mapped.route = value;
    else if (key.includes('strength')) mapped.strength = value;
    else if (
      key.includes('dose') &&
      (key.includes('unit') || key.includes('uom'))
    )
      mapped.dose_unit = value;
    else if (key.includes('dose')) mapped.dose_value = value;
    else if (key === 'din' || key.includes('drugidentificationnumber'))
      mapped.din = value;
  }

  if (!lotKeys.length) {
    return null;
  }

  return { lotKeys, mapped };
}

function buildLotAgentMappingIndex(rows) {
  const index = {};
  for (const row of rows || []) {
    const parsed = parseLotAgentMappingConcept(row?.concept);
    if (!parsed) continue;
    for (const lotKey of parsed.lotKeys) {
      if (!index[lotKey]) {
        index[lotKey] = { ...parsed.mapped };
        continue;
      }
      mergeDefinedVaccineFields(index[lotKey], parsed.mapped);
      if (parsed.mapped.din && !index[lotKey].din) {
        index[lotKey].din = parsed.mapped.din;
      }
    }
  }
  return index;
}

function extractLotNumber(concept) {
  for (const prop of concept.property || []) {
    if (prop.code === 'lotNumber') {
      return prop.valueString;
    }
  }
  return null;
}

function extractLotDIN(concept) {
  for (const prop of concept.property || []) {
    if (prop.code === 'drugIdentificationNumber') {
      const valueCoding = prop.valueCoding;
      if (valueCoding) {
        return valueCoding.code || valueCoding.display || null;
      }
      if (prop.valueString) return prop.valueString;
      if (prop.valueCodeableConcept)
        return extractCodeableConceptDisplay(prop.valueCodeableConcept);
    }
  }
  return null;
}

function extractLotExpiry(concept) {
  for (const prop of concept.property || []) {
    if (prop.code === 'expiryDate' || prop.code === 'originalExpiryDate') {
      return prop.valueDateTime;
    }
  }
  return null;
}

function extractLotManufacturer(concept) {
  // First try extensions (market authorization holder)
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-to-market-authorization-holder'
    ) {
      return extractCodeableConceptDisplay(ext.valueCodeableConcept);
    }
  }
  // Then try properties
  for (const prop of concept.property || []) {
    if (prop.code === 'manufacturer') {
      const valueCoding = prop.valueCoding;
      if (valueCoding) {
        return valueCoding.display || valueCoding.code;
      }
    }
  }
  return null;
}

function getLotTradenameReferences(concept) {
  const refs = [];
  for (const ext of concept.extension || []) {
    const url = normalizeCodeKey(ext.url);
    if (
      !url.includes('linked-tradename-concept') &&
      !url.endsWith('/tradename')
    ) {
      continue;
    }
    const cc = ext.valueCodeableConcept || null;
    const coding = cc?.coding?.[0] || null;
    refs.push({
      code: coding?.code || '',
      display: coding?.display || cc?.text || '',
      raw: cc?.text || ''
    });
  }

  for (const prop of concept.property || []) {
    const code = normalizeCodeKey(prop.code);
    if (
      code !== 'tradename' &&
      code !== 'trade name' &&
      code !== 'tradenamecode'
    ) {
      continue;
    }
    const coding =
      prop.valueCoding || prop.valueCodeableConcept?.coding?.[0] || null;
    refs.push({
      code: coding?.code || '',
      display: coding?.display || prop.valueCodeableConcept?.text || '',
      raw: prop.valueString || ''
    });
  }

  const seen = new Set();
  return refs.filter((ref) => {
    const key = [
      normalizeCodeKey(ref.code),
      normalizeNameKey(ref.display),
      normalizeNameKey(ref.raw)
    ].join('|');
    if (!key || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function extractTradenameDIN(concept) {
  for (const ext of concept.extension || []) {
    if (
      ext.url ===
      'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-din'
    ) {
      const cc = ext.valueCodeableConcept;
      if (cc && cc.coding && cc.coding[0]) {
        return cc.coding[0].code || cc.coding[0].display;
      }
    }
  }
  for (const prop of concept.property || []) {
    const code = normalizeCodeKey(prop.code);
    if (code === 'drugidentificationnumber' || code === 'din') {
      if (prop.valueCoding)
        return prop.valueCoding.code || prop.valueCoding.display || null;
      if (prop.valueString) return prop.valueString;
      if (prop.valueCodeableConcept)
        return extractCodeableConceptDisplay(prop.valueCodeableConcept);
    }
  }
  return null;
}
