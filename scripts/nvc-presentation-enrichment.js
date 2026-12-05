const structuredRoute = {
  34206005: 'subcutaneous',
  46713006: 'intranasal',
  78421000: 'intramuscular',
  26643006: 'oral',
  372464004: 'intradermal',
  47625008: 'intravenous',
  428191002: 'percutaneous'
};
const formCodes = { SOLN: 'solution', SUSP: 'suspension' };
// GS1 Canada Item Centre 2.6 documents these injectable dosage form codes.
const doseCountCodes = { INSD: 'single-dose', INMP: 'multidose' };
const attributes = [
  'brand',
  'brandFrench',
  'formulation',
  'quantity',
  'concentration',
  'ratio',
  'volume',
  'clinicalDoseSize',
  'clinicalDoseUnit',
  'nvcStrength',
  'variant',
  'dosageForm',
  'rxDosageForm',
  'route',
  'container',
  'doseCount',
  'packageQuantity',
  'packageLevel',
  'size',
  'sizeUOM',
  'totalUnits',
  'supplier',
  'component'
];
const productionGtinFields = { brand: 'brand', packageLevel: 'packageLevel' };
const productionConceptFields = {
  clinicalDoseSize: 'dose_value',
  clinicalDoseUnit: 'dose_unit',
  nvcStrength: 'strength',
  route: 'route',
  supplier: 'manufacturer'
};
const quantitative = new Set(['quantity', 'concentration', 'ratio']);
const packCounts = /\b\d+\s*[x×]\s*\d+\b|\b\d+\s*doses?\b/i;
const distinct = (values) => [...new Set(values)];
const get = (evidence, attribute) =>
  evidence.filter((item) => item.attribute === attribute);
const values = (evidence) => distinct(evidence.map(({ value }) => value));
const sameDoseSize = (size, volume) =>
  volume.toUpperCase() === `${Number(size.replace(',', '.'))} ML`;

function unsupported(attribute, gs1, concepts, row) {
  if (row.issues?.includes(`malformed-${attribute}`)) return true;
  if (quantitative.has(attribute))
    return get([...gs1, ...concepts], 'complexStrength').length > 0;
  if (attribute === 'packageQuantity') {
    return (
      !get(gs1, attribute).length &&
      ['shortDescriptionEnglish', 'shortDescriptionFrench'].some((field) =>
        row.properties[field]?.some((value) => packCounts.test(value))
      )
    );
  }
  if (attribute === 'dosageForm') {
    return (
      !get(gs1, attribute).length &&
      get(gs1, 'rxDosageForm').some(
        ({ value }) => !Object.hasOwn(formCodes, value)
      )
    );
  }
  if (attribute === 'size')
    return get(gs1, 'size').length > 0 && !gs1PackageSizes(row).length;
  return false;
}

function gs1PackageSizes(row) {
  return row.records.flatMap(({ property = [] }) => {
    const raw = (code) =>
      distinct(
        property
          .filter(
            (item) => item.code === code && typeof item.valueString === 'string'
          )
          .map(({ valueString }) => valueString.trim())
      );
    const sizes = raw('size');
    const units = raw('sizeUOM');
    if (sizes.length !== 1 || units.length !== 1 || !sizes[0] || !units[0])
      return [];
    return [
      {
        attribute: 'size',
        value: `${sizes[0]} ${units[0]}`,
        source: 'GS1.size+sizeUOM',
        raw: { size: sizes[0], sizeUOM: units[0] }
      }
    ];
  });
}

function comparable(left, right) {
  const leftValues = values(left);
  const rightValues = values(right);
  if (leftValues.length !== 1 || rightValues.length !== 1) return null;
  return leftValues[0] === rightValues[0] ? 'agree' : 'disagree';
}

export function normalizedRoute(evidence) {
  return get(evidence, 'nvcRoute').flatMap((item) =>
    Object.hasOwn(structuredRoute, item.value)
      ? [{ ...item, attribute: 'route', value: structuredRoute[item.value] }]
      : []
  );
}

