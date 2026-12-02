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
  const gtinsByCode = Object.create(null);
  const seenProducts = new Set();
  for (const concept of tradenames) {
    const code = normalizeCodeKey(concept.code);
    if (!code) continue;
    const genericCode = concept.extension?.find(
      ({ url }) => url === NVC_EXTENSION + 'nvc-linked-generic-concept'
    )?.valueCodeableConcept?.coding?.[0]?.code;
    const names = new Set(
      [
        concept.display,
        ...(concept.designation || []).map(({ value }) => value)
      ]
        .map(normalizeNameKey)
        .filter(Boolean)
    );
    for (const { din, fields } of readNvcDinAssociations(concept)) {
      const candidate = {
        code,
        genericCode: normalizeCodeKey(genericCode),
        din,
        info: { ...readTradenameInfo(concept), ...fields }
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
  for (const concept of lots) {
    const lot = extractLotNumber(concept);
    if (typeof lot === 'string') {
      addNvcIndexValue(lotsByNumber, normalizeCodeKey(lot), concept);
    }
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
    gtinsByCode
  };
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
