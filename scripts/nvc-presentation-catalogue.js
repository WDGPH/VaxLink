import { parsePresentation } from './nvc-presentation-parser.js';

const extensionRoot = 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/';
const dinSystem = 'http://hl7.org/fhir/NamingSystem/ca-hc-din';
const fsn = '900000000000003001';
const synonym = '900000000000013009';

const gs1Fields = [
  'drugIdentificationNumber',
  'brand',
  'brandFrench',
  'packageLevel',
  'shortDescriptionEnglish',
  'shortDescriptionFrench',
  'rxDosageForm',
  'size',
  'sizeUOM',
  'totalUnits'
];
const dinFields = {
  'nvc-strength': 'nvcStrength',
  'nvc-typical-dose-size': 'clinicalDoseSize',
  'nvc-typical-dose-size-uom': 'clinicalDoseUnit'
};

const unique = (values) => [...new Set(values)];
const list = (values) => (Array.isArray(values) ? values.filter(Boolean) : []);
const extension = (item, name) =>
  list(item.extension).filter(({ url }) => url === extensionRoot + name);
const codings = (values) =>
  values.flatMap((item) => list(item.valueCodeableConcept?.coding));
const readDin = (coding) =>
  coding?.system === dinSystem &&
  typeof coding.code === 'string' &&
  /^\d{8}$/.test(coding.code)
    ? coding.code
    : '';
const evidence = (attribute, value, source, raw = value) => ({
  attribute,
  value,
  source,
  raw
});
function tally(values) {
  const counts = Object.create(null);
  for (const value of values) counts[value] = (counts[value] || 0) + 1;
  return counts;
}
const multiplicity = (values) => ({
  zero: values.filter((value) => value === 0).length,
  one: values.filter((value) => value === 1).length,
  multiple: values.filter((value) => value > 1).length
});
const validGtin = (code) =>
  typeof code === 'string' &&
  /^\d{14}$/.test(code) &&
  code !== '00000000000000' &&
  [...code].reduce(
    (sum, digit, i) => sum + Number(digit) * (i % 2 ? 1 : 3),
    0
  ) %
    10 ===
    0;

function designations(concept, resource) {
  const names = list(concept.designation).filter(
    ({ language, use, value }) =>
      (language === 'en' || language === 'fr') &&
      use?.system === 'http://snomed.info/sct' &&
      [fsn, synonym].includes(use.code) &&
      typeof value === 'string'
  );
  return names.flatMap(({ language, use, value }) =>
    parsePresentation(
      value,
      `${resource}.${concept.code}.designation.${language}.${use.code}`
    )
  );
}

function dinBlocks(concept) {
  const blocks = [];
  let fields = [];
  let previous;
  for (const item of list(concept.extension)) {
    if (!item.url?.startsWith(extensionRoot)) continue;
    const name = item.url.slice(extensionRoot.length);
    const source = `Tradename.${concept.code}.${name}`;
    if (Object.hasOwn(dinFields, name)) {
      previous = undefined;
      if (typeof item.valueString === 'string' && item.valueString.trim()) {
        fields.push(
          evidence(
            dinFields[name],
            item.valueString.trim(),
            source,
            item.valueString
          )
        );
      }
    } else if (name === 'nvc-din') {
      // In v1.140 a DIN closes its strength/dose block. Routes follow the DIN.
      const dins = unique(codings([item]).map(readDin).filter(Boolean));
      previous = { dins, fields };
      blocks.push(previous);
      fields = [];
    } else if (name === 'nvc-route-of-admin') {
      for (const { code, display } of codings([item])) {
        if (code) {
          (previous?.fields || fields).push(
            evidence('nvcRoute', code, source, display || code)
          );
        }
      }
    }
  }
  return blocks.length ? blocks : [{ dins: [''], fields }];
}

