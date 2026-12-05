const dinSystem = 'http://hl7.org/fhir/NamingSystem/ca-hc-din';
const fsnCode = '900000000000003001';
const unique = (items) => [...new Set(items)].sort();
const formCodes = { SOLN: 'solution', SUSP: 'suspension' };
const mass =
  '(\\d+(?:[.,]\\d+)?)\\s*(mcg|[µμ]g|microgram(?:me)?s?|mg|milligram(?:me)?s?)';
const volume = '(\\d+(?:[.,]\\d+)?)\\s*(?:ml|millilit(?:er|re)s?)\\b';
const amountPattern = new RegExp('\\b' + mass + '\\b', 'giu');
const strengthPattern = new RegExp(
  '\\b' + mass + '\\s*(?:per|/)\\s*' + volume,
  'giu'
);
const strainPattern = /\b(?:XBB|JN|KP|LP|BA)(?:\.\d+)+\b/gi;
const diluent = (label) =>
  /\b(?:diluent|diluant)\b/i.test(label) &&
  !/\b(?:and|et|with|avec|powder|poudre|kit)\b|\+/i.test(label);
const numeric = (value) => Number(value.replace(',', '.'));

function massValues(texts, pattern) {
  return unique(
    texts.flatMap((value) =>
      [...value.matchAll(pattern)].map(([, quantity, unit, per]) =>
        [
          numeric(quantity),
          /^(?:mcg|[µμ]g|micro)/iu.test(unit) ? 'mcg' : 'mg',
          per ? numeric(per) : null
        ].join('|')
      )
    )
  );
}

function readDin(record) {
  const coding = record.valueCoding;
  return typeof coding?.code === 'string' &&
    /^\d{8}$/.test(coding.code) &&
    (!coding.system || coding.system === dinSystem)
    ? coding.code
    : null;
}

