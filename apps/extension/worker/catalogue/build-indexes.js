function buildNVCIndexes(bundle) {
  if (!bundle || !bundle.entry) {
    console.error('bundle not loaded or no entries');
    return;
  }

  const tradenames = collectTradenameConceptsFromBundle(bundle);
  const lots = buildLotIndexes(collectLotConceptsFromBundle(bundle));
  const mapping = buildLotAgentMappingIndex(bundle);
  const lotResource = bundle.entry.find(
    ({ resource }) =>
      resource.resourceType === 'CodeSystem' &&
      resource.id === 'nvc-vaccine-lot-id'
  )?.resource;
  return {
    ...buildProductIndexes(bundle, tradenames),
    ...lots,
    catalogueInfo: {
      lotCount: Object.keys(lots.lotByCode).length,
      releaseVersion:
        typeof lotResource?.version === 'string'
          ? lotResource.version.trim() || null
          : null,
      releaseDate:
        typeof lotResource?.date === 'string'
          ? lotResource.date.trim() || null
          : null
    },
    lotMappingsByCode: mapping.byCode,
    lotMappingsByNumber: mapping.byNumber
  };
}

function* valueSetConcepts(resource) {
  for (const include of resource.compose?.include || []) {
    yield* include.concept || [];
  }
  yield* resource.expansion?.contains || [];
}

function collectTradenameConceptsFromBundle(bundle) {
  const concepts = [];
  if (!bundle.entry) return concepts;

  for (const entry of bundle.entry) {
    const resource = entry.resource;
    if (!resource || !resource.resourceType) continue;
    if (resource.resourceType === 'ValueSet' && resource.id === 'Tradename') {
      for (const concept of valueSetConcepts(resource)) concepts.push(concept);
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

function buildLotIndexes(concepts) {
  const lotByCode = Object.create(null);
  const lotsByNumber = Object.create(null);
  const conflictingLotNumbers = new Set();
  for (const concept of concepts) {
    const code = normalizeCodeKey(concept.code);
    const numbers = (concept.property || []).filter(
      (p) => p.code === 'lotNumber'
    );
    const validCode = code && !/[\s\x00-\x1f\x7f]/.test(code);
    // A malformed record cannot establish that any of its printed lots are missing.
    if (!validCode || numbers.length > 1) {
      for (const p of numbers)
        conflictingLotNumbers.add(normalizeCodeKey(p.valueString));
      if (!validCode) continue;
    }
    const previous = lotByCode[code] || [];
    if (
      previous.some(
        (record) => JSON.stringify(record) === JSON.stringify(concept)
      )
    )
      continue;
    const number = numbers[0]?.valueString;
    if (previous.length) {
      conflictingLotNumbers.add(normalizeCodeKey(number));
      conflictingLotNumbers.add(
        normalizeCodeKey(extractLotNumber(previous[0]))
      );
    }
    addNvcIndexValue(lotByCode, code, concept);
    if (typeof number === 'string')
      addNvcIndexValue(lotsByNumber, normalizeCodeKey(number), concept);
  }
  return { lotByCode, lotsByNumber, conflictingLotNumbers };
}

function hasForeignCoding(concept, refs = getLotTradenameReferences(concept)) {
  const foreignDin = (concept.property || []).some(
    (p) =>
      p.code === 'drugIdentificationNumber' &&
      [p.valueCoding, ...(p.valueCodeableConcept?.coding || [])].some(
        isForeignNvcDinCoding
      )
  );
  return (
    foreignDin || refs.some((ref) => isForeignNvcTradenameSystem(ref.system))
  );
}

function parseLotAgentMappingConcept(concept) {
  const lotKeys = new Set([normalizeCodeKey(concept.code)]);
  const names = [];
  const dins = new Set();
  for (const property of concept.property || []) {
    const key = normalizeCodeKey(property.code).replace(/[^a-z0-9]/g, '');
    const value =
      property.valueString ||
      property.valueCode ||
      property.valueCoding?.code ||
      extractCodeableConceptDisplay(property.valueCodeableConcept);
    if (!value) continue;
    if (
      [
        'sourcelot',
        'sourcelotnumber',
        'sourcelotcode',
        'lotnumber',
        'lotcode'
      ].includes(key)
    ) {
      lotKeys.add(normalizeCodeKey(value));
    }
    if (key === 'targettradename' || key === 'tradename') {
      names.push(property.valueCoding?.display || value);
    }
    if (key === 'din' || key === 'drugidentificationnumber') {
      const din = exactNvcDin(value);
      if (din) dins.add(din);
    }
  }
  return {
    lotKeys,
    mapped: {
      tradename: commonNvcValue(names) || concept.display,
      dins: [...dins]
    }
  };
}

function buildLotAgentMappingIndex(bundle) {
  const byCode = Object.create(null);
  const byNumber = Object.create(null);
  for (const { resource } of bundle.entry) {
    const identity = [
      resource.id,
      resource.name,
      resource.title,
      resource.url
    ].join(' ');
    if (!/lotagentmapping/i.test(identity)) continue;
    const concepts =
      resource.resourceType === 'CodeSystem'
        ? resource.concept || []
        : resource.resourceType === 'ValueSet'
          ? valueSetConcepts(resource)
          : [];
    for (const concept of concepts) {
      const { lotKeys, mapped } = parseLotAgentMappingConcept(concept);
      addNvcIndexValue(byCode, normalizeCodeKey(concept.code), mapped);
      for (const lotKey of lotKeys) addNvcIndexValue(byNumber, lotKey, mapped);
    }
  }
  return { byCode, byNumber };
}

function extractLotNumber(concept) {
  for (const prop of concept.property || []) {
    if (prop.code === 'lotNumber') {
      return prop.valueString;
    }
  }
  return null;
}

function extractLotExpiry(concept) {
  const properties = concept.property || [];
  // NVC can revise the expiry in either direction. Use the original date
  // only when the record has no current expiry field.
  const expiry =
    properties.find((prop) => prop.code === 'expiryDate') ??
    properties.find((prop) => prop.code === 'originalExpiryDate');
  return expiry?.valueDateTime ?? null;
}

function extractLotDINs(concept) {
  return [
    ...new Set(
      (concept.property || [])
        .filter(({ code }) => code === 'drugIdentificationNumber')
        .flatMap(({ valueCoding, valueString, valueCodeableConcept }) => [
          valueCoding?.code,
          valueString,
          ...(valueCodeableConcept?.coding || []).map(({ code }) => code)
        ])
        .map(exactNvcDin)
        .filter(Boolean)
    )
  ];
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
    for (const coding of cc?.coding?.length ? cc.coding : [null]) {
      refs.push({
        code: coding?.code || '',
        system: coding?.system || '',
        display: coding?.display || cc?.text || '',
        raw: cc?.text || ''
      });
    }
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
    const codings = prop.valueCodeableConcept?.coding;
    for (const coding of codings?.length ? codings : [prop.valueCoding]) {
      refs.push({
        code: coding?.code || '',
        system: coding?.system || '',
        display: coding?.display || prop.valueCodeableConcept?.text || '',
        raw: prop.valueString || ''
      });
    }
  }

  const seen = new Set();
  return refs.filter((ref) => {
    const key = [
      normalizeCodeKey(ref.code),
      ref.system,
      normalizeNameKey(ref.display),
      normalizeNameKey(ref.raw)
    ].join('|');
    if (key === '|||' || seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