function readCandidate(concept, generics) {
  const statuses = unique(
    extension(concept, 'nvc-concept-status').map((item) => item.valueString)
  );
  const status =
    statuses.length === 1 && ['active', 'inactive'].includes(statuses[0])
      ? statuses[0]
      : 'unknown';
  const regulatoryStatuses = unique(
    codings(extension(concept, 'nvc-product-status'))
      .map(({ code }) => code)
      .filter(Boolean)
  );
  const genericCodes = unique(
    codings(extension(concept, 'nvc-linked-generic-concept'))
      .map(({ code }) => code)
      .filter(Boolean)
  );
  const generic =
    genericCodes.length === 1 ? generics.get(genericCodes[0]) : null;
  const suppliers = codings(
    extension(concept, 'nvc-linked-to-market-authorization-holder')
  );
  const shared = [
    ...designations(concept, 'Tradename'),
    ...(generic
      ? designations(generic, 'Generic').filter(
          ({ attribute }) => attribute === 'formulation'
        )
      : []),
    ...suppliers
      .filter(({ display }) => display)
      .map(({ display }) =>
        evidence(
          'supplier',
          display,
          `Tradename.${concept.code}.nvc-linked-to-market-authorization-holder`
        )
      )
  ];
  const fullName = list(concept.designation).find(
    ({ language, use, value }) =>
      language === 'en' &&
      use?.system === 'http://snomed.info/sct' &&
      use.code === fsn &&
      typeof value === 'string'
  )?.value;
  const supplier =
    suppliers.length === 1 &&
    typeof suppliers[0].display === 'string' &&
    suppliers[0].display.replace(/ \(supplier\)$/i, '').toLowerCase();
  const name = fullName?.replace(/ \(real clinical drug\)$/i, '').toLowerCase();
  const clinicalName =
    supplier && name?.endsWith(' ' + supplier)
      ? name.slice(0, -supplier.length - 1)
      : null;

  const blocks = dinBlocks(concept);
  return unique(blocks.flatMap(({ dins }) => dins)).map((din) => {
    const scoped = blocks
      .filter(({ dins }) => dins.includes(din))
      .flatMap(({ fields }) => fields);
    const issues = [];
    for (const attribute of Object.values(dinFields)) {
      if (
        unique(
          scoped
            .filter((item) => item.attribute === attribute)
            .map(({ value }) => value)
        ).length > 1
      ) {
        issues.push(`conflicting-${attribute}`);
      }
    }
    if (genericCodes.length > 1) issues.push('conflicting-generic-links');
    return {
      code: concept.code,
      din,
      label: fullName || concept.display,
      clinicalName,
      status,
      regulatoryStatuses,
      genericCodes,
      evidence: [...shared, ...scoped],
      issues
    };
  });
}

function readGtin(gtin, records, byDin) {
  const valid = validGtin(gtin);
  const issues = valid ? [] : ['invalid-gtin'];
  const properties = Object.create(null);
  const observed = records.flatMap(({ property }) => list(property));
  const counts = tally(
    observed.map(({ code }) => code || '(missing property code)')
  );
  if (observed.some(({ code }) => typeof code !== 'string' || !code)) {
    issues.push('missing-property-code');
  }
  const dinProperties = observed.filter(
    ({ code }) => code === 'drugIdentificationNumber'
  );
  const dins = unique(
    dinProperties.map(({ valueCoding }) => readDin(valueCoding)).filter(Boolean)
  ).sort();
  if (
    records.some(
      ({ property }) =>
        !list(property).some(({ code }) => code === 'drugIdentificationNumber')
    )
  )
    issues.push('missing-din');
  if (dinProperties.some(({ valueCoding }) => !readDin(valueCoding)))
    issues.push('invalid-din');
  if (dins.length > 1) issues.push('multiple-dins');

  const attrs = [];
  for (const field of unique([...gs1Fields.slice(1), ...Object.keys(counts)])) {
    if (field === 'drugIdentificationNumber') continue;
    const matching = observed.filter(({ code }) => code === field);
    const values = unique(
      matching
        .map(({ valueString }) => valueString)
        .filter((value) => typeof value === 'string' && value.trim())
    );
    if (
      gs1Fields.includes(field) &&
      matching.some(
        ({ valueString }) =>
          typeof valueString !== 'string' || !valueString.trim()
      )
    ) {
      issues.push(`malformed-${field}`);
    }
    if (values.length > 1) issues.push(`conflicting-${field}`);
    properties[field] = values;
    for (const value of values) {
      const source = `GS1.${field}`;
      if (
        field === 'shortDescriptionEnglish' ||
        field === 'shortDescriptionFrench'
      ) {
        attrs.push(...parsePresentation(value, source));
      } else {
        attrs.push(evidence(field, value.trim(), source, value));
      }
    }
  }
  const candidates = dins.flatMap((din) => byDin.get(din) || []);
  const statuses = unique(candidates.map(({ status }) => status));
  return {
    gtin,
    valid,
    dins,
    codes: unique(candidates.map(({ code }) => code)).sort(),
    status:
      statuses.length === 1
        ? statuses[0]
        : statuses.length
          ? 'mixed'
          : 'unknown',
    regulatoryStatuses: unique(
      candidates.flatMap(({ regulatoryStatuses }) => regulatoryStatuses)
    ).sort(),
    properties,
    propertyCounts: counts,
    records,
    evidence: attrs,
    issues
  };
}

