const OVERLAY_BASE = 'https://phiz.ca/fhir/CodeSystem/';
const OVERLAY_LOT =
  'https://nvc-cnv.canada.ca/fhir/v2/CodeSystem/nvc-vaccine-lot-id';
const OVERLAY_TARGET = NVC_EXTENSION + 'nvc-linked-tradename-concept';
// Reviewed products the NVC does not publish, such as diagnostic biologics.
const OVERLAY_PRODUCTS = OVERLAY_BASE + 'vaxlink-products';
const OVERLAY_PRODUCT_CODE = /^product-(?!000)\d{3}$/;
const OVERLAY_SNOMED = 'http://snomed.info/sct';
const overlayProductFields = {
  genericName: 'generic_name',
  manufacturer: 'manufacturer',
  route: 'route',
  strength: 'strength',
  doseValue: 'dose_value',
  doseUnit: 'dose_unit'
};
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

function validOverlayGtin(gtin) {
  return (
    exactNvcGtin(gtin) &&
    !/^0+$/.test(gtin) &&
    VaxLinkGS1Parser.isRetailBarcode(gtin)
  );
}

// Compare dotted numeric components, so 1.99 precedes 1.100.
const compareNvcVersions = new Intl.Collator('en', { numeric: true }).compare;
const nvcRelease = /^\d+(?:\.\d+)+$/;

function overlayVersions(nvcVersions, release) {
  overlayRequire(nvcVersions, 'Missing NVC release intervals');
  const known = typeof release === 'string' && nvcRelease.test(release);
  let inRange = false;
  let previous;
  for (const interval of nvcVersions.split(',')) {
    const match = /^(\d+(?:\.\d+)+)(?:-(\d+(?:\.\d+)+)|(\+))?$/.exec(
      interval.trim()
    );
    overlayRequire(match, 'Invalid NVC release interval');
    const [, start, end = start, open] = match;
    overlayRequire(
      (previous === undefined ||
        (previous && compareNvcVersions(previous, start) < 0)) &&
        compareNvcVersions(start, end) <= 0,
      'NVC release intervals must be ordered and disjoint'
    );
    previous = open ? null : end;
    if (
      known &&
      compareNvcVersions(release, start) >= 0 &&
      (open || compareNvcVersions(release, end) <= 0)
    )
      inRange = true;
  }
  return {
    nvcVersions,
    inRange,
    afterRange:
      known && previous !== null && compareNvcVersions(release, previous) > 0
  };
}

