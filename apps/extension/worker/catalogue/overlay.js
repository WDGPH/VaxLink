const OVERLAY_BASE = 'https://phiz.ca/fhir/CodeSystem/';
const OVERLAY_LOT =
  'https://nvc-cnv.canada.ca/fhir/v2/CodeSystem/nvc-vaccine-lot-id';
const OVERLAY_TARGET = NVC_EXTENSION + 'nvc-linked-tradename-concept';
const overlayPackageFields = [
  'brand',
  'brandFrench',
  'shortDescriptionEnglish',
  'shortDescriptionFrench',
  'packageLevel',
  'rxDosageForm',
  'size',
  'sizeUOM',
  'totalUnits'
];

function overlayRequire(condition, message) {
  if (!condition) throw new Error(message);
}

function overlayText(value) {
  return (
    typeof value === 'string' && value.trim() === value && value.length > 0
  );
}

function readOverlayRecord(concept, resource, kind) {
  const identifier = concept.code;
  const isGtin = kind === 'gtin';
  const types = {
    drugIdentificationNumber: 'Coding',
    intent: 'code',
    reviewStatus: 'code',
    evidenceSource: 'string',
    evidenceReference: 'string',
    reviewedNvcVersion: 'string',
    verifiedOn: 'dateTime',
    expectedTradename: 'Coding',
    expectedGeneric: 'Coding',
    ...(isGtin
      ? {
          ...Object.fromEntries(
            overlayPackageFields.map((key) => [key, 'string'])
          ),
          legacyNvcVersion: 'string'
        }
      : { sourceLot: 'Coding', lotNumber: 'string' })
  };
  overlayRequire(
    overlayText(identifier) &&
      !/\s/.test(identifier) &&
      (!isGtin ||
        (exactNvcGtin(identifier) &&
          !/^0+$/.test(identifier) &&
          VaxLinkGS1Parser.isRetailBarcode(identifier))),
    'Invalid identifier or GTIN check digit'
  );
  overlayRequire(
    overlayText(concept.definition) &&
      Array.isArray(concept.property) &&
      !concept.concept &&
      !concept.modifierExtension,
    'Missing explanation or unsupported concept structure'
  );
  const properties = Object.create(null);
  for (const property of concept.property) {
    const key = property?.code;
    overlayRequire(
      Object.hasOwn(types, key) && !property.modifierExtension,
      'Unsupported concept property'
    );
    const type = types[key];
    const definitions = resource.property?.filter((p) => p?.code === key);
    overlayRequire(
      definitions?.length === 1 && definitions[0].type === type,
      'Missing or incorrect property definition for ' + key
    );
    const field = 'value' + type[0].toUpperCase() + type.slice(1);
    const value = property[field];
    overlayRequire(
      Object.keys(property).filter((k) => k.startsWith('value')).length === 1,
      'Expected one value for ' + key
    );
    let code = value;
    if (type === 'Coding') {
      const system =
        key === 'drugIdentificationNumber'
          ? NVC_DIN_SYSTEM
          : key === 'sourceLot'
            ? OVERLAY_LOT
            : NVC_SCT_EDITION;
      overlayRequire(
        value?.system === system,
        'Incorrect coding system for ' + key
      );
      code = value.code;
    }
    overlayRequire(overlayText(code), 'Missing value for ' + key);
    if (key === 'verifiedOn')
      overlayRequire(
        /^\d{4}-\d{2}-\d{2}$/.test(code) &&
          Number.isFinite(Date.parse(code)) &&
          new Date(code).toISOString().slice(0, 10) === code,
        'Invalid verification date'
      );
    (properties[key] ||= []).push(code);
    overlayRequire(
      properties[key].length === 1 ||
        ['expectedTradename', 'evidenceReference', 'legacyNvcVersion'].includes(
          key
        ),
      'Duplicate ' + key
    );
  }
  const first = (key) => properties[key]?.[0];
  const extensions = concept.extension ?? [];
  overlayRequire(
    Array.isArray(extensions) &&
      extensions.length <= 1 &&
      extensions.every(
        (ext) =>
          ext?.url === OVERLAY_TARGET &&
          !ext.extension &&
          Object.keys(ext).filter((key) => key.startsWith('value')).length ===
            1 &&
          Array.isArray(ext.valueCodeableConcept?.coding) &&
          ext.valueCodeableConcept.coding.length === 1 &&
          !ext.modifierExtension
      ),
    'Unsupported or duplicate tradename association'
  );
  const target = extensions[0]?.valueCodeableConcept.coding[0];
  overlayRequire(
    !extensions.length ||
      (target?.system === NVC_SCT_EDITION &&
        /^\d+$/.test(target.code) &&
        overlayText(target.code)),
    'Invalid tradename reference'
  );
  const din = first('drugIdentificationNumber');
  const intent = first('intent');
  const expectedCodes = properties.expectedTradename || [];
  overlayRequire(
    exactNvcDin(din) &&
      first('reviewStatus') &&
      first('evidenceSource') &&
      first('evidenceReference') &&
      first('reviewedNvcVersion'),
    'Missing DIN or review evidence'
  );
  overlayRequire(
    isGtin
      ? ['addition', 'disambiguation'].includes(intent)
      : intent === 'correction',
    'Unsupported mapping intent'
  );
  overlayRequire(
    intent === 'addition' || target,
    'Expected a reviewed tradename'
  );
  overlayRequire(
    !first('expectedGeneric') ||
      (target && /^\d+$/.test(first('expectedGeneric'))),
    'Invalid expected generic concept'
  );
  overlayRequire(
    expectedCodes.every((code) => /^\d+$/.test(code)) &&
      new Set(expectedCodes).size === expectedCodes.length,
    'Invalid expected tradename list'
  );
  overlayRequire(
    isGtin ||
      (first('sourceLot') === identifier &&
        first('lotNumber') &&
        expectedCodes.length),
    'Missing exact source lot or expected associations'
  );
  overlayRequire(
    !first('legacyNvcVersion') ||
      (intent === 'disambiguation' && expectedCodes.includes(target.code)),
    'Historical packages require a reviewed candidate set'
  );
  return {
    kind,
    identifier,
    din,
    intent,
    tradename: target?.code || null,
    expectedCodes,
    expectedGeneric: first('expectedGeneric'),
    lotNumber: first('lotNumber'),
    legacyVersions: properties.legacyNvcVersion || [],
    reviewStatus: first('reviewStatus'),
    packaging: Object.fromEntries(
      overlayPackageFields
        .filter((key) => first(key))
        .map((key) => [key, first(key)])
    )
  };
}