export function collectPresentationCatalogue(bundle, production) {
  const resources = bundle.entry.map(({ resource }) => resource);
  const concepts = (id) =>
    resources
      .filter(
        (resource) =>
          resource?.id === id && resource.resourceType === 'ValueSet'
      )
      .flatMap((resource) => [...production.valueSetConcepts(resource)]);
  const tradenames = concepts('Tradename');
  const genericConcepts = concepts('Generic');
  const genericCounts = tally(genericConcepts.map(({ code }) => code));
  const generics = new Map(
    genericConcepts
      .filter(({ code }) => genericCounts[code] === 1)
      .map((concept) => [concept.code, concept])
  );
  const candidates = production
    .collectTradenameConceptsFromBundle(bundle)
    .flatMap((concept) => {
      const scoped = readCandidate(concept, generics);
      // Keep a production-supported property DIN as a contender even when its
      // strength/dose block cannot be attributed to that DIN.
      const missing = unique(
        production.readNvcDinAssociations(concept).map((item) => item.din)
      ).filter((din) => din && !scoped.some((item) => item.din === din));
      for (const din of missing)
        scoped.push({
          code: concept.code,
          din,
          label: concept.display,
          status: 'unknown',
          clinicalName: null,
          regulatoryStatuses: [],
          genericCodes: [],
          evidence: [],
          issues: ['unverified-din-association']
        });
      return scoped;
    });
  const byDin = new Map();
  const representations = new Map();
  for (const candidate of candidates) {
    const key = JSON.stringify([candidate.code, candidate.din]);
    if (!representations.has(key)) representations.set(key, []);
    representations.get(key).push(candidate);
    if (candidate.genericCodes.some((code) => genericCounts[code] > 1)) {
      candidate.issues.push('duplicate-generic-reference');
    }
    if (candidate.din) {
      if (!byDin.has(candidate.din)) byDin.set(candidate.din, []);
      byDin.get(candidate.din).push(candidate);
    }
  }
  for (const group of representations.values()) {
    if (
      unique(group.map((candidate) => JSON.stringify(candidate))).length > 1
    ) {
      for (const { issues } of group)
        issues.push('conflicting-tradename-representations');
    }
  }
  const gtinResources = resources.filter(
    (resource) =>
      resource?.id === 'nvc-gtin' && resource.resourceType === 'CodeSystem'
  );
  const records = gtinResources.flatMap((resource) => list(resource.concept));
  const grouped = new Map();
  for (const record of records) {
    const key = record.code ?? null;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(record);
  }
  const rows = [...grouped]
    .sort(([a], [b]) => String(a).localeCompare(String(b), 'en'))
    .map(([gtin, group]) => readGtin(gtin, group, byDin));
  const ambiguousDins = [...byDin]
    .filter(([, group]) => unique(group.map(({ code }) => code)).length > 1)
    .map(([din, group]) => ({
      din,
      candidates: group.map(({ code, label, status }) => ({
        code,
        label,
        status
      })),
      gtins: rows
        .filter(({ dins }) => dins.includes(din))
        .map(({ gtin }) => gtin),
      matchingClinicalNames:
        Boolean(group[0].clinicalName) &&
        group.every(
          ({ clinicalName }) => clinicalName === group[0].clinicalName
        )
    }));

  const fields = unique([
    ...gs1Fields,
    ...rows.flatMap(({ propertyCounts }) => Object.keys(propertyCounts))
  ]);
  const fieldCoverage = Object.fromEntries(
    fields.map((field) => [
      field,
      {
        present: rows.filter(({ propertyCounts }) => propertyCounts[field])
          .length,
        missing: rows.filter(({ propertyCounts }) => !propertyCounts[field])
          .length,
        usable: rows.filter(({ properties, dins }) =>
          field === 'drugIdentificationNumber'
            ? dins.length
            : properties[field]?.length
        ).length,
        repeated: rows.filter(({ propertyCounts }) => propertyCounts[field] > 1)
          .length,
        malformed: rows.filter(({ issues }) =>
          issues.includes(
            field === 'drugIdentificationNumber'
              ? 'invalid-din'
              : `malformed-${field}`
          )
        ).length,
        distinctValues: unique(
          rows.flatMap(({ properties, dins }) =>
            field === 'drugIdentificationNumber'
              ? dins
              : properties[field] || []
          )
        ).length,
        conflicting: rows.filter(({ dins, properties }) =>
          field === 'drugIdentificationNumber'
            ? dins.length > 1
            : properties[field]?.length > 1
        ).length
      }
    ])
  );
  const coverage = {
    rawGtins: records.length,
    distinctGtins: rows.length,
    validGtins: rows.filter(({ valid }) => valid).length,
    invalidGtins: rows.filter(({ valid }) => !valid).length,
    duplicateGtinRows: rows.filter(({ records }) => records.length > 1).length,
    tradenameConcepts: tradenames.length,
    genericConcepts: genericConcepts.length,
    distinctDins: unique(rows.flatMap(({ dins }) => dins)).length,
    gtinDinCounts: multiplicity(rows.map(({ dins }) => dins.length)),
    gtinCandidateCounts: multiplicity(rows.map(({ codes }) => codes.length)),
    gtinCandidateStatuses: tally(rows.map(({ status }) => status)),
    gtinRegulatoryStatuses: tally(
      rows.map(
        ({ regulatoryStatuses }) => regulatoryStatuses.join(', ') || 'unknown'
      )
    ),
    packageLevels: tally(
      rows.map(
        ({ properties }) => properties.packageLevel.join(', ') || 'unknown'
      )
    ),
    fieldCoverage
  };
  const unsupportedGs1Fields = unique([
    ...fields,
    ...gtinResources.flatMap(({ property }) =>
      list(property)
        .map(({ code }) => code)
        .filter(Boolean)
    )
  ]).filter((field) => !gs1Fields.includes(field));
  const unreadableGenericLinks = unique(
    candidates.flatMap(({ genericCodes }) =>
      genericCodes.filter((code) => !generics.has(code))
    )
  );
  const issues = [];
  if (
    candidates.some((candidate) =>
      candidate.issues.includes('unverified-din-association')
    )
  )
    issues.push(
      'Some production DIN associations lack independently scoped presentation evidence'
    );
  if (!gtinResources.length) issues.push('GTIN CodeSystem is absent');
  else if (gtinResources.length !== 1 || !records.length)
    issues.push('Expected one populated GTIN CodeSystem');
  if (!tradenames.length)
    issues.push('Tradename ValueSet is absent or unreadable');
  if (!genericConcepts.length)
    issues.push('Generic ValueSet is absent or unreadable');
  if (unreadableGenericLinks.length)
    issues.push('Unresolved or duplicate linked Generic concepts');
  if (
    records.length &&
    (!fieldCoverage.drugIdentificationNumber.usable ||
      !(
        fieldCoverage.shortDescriptionEnglish.usable ||
        fieldCoverage.shortDescriptionFrench.usable
      ))
  ) {
    issues.push('GTIN CodeSystem lacks readable DINs or short descriptions');
  }
  const experimentIntegrity = {
    complete: issues.length === 0,
    issues,
    unsupportedGs1Fields,
    unreadableGenericLinks
  };
  return { rows, candidates, coverage, ambiguousDins, experimentIntegrity };
}