function existingIdentityRetained(row) {
  const baseline = row.strategies?.B;
  const experimental = row.strategies?.E;
  return (
    (Boolean(baseline?.code) &&
      baseline.code === experimental?.code &&
      experimental.status === 'resolved') ||
    (baseline?.status === 'equivalent' &&
      experimental?.status === 'equivalent' &&
      row.codes?.length === 2)
  );
}

// Each row is one distinct GTIN. Evidence includes extraction, observed unsupported cues
// and ambiguity. No cue is assumed for a missing field. Additional counts typed metadata
// unavailable in the current indexes. Agreement uses a single DIN/concept and the same
// meaning on both sides. Qualified signals never count as established disagreements.
export function summarizeEnrichment(rows, candidates, indexes) {
  const byDin = new Map();
  for (const candidate of candidates) {
    if (!byDin.has(candidate.din)) byDin.set(candidate.din, []);
    byDin.get(candidate.din).push(candidate);
  }
  const stats = attributes.map((attribute) => ({
    attribute,
    total: rows.length,
    evidence: 0,
    extracted: 0,
    ambiguous: 0,
    unsupported: 0,
    agree: 0,
    disagree: 0,
    designationAgree: 0,
    designationDisagree: 0,
    additional: 0,
    gs1Evidence: 0,
    gs1Extracted: 0,
    gs1Additional: 0
  }));
  const conflicts = [];
  const enrichedGtins = [];
  const gs1EnrichedGtins = [];
  for (const row of rows) {
    const linked = row.dins.flatMap((din) => byDin.get(din) || []);
    const concept = linked.length === 1 ? linked[0] : null;
    const concepts = linked.flatMap(({ evidence }) => evidence);
    const gs1 = row.evidence;
    const asForm = get(gs1, 'rxDosageForm').flatMap((item) =>
      Object.hasOwn(formCodes, item.value)
        ? [{ ...item, attribute: 'dosageForm', value: formCodes[item.value] }]
        : []
    );
    const asDoseCount = get(gs1, 'rxDosageForm').flatMap((item) =>
      Object.hasOwn(doseCountCodes, item.value)
        ? [
            {
              ...item,
              attribute: 'doseCount',
              value: doseCountCodes[item.value]
            }
          ]
        : []
    );
    const asRoute = normalizedRoute(concepts);
    const packSizes = gs1PackageSizes(row);
    const indexedGtins = indexes?.gtinsByCode[row.gtin] || [];
    const indexedConcepts = row.dins.flatMap(
      (din) => indexes?.productsByDin[din] || []
    );
    let enriched = false;
    let gs1Enriched = false;
    for (const stat of stats) {
      const { attribute } = stat;
      const left = get(gs1, attribute);
      const right = get(concepts, attribute);
      const leftExtracted =
        attribute === 'dosageForm'
          ? [...left, ...asForm]
          : attribute === 'doseCount'
            ? [...left, ...asDoseCount]
            : attribute === 'size'
              ? packSizes
              : left;
      const combined = [
        ...leftExtracted,
        ...right,
        ...(attribute === 'route' ? asRoute : [])
      ];
      const groups = Map.groupBy(
        combined,
        ({ source, scope }) =>
          `${source.startsWith('GS1.') ? 'gs1' : 'nvc'}:${scope || ''}`
      );
      const ambiguous = [...groups.values()].some(
        (items) => values(items).length > 1
      );
      const parsed = combined.length > 0 && !ambiguous;
      const skipped = unsupported(attribute, gs1, concepts, row);
      const gs1Parsed =
        leftExtracted.length > 0 &&
        [...groups.entries()].every(
          ([key, items]) =>
            !key.startsWith('gs1:') || values(items).length === 1
        );
      stat.evidence += Number(combined.length > 0 || skipped);
      stat.ambiguous += Number(ambiguous);
      stat.extracted += Number(parsed);
      stat.unsupported += Number(skipped);
      stat.gs1Evidence += Number(
        leftExtracted.length > 0 || unsupported(attribute, gs1, [], row)
      );
      stat.gs1Extracted += Number(gs1Parsed);
      const alreadyIndexed =
        indexedGtins.some((entry) => entry[productionGtinFields[attribute]]) ||
        indexedConcepts.some(
          ({ info }) => info?.[productionConceptFields[attribute]]
        );
      if (indexes && row.valid && parsed && !alreadyIndexed) {
        stat.additional++;
        enriched = true;
      }
      if (indexes && row.valid && gs1Parsed && !alreadyIndexed) {
        stat.gs1Additional++;
        gs1Enriched = true;
      }
      if (!concept || row.dins.length !== 1 || get(gs1, 'component').length)
        continue;
      const againstStructured =
        attribute === 'route' ? comparable(left, asRoute) : null;
      if (againstStructured) {
        stat[againstStructured]++;
        if (againstStructured === 'disagree') {
          conflicts.push({
            gtin: row.gtin,
            code: concept.code,
            attribute,
            gs1: left,
            nvc: asRoute,
            comparison: 'structured'
          });
        }
      }
      const designated = right.filter(({ source }) =>
        source.includes('.designation.')
      );
      const eligibleLeft =
        attribute === 'volume'
          ? left.filter(({ scope }) => scope === 'per-unit')
          : left;
      const eligibleRight =
        attribute === 'volume'
          ? designated.filter(({ scope }) => scope === 'per-unit')
          : designated;
      const againstDesignation = comparable(eligibleLeft, eligibleRight);
      if (againstDesignation) {
        const metric =
          againstDesignation === 'agree'
            ? 'designationAgree'
            : 'designationDisagree';
        stat[metric]++;
        if (againstDesignation === 'disagree') {
          conflicts.push({
            gtin: row.gtin,
            code: concept.code,
            attribute,
            gs1: eligibleLeft,
            nvc: eligibleRight,
            comparison: 'designation'
          });
        }
      }
    }
    if (existingIdentityRetained(row)) {
      if (enriched) enrichedGtins.push(row.gtin);
      if (gs1Enriched) gs1EnrichedGtins.push(row.gtin);
    }
    if (!concept || row.dins.length !== 1 || get(gs1, 'component').length)
      continue;
    const form = get(concept.evidence, 'dosageForm');
    if (comparable(asForm, form) === 'disagree') {
      conflicts.push({
        gtin: row.gtin,
        code: concept.code,
        attribute: 'dosageForm',
        gs1: asForm,
        nvc: form,
        comparison: 'qualified-code-to-designation'
      });
    }
    const quantities = get(gs1, 'quantity');
    const ratios = get(concept.evidence, 'ratio');
    const ratio = values(ratios)[0];
    const packageSize = packSizes.length === 1 ? packSizes[0].raw : null;
    if (
      packageSize?.sizeUOM === 'ML' &&
      values(quantities).length === 1 &&
      values(ratios).length === 1 &&
      sameDoseSize(packageSize.size, ratio.split('/')[1]) &&
      quantities[0].value !== ratio.split('/')[0] &&
      quantities[0].value.split(' ').slice(1).join(' ') ===
        ratio.split('/')[0].split(' ').slice(1).join(' ')
    ) {
      conflicts.push({
        gtin: row.gtin,
        code: concept.code,
        attribute: 'quantity',
        gs1: [...quantities, ...packSizes],
        nvc: ratios,
        comparison: 'qualified-labelled-amount-to-ratio-numerator'
      });
    }
  }
  return {
    attributes: stats,
    conflicts,
    enrichedGtins,
    gs1EnrichedGtins,
    assessable: Boolean(indexes)
  };
}
