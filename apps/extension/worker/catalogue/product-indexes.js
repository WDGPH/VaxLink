const NVC_EXTENSION = 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/';

function exactNvcGtin(value) {
  return typeof value === 'string' && /^\d{14}$/.test(value) ? value : '';
}

function exactNvcDin(value) {
  return typeof value === 'string' && /^\d{8}$/.test(value) ? value : '';
}

function addNvcIndexValue(index, key, value) {
  if (key) (index[key] ||= []).push(value);
}

function buildProductIndexes(bundle, tradenames, lots) {
  const productsByCode = Object.create(null);
  const productsByDin = Object.create(null);
  const productsByName = Object.create(null);
  const lotsByNumber = Object.create(null);
  const lotsByMappingKey = Object.create(null);
  const gtinsByCode = Object.create(null);
  const seenProducts = new Set();
  for (const concept of tradenames) {
    const code = normalizeCodeKey(concept.code);
    if (!code) continue;
    const genericCodes = [
      ...new Set(
        (concept.extension || [])
          .filter(
            ({ url }) => url === NVC_EXTENSION + 'nvc-linked-generic-concept'
          )
          .flatMap(
            ({ valueCodeableConcept }) => valueCodeableConcept?.coding || []
          )
          .map(({ code }) => normalizeCodeKey(code))
          .filter(Boolean)
      )
    ];
    const names = new Set(
      [
        concept.display,
        ...(concept.designation || []).map(({ value }) => value)
      ]
        .map(normalizeNameKey)
        .filter(Boolean)
    );
    for (const { din, fields } of readNvcDinAssociations(concept)) {
      const info = readTradenameInfo(concept);
      const candidate = {
        code,
        genericCode: genericCodes.length === 1 ? genericCodes[0] : '',
        conflictingGenericCodes: genericCodes.length > 1,
        din,
        presentation: nvcPresentationName(concept, code, info.tradename),
        info: { ...info, ...fields }
      };
      const signature = JSON.stringify([candidate, [...names].sort()]);
      if (seenProducts.has(signature)) continue;
      seenProducts.add(signature);
      addNvcIndexValue(productsByCode, code, candidate);
      addNvcIndexValue(productsByDin, din, candidate);
      for (const name of names)
        addNvcIndexValue(productsByName, name, candidate);
    }
  }
  const seenLots = Object.create(null);
  for (const concept of lots) {
    const lot = extractLotNumber(concept);
    if (typeof lot !== 'string') continue;
    const lotCode = normalizeCodeKey(concept.code);
    const previous = seenLots[lotCode] || [];
    if (
      previous.some(
        (record) => JSON.stringify(record) === JSON.stringify(concept)
      )
    ) {
      continue;
    }
    addNvcIndexValue(seenLots, lotCode, concept);
    addNvcIndexValue(lotsByNumber, normalizeCodeKey(lot), concept);
    addNvcIndexValue(lotsByMappingKey, normalizeLotMapKey(lot), concept);
  }
  for (const { resource } of bundle.entry) {
    if (resource.resourceType !== 'CodeSystem' || resource.id !== 'nvc-gtin') {
      continue;
    }
    for (const concept of resource.concept || []) {
      const code = exactNvcGtin(concept.code);
      const properties = concept.property || [];
      const sourceText = (name) =>
        properties.find(({ code }) => code === name)?.valueString ?? null;
      const brand = sourceText('brand');
      const description = sourceText('shortDescriptionEnglish');
      const packageLevel = sourceText('packageLevel');
      for (const property of properties) {
        if (property.code !== 'drugIdentificationNumber') continue;
        const din = exactNvcDin(property.valueCoding?.code);
        if (din)
          addNvcIndexValue(gtinsByCode, code, {
            din,
            brand,
            description,
            packageLevel
          });
      }
    }
  }
  return {
    productsByCode,
    productsByDin,
    productsByName,
    lotsByNumber,
    lotsByMappingKey,
    gtinsByCode
  };
}

function nvcPresentationName(concept, code, brand) {
  const clinical = concept.designation?.find(
    ({ language, use }) =>
      language === 'en' && use?.code === '900000000000013009'
  )?.value;
  if (!clinical) return brand;
  const name = clinical.replace(/^\[[^\]]+\]\s*/, '');
  if (['6901000087101', '6911000087104', '6951000087100'].includes(code)) {
    return brand + ' (adult)';
  }
  if (
    [
      '6891000087102',
      '6921000087107',
      '6931000087109',
      '6941000087103',
      '51481000087102',
      '60671000087102',
      '58291000087105',
      '58301000087109'
    ].includes(code)
  ) {
    return name;
  }
  return brand;
}

function readNvcDinAssociations(concept) {
  const associations = [];
  // In NVC 1.140 each block of strength and dose fields ends at its DIN.
  // Missing fields in a block must not be taken from a different DIN.
  const emptyFields = { strength: null, dose_value: null, dose_unit: null };
  const fieldNames = {
    'nvc-strength': 'strength',
    'nvc-typical-dose-size': 'dose_value',
    'nvc-typical-dose-size-uom': 'dose_unit'
  };
  let values = {};
  for (const extension of concept.extension || []) {
    if (!extension.url?.startsWith(NVC_EXTENSION)) continue;
    const name = extension.url.slice(NVC_EXTENSION.length);
    if (name === 'nvc-din') {
      for (const coding of extension.valueCodeableConcept?.coding || []) {
        const din = exactNvcDin(coding.code);
        if (!din) continue;
        const fields = { ...emptyFields };
        for (const field of Object.keys(values)) {
          if (values[field].size === 1) [fields[field]] = values[field];
        }
        associations.push({ din, fields });
      }
      values = {};
    } else if (
      Object.hasOwn(fieldNames, name) &&
      typeof extension.valueString === 'string' &&
      extension.valueString.trim()
    ) {
      (values[fieldNames[name]] ||= new Set()).add(
        extension.valueString.trim()
      );
    }
  }
  for (const property of concept.property || []) {
    const name = normalizeCodeKey(property.code);
    if (name !== 'drugidentificationnumber' && name !== 'din') continue;
    for (const value of [
      property.valueCoding?.code,
      property.valueString,
      ...(property.valueCodeableConcept?.coding || []).map(({ code }) => code)
    ]) {
      const din = exactNvcDin(value);
      if (din && !associations.some((entry) => entry.din === din)) {
        associations.push({ din, fields: emptyFields });
      }
    }
  }
  if (associations.length <= 1) {
    return [{ din: associations[0]?.din || '', fields: {} }];
  }
  return associations;
}