export function auditPackages(bundle, indexes, effectiveIndexes, api) {
  const systems = bundle.entry
    .map(({ resource }) => resource)
    .filter((r) => r.resourceType === 'CodeSystem' && r.id === 'nvc-gtin');
  const records = systems.flatMap((system) => system.concept || []);
  const raw = new Map();
  for (const record of records) {
    const gtin = typeof record.code === 'string' ? record.code : '';
    if (!raw.has(gtin)) raw.set(gtin, []);
    raw.get(gtin).push(record);
  }
  const designations = new Map();
  for (const concept of api.collectTradenameConceptsFromBundle(bundle)) {
    const labels = (concept.designation || [])
      .filter(({ language, use }) => language === 'en' && use?.code === fsnCode)
      .map(({ value }) => value)
      .filter((value) => typeof value === 'string' && value.trim());
    const code = api.normalizeCodeKey(concept.code);
    designations.set(
      code,
      unique([...(designations.get(code) || []), ...labels])
    );
  }

  const links = [];
  const components = [];
  const strengths = [];
  const strains = [];
  const dosageForms = [];
  const coverage = {
    distinctGtins: raw.size,
    validGtins: 0,
    invalidGtins: 0,
    missingDescriptions: 0,
    missingDesignations: 0,
    gtinDinCounts: { zero: 0, one: 0, multiple: 0 },
    gtinCandidateCounts: { zero: 0, one: 0, multiple: 0 }
  };
  let unreadable = false;
  const bucket = (size) =>
    size === 0 ? 'zero' : size === 1 ? 'one' : 'multiple';
  for (const [gtin, group] of [...raw].sort()) {
    const valid =
      /^\d{14}$/.test(gtin) &&
      !/^0+$/.test(gtin) &&
      api.VaxLinkGS1Parser.isRetailBarcode(gtin);
    coverage[valid ? 'validGtins' : 'invalidGtins']++;
    const dinsByRecord = group.map((record) =>
      (record.property || [])
        .filter(({ code }) => code === 'drugIdentificationNumber')
        .map(readDin)
    );
    const dins = unique(dinsByRecord.flat().filter(Boolean));
    const codes = unique(
      dins.flatMap((din) =>
        (indexes.productsByDin[din] || []).map(({ code }) => code)
      )
    );
    coverage.gtinDinCounts[bucket(dins.length)]++;
    coverage.gtinCandidateCounts[bucket(codes.length)]++;
    if (
      !valid ||
      dins.length !== 1 ||
      dinsByRecord.some((values) => !values.length || values.includes(null))
    ) {
      unreadable = true;
      continue;
    }

    const [din] = dins;
    const properties = group.flatMap((record) => record.property || []);
    const property = (...keys) =>
      unique(
        properties
          .filter(
            ({ code, valueString }) =>
              keys.includes(code) &&
              typeof valueString === 'string' &&
              valueString.trim()
          )
          .map(({ valueString }) => valueString.trim())
      );
    const production = api.resolveNvcProductAndLot(
      null,
      gtin,
      effectiveIndexes
    );
    links.push({ gtin, codes });
    const labels = property(
      'shortDescriptionEnglish',
      'shortDescriptionFrench'
    );
    if (!labels.length) {
      coverage.missingDescriptions++;
      continue;
    }
    const product = property('brand')[0] || labels[0];
    const finding = {
      gtin,
      product,
      din,
      conceptCodes: codes,
      packageDescriptions: labels
    };
    if (labels.every(diluent)) {
      const { agent } = api.VaxLinkPanoramaAgentMapping.decide(production);
      if (agent)
        components.push({
          ...finding,
          check: 'Package component',
          evidence: 'GS1: diluent',
          result: 'VaxLink Agent: ' + agent
        });
      continue;
    }
    const candidates = codes.flatMap((code) => designations.get(code) || []);
    if (codes.some((code) => !designations.get(code)?.length)) {
      coverage.missingDesignations++;
      continue;
    }
    if (codes.length > 1 && production.nvc_product_status === 'ambiguous') {
      const variants = unique(
        candidates.flatMap(
          (name) => name.toUpperCase().match(strainPattern) || []
        )
      );
      if (
        variants.length &&
        !labels.some((label) => label.match(strainPattern))
      )
        strains.push({
          ...finding,
          check: 'Strain ambiguity',
          evidence: 'GS1: strain absent from description',
          result:
            'NVC candidate strain: ' +
            variants.join(', ') +
            ' · VaxLink: ambiguous'
        });
    }
    if (codes.length !== 1) continue;

    const amounts = massValues(labels, amountPattern);
    const ratios = massValues(candidates, strengthPattern);
    const sizes = property('size');
    if (
      amounts.length === 1 &&
      ratios.length === 1 &&
      sizes.length === 1 &&
      property('sizeUOM').join() === 'ML'
    ) {
      const [amount, labelUnit] = amounts[0].split('|');
      const [strength, nvcUnit, per] = ratios[0].split('|');
      if (
        Number(per) > 0 &&
        numeric(sizes[0]) === Number(per) &&
        labelUnit === nvcUnit &&
        amount !== strength
      ) {
        strengths.push({
          ...finding,
          check: 'Labelled amount and strength',
          evidence: `GS1 label: ${amount} ${labelUnit} · Package size: ${per} mL`,
          result: `NVC designation: ${strength} ${nvcUnit}/${per} mL`
        });
      }
    }
    const form = property('rxDosageForm');
    // A combination or a form after reconstitution is not comparable to
    // a single package dosage-form code.
    const nvcForms = unique(
      candidates.flatMap(
        (name) =>
          name
            .toLowerCase()
            .match(/\b(?:powder|solution|suspension|dispersion|spray)\b/g) || []
      )
    );
    if (
      form.length === 1 &&
      Object.hasOwn(formCodes, form[0]) &&
      nvcForms.length === 1 &&
      nvcForms[0] !== formCodes[form[0]]
    ) {
      dosageForms.push({
        gtin,
        code: codes[0],
        gs1: form[0],
        nvc: nvcForms[0]
      });
    }
  }

  const [major, minor] = indexes.catalogueInfo.releaseVersion
    .split('.')
    .map(Number);
  const preGs1 = !systems.length && (major < 1 || (major === 1 && minor < 140));
  const limitations = [];
  if (!preGs1 && !systems.length)
    limitations.push('Official GS1 package table is missing.');
  else if (systems.length > 1 || (systems.length && !records.length)) {
    limitations.push('Expected one populated official GS1 package table.');
  }
  if (unreadable)
    limitations.push(
      'Some official GS1 package records have an unreadable GTIN or DIN.'
    );
  coverage.linksAvailable = limitations.length === 0;
  if (preGs1)
    limitations.push('This release predates the official GS1 package table.');
  if (coverage.missingDescriptions)
    limitations.push(
      `Missing readable package descriptions for ${coverage.missingDescriptions} GTINs.`
    );
  if (coverage.missingDesignations)
    limitations.push(
      `Missing readable English NVC designations for candidates linked to ${coverage.missingDesignations} GTINs.`
    );
  return {
    links,
    report: {
      status: !records.length
        ? 'unavailable'
        : limitations.length
          ? 'incomplete'
          : 'complete',
      limitations,
      coverage,
      findings: [...components, ...strengths, ...strains],
      dosageFormDifferences: dosageForms.length,
      dosageForms
    }
  };
}