function readCatalogueOverlay(bundle, result) {
  const ids = ['vaxlink-gtin', 'vaxlink-lot-associations'];
  overlayRequire(
    bundle?.resourceType === 'Bundle' &&
      bundle.id === 'vaxlink-catalogue-overlay' &&
      bundle.type === 'collection' &&
      !bundle.modifierExtension &&
      Array.isArray(bundle.entry) &&
      bundle.entry.length === ids.length,
    'Invalid or missing catalogue overlay'
  );
  const resources = ids.map(
    (id) => bundle.entry.find((e) => e?.resource?.id === id)?.resource
  );
  overlayRequire(
    resources.every(
      (resource, i) =>
        resource?.resourceType === 'CodeSystem' &&
        resource.url === OVERLAY_BASE + ids[i] &&
        resource.content === 'complete' &&
        resource.status === 'active' &&
        overlayText(resource.publisher) &&
        !resource.modifierExtension &&
        !resource.supplements &&
        /^\d+\.\d+\.\d+$/.test(resource.version) &&
        resource.version === resources[0].version &&
        Array.isArray(resource.property) &&
        (resource.concept === undefined || Array.isArray(resource.concept))
    ),
    'Invalid overlay CodeSystem or version'
  );
  result.version = resources[0].version;
  for (const [i, resource] of resources.entries()) {
    const kind = i === 0 ? 'gtin' : 'lot';
    const counts = new Map();
    for (const concept of resource.concept || [])
      counts.set(concept?.code, (counts.get(concept?.code) || 0) + 1);
    for (const concept of resource.concept || []) {
      try {
        overlayRequire(counts.get(concept?.code) === 1, 'Duplicate identifier');
        const record = readOverlayRecord(concept, resource, kind);
        result.records.push(record);
      } catch (error) {
        result.issues.push(
          kind +
            ' ' +
            (concept?.code || '(missing code)') +
            ': ' +
            error.message
        );
        result.records.push({
          kind,
          identifier: concept?.code,
          upstreamState: 'not_assessable',
          detail: error.message,
          applied: false
        });
      }
    }
  }
}