function readOverlayRecord(concept, resource, kind, release) {
  const identifier = concept.code;
  const isGtin = kind === 'gtin';
  const isProduct = kind === 'product';
  const types = {
    drugIdentificationNumber: 'Coding',
    intent: 'code',
    nvcVersions: 'string',
    ...(isProduct
      ? {
          genericConcept: 'Coding',
          ...Object.fromEntries(
            Object.keys(overlayProductFields).map((key) => [key, 'string'])
          )
        }
      : { expectedTradename: 'Coding', expectedGeneric: 'Coding' }),
    ...(isGtin
      ? Object.fromEntries(overlayPackageFields.map((key) => [key, 'string']))
      : kind === 'lot'
        ? { sourceLot: 'Coding', lotNumber: 'string' }
        : {})
  };
  overlayRequire(
    overlayText(identifier) &&
      !/\s/.test(identifier) &&
      (!isGtin || validOverlayGtin(identifier)) &&
      (!isProduct || OVERLAY_PRODUCT_CODE.test(identifier)),
    'Invalid identifier or GTIN check digit'
  );
  overlayRequire(
    overlayText(concept.definition ?? concept.display) &&
      Array.isArray(concept.property) &&
      !concept.concept &&
      !concept.modifierExtension,
    'Missing display or definition, or unsupported concept structure'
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
            : key === 'genericConcept'
              ? OVERLAY_SNOMED
              : NVC_SCT_EDITION;
      overlayRequire(
        value?.system === system,
        'Incorrect coding system for ' + key
      );
      code = value.code;
    }
    overlayRequire(overlayText(code), 'Missing value for ' + key);
    (properties[key] ||= []).push(code);
    overlayRequire(
      properties[key].length === 1 || key === 'expectedTradename',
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
  // A GTIN or lot addition may name a reviewed local product instead.
  const localTarget =
    target?.system === OVERLAY_PRODUCTS &&
    typeof target.code === 'string' &&
    OVERLAY_PRODUCT_CODE.test(target.code);
  overlayRequire(
    !extensions.length ||
      localTarget ||
      (target?.system === NVC_SCT_EDITION &&
        /^\d+$/.test(target.code) &&
        overlayText(target.code)),
    'Invalid tradename reference'
  );
  const din = first('drugIdentificationNumber');
  const intent = first('intent');
  const expectedCodes = properties.expectedTradename || [];
  const expectedGeneric = first('expectedGeneric');
  const versions = overlayVersions(first('nvcVersions'), release);
  overlayRequire(
    expectedCodes.every((code) => /^\d+$/.test(code)) &&
      new Set(expectedCodes).size === expectedCodes.length,
    'Invalid expected tradename list'
  );
  if (kind === 'presentation') {
    overlayRequire(
      !target &&
        /^\d+$/.test(expectedGeneric) &&
        (intent === 'equivalence'
          ? exactNvcDin(din) && expectedCodes.length >= 2
          : ['adult-label', 'clinical-label'].includes(intent) &&
            !din &&
            expectedCodes.length),
      'Invalid presentation rule'
    );
    return {
      identifier,
      intent,
      din,
      expectedCodes,
      expectedGeneric,
      ...versions
    };
  }
  overlayRequire(exactNvcDin(din), 'Missing or invalid DIN');
  if (isProduct) {
    const genericCode = first('genericConcept');
    overlayRequire(
      intent === 'addition' &&
        !target &&
        overlayText(concept.display) &&
        /^\d+$/.test(genericCode || ''),
      'Invalid local product'
    );
    return {
      kind,
      identifier,
      din,
      intent,
      display: concept.display,
      genericCode,
      info: Object.fromEntries(
        Object.entries(overlayProductFields).map(([key, field]) => [
          field,
          first(key) || null
        ])
      ),
      ...versions
    };
  }
  overlayRequire(
    intent === 'addition' ||
      intent === (isGtin ? 'disambiguation' : 'correction'),
    'Unsupported mapping intent'
  );
  overlayRequire(
    !localTarget || intent === 'addition',
    'Only additions can name a local product'
  );
  overlayRequire(
    (isGtin && intent === 'addition') || target,
    'Expected a reviewed tradename'
  );
  // A local product records its own generic, so its rules cannot restate it.
  overlayRequire(
    !expectedGeneric ||
      (target && !localTarget && /^\d+$/.test(expectedGeneric)),
    'Invalid expected generic concept'
  );
  const lotNumber = first('lotNumber');
  if (!isGtin && intent === 'addition') {
    overlayRequire(
      /^addition-(?!000)\d{3}$/.test(identifier) &&
        lotNumber &&
        /^[\x20-\x7e]{1,20}$/.test(lotNumber) &&
        (localTarget || expectedGeneric) &&
        !first('sourceLot') &&
        !expectedCodes.length,
      'Invalid local lot addition'
    );
  } else if (!isGtin) {
    overlayRequire(
      first('sourceLot') === identifier && lotNumber && expectedCodes.length,
      'Missing exact source lot or expected associations'
    );
  }
  overlayRequire(
    intent !== 'disambiguation' || expectedCodes.includes(target.code),
    'Package corrections require a reviewed candidate set'
  );
  return {
    kind,
    identifier,
    din,
    intent,
    tradename: target?.code || null,
    expectedCodes,
    expectedGeneric,
    lotNumber,
    ...versions,
    packaging: Object.fromEntries(
      overlayPackageFields
        .filter((key) => first(key))
        .map((key) => [key, first(key)])
    )
  };
}

function readCatalogueOverlay(bundle, release) {
  const kinds = {
    'vaxlink-gtin': 'gtin',
    'vaxlink-lot-associations': 'lot',
    'vaxlink-presentations': 'presentation',
    'vaxlink-products': 'product'
  };
  const ids = Object.keys(kinds);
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
  const result = {
    version: resources[0].version,
    issues: [],
    records: [],
    presentations: [],
    products: []
  };
  for (const resource of resources) {
    const kind = kinds[resource.id];
    const counts = new Map();
    for (const concept of resource.concept || [])
      counts.set(concept?.code, (counts.get(concept?.code) || 0) + 1);
    for (const concept of resource.concept || []) {
      try {
        overlayRequire(counts.get(concept?.code) === 1, 'Duplicate identifier');
        const record = readOverlayRecord(concept, resource, kind, release);
        if (kind === 'presentation') {
          const keys = record.din ? [record.din] : record.expectedCodes;
          for (const key of keys) result.presentations.push({ ...record, key });
        } else if (kind === 'product') result.products.push(record);
        else result.records.push(record);
      } catch (error) {
        result.issues.push(
          kind +
            ' ' +
            (concept?.code || '(missing code)') +
            ': ' +
            error.message
        );
        // Rules that name a rejected product fail on their own reference.
        if (kind === 'presentation' || kind === 'product') continue;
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
  return result;
}

async function needsPresentationEvidence(row) {
  if (row.nvc_product_status) return false;
  const dins = [row.din, row.drug_code, row.name]
    .map(globalThis.VaxLinkPanoramaAgentMapping.savedDin)
    .filter(Boolean);
  if (!dins.length && !exactNvcGtin(row.gtin)) return false;
  // The packaged disambiguations are available even without a cached NVC.
  let overlay = nvcIndexes.overlay;
  try {
    overlay ??= readCatalogueOverlay(await loadPackagedCatalogueOverlay());
  } catch {
    return true;
  }
  if (overlay.issues.length || !overlay.records.length) return true;
  const pkg = overlay.records.find(
    (r) => r.kind === 'gtin' && r.identifier === row.gtin
  );
  if (pkg) dins.push(pkg.din);
  return overlay.records.some(
    (r) =>
      dins.includes(r.din) &&
      (r.intent === 'disambiguation' || r.expectedCodes.length > 1)
  );
}
