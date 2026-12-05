const number = String.raw`(?:[0-9]+(?:[.,][0-9]+)?|[.,][0-9]+)`;
const mass = String.raw`(?:microgram(?:me)?s?|milligram(?:me)?s?|grams?|mcg|[µμ]g|mg|g)`;
const activity = String.raw`(?:(?:international|plaque[ -]forming|limit of flocculation|radioimmunoassay|ELISA|antigen) units?|IU|UI|PFU|units?|U)`;
const volumeUnit = String.raw`(?:milli(?:liters?|litres?)|micro(?:liters?|litres?)|[µμ]l|ml)`;
const amount = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,+\-])(${number})\s*(${mass}|${activity})(?![\p{L}\p{N}])`,
  'giu'
);
const denominator = new RegExp(
  String.raw`^\s*(?:/|\bper\b|\bpar\b)\s*(?:(${number})\s*)?(${volumeUnit})(?![\p{L}\p{N}])`,
  'iu'
);
const volume = new RegExp(
  String.raw`(?<![\p{L}\p{N}.,+\-])(${number})\s*(${volumeUnit})(?![\p{L}\p{N}])`,
  'giu'
);
const containerPatterns = {
  'prefilled syringe':
    /\b(?:pfs|spr|pre[ -]?filled syringes?|seringues? pr[eé]remplie?s?)\b/i,
  syringe: /\b(?:syringes?|seringues?|syr)\b/i,
  vial: /\b(?:vials?|flacons?)\b/i,
  tube: /\btubes?\b/i
};
const formulationPatterns = {
  dialysis: /\b(?:dialysis|dialyse)\b/i,
  pediatric: /\b(?:p(?:ae|e)diatric|p[eé]diatrique|ped|enfants?|junior)\b/i,
  adult: /\b(?:adults?|adultes?)\b/i
};

function parseNumber(value) {
  // A single separator and three trailing digits can express grouping or a
  // decimal. Zero before the separator cannot denote thousands.
  if (/^[1-9]\d{0,2}[.,]\d{3}$/.test(value)) return null;
  const parsed = Number(value.replace(',', '.'));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

function inMillilitres(value, unit) {
  return /^(?:micro|[µμ])/i.test(unit) ? value / 1000 : value;
}

function strengthUnit(unit) {
  const normalized = unit.toLowerCase();
  if (/^(?:micro|mcg|[µμ]g)/.test(normalized)) return ['mcg', 1];
  if (/^(?:milli|mg)/.test(normalized)) return ['mcg', 1000];
  if (/^g/.test(normalized)) return ['mcg', 1000000];
  if (/^(?:international|iu|ui)/.test(normalized)) return ['IU', 1];
  if (/^(?:plaque|pfu)/.test(normalized)) return ['PFU', 1];
  if (/^limit/.test(normalized)) return ['Lf', 1];
  if (/^radioimmunoassay/.test(normalized)) return ['RIA U', 1];
  if (/^elisa/.test(normalized)) return ['ELISA U', 1];
  if (/^antigen/.test(normalized)) return ['antigen U', 1];
  return ['U', 1];
}

function extractStrength(text, add) {
  const amounts = [...text.matchAll(amount)];
  if (!amounts.length) return text;

  const [match] = amounts;
  const position = match.index + match[0].length;
  const tail = text.slice(position);
  const perVolume = tail.match(denominator);
  const prefix = text.slice(0, match.index);
  if (
    amounts.length > 1 ||
    /(?:[<>≤≥~≈]|\d\s*(?:to|or|à|[–—])|\b(?:less than|more than|at least|at most|approximately|up to))\s*$/i.test(
      prefix
    )
  ) {
    add('complexStrength', text);
    return '';
  }

  const [unit, multiplier] = strengthUnit(match[2]);
  const quantity = parseNumber(match[1]) * multiplier;
  if (!quantity || !Number.isFinite(quantity)) {
    add('complexStrength', text);
    return '';
  }
  if (!perVolume) {
    // An unsupported denominator can be per dose, per vial, or a different unit.
    if (/^\s*(?:\/|per\b|par\b)/i.test(tail)) add('complexStrength', text);
    else add('quantity', `${quantity} ${unit}`);
    return text;
  }

  const referenceVolume = perVolume[1]
    ? inMillilitres(parseNumber(perVolume[1]), perVolume[2])
    : inMillilitres(1, perVolume[2]);
  if (!referenceVolume) {
    add('complexStrength', text);
    return '';
  }
  if (perVolume[1]) add('ratio', `${quantity} ${unit}/${referenceVolume} mL`);
  const concentration = Number((quantity / referenceVolume).toPrecision(12));
  if (Number.isFinite(concentration)) {
    add('concentration', `${concentration} ${unit}/mL`, {
      derived: referenceVolume !== 1
    });
  }
  // A strength denominator is a reference volume and says nothing about fill.
  return `${text.slice(0, match.index)} ${tail.slice(perVolume[0].length)}`;
}

export function parsePresentation(text, source) {
  if (typeof text !== 'string' || !text.trim()) return [];
  const evidence = [];
  const add = (attribute, value, details) =>
    evidence.push({ attribute, value, source, raw: text, ...details });
  const label = text.normalize('NFC');
  const explicit = label
    .replace(/\b(?:not for (?:use in )?|except |non[- ]|sans )\p{L}+/giu, ' ')
    .replace(/(\d)\s*[x×]\s*(?=\p{L})/giu, '$1 x ');
  const dialysis = formulationPatterns.dialysis.test(explicit);
  const qualifiedFormulation =
    /\b(?:not (?:for|indicated|recommended|intended|suitable|approved)\b|except\b|excluding\b|contraindicated\b|contre[- ]indiqu[ée]|(?:sans|non[- ])(?:\s+)?(?:p[eé]diatrique|adultes?|enfants?|dialyse)\b)/i.test(
      label
    );
  if (!qualifiedFormulation) {
    for (const [value, pattern] of Object.entries(formulationPatterns)) {
      if (pattern.test(explicit) && !(dialysis && value === 'adult'))
        add('formulation', value);
    }
  }

  const variants = label.match(
    /\b(?:(?:XBB|BA|KP|JN|LP)(?:\.[0-9]+)+|H[0-9]+N[0-9]+)\b(?!\.\d)/gi
  );
  if (variants)
    add(
      'variant',
      [...new Set(variants.map((part) => part.toUpperCase()))].sort().join('/')
    );

  const prefilled = containerPatterns['prefilled syringe'].test(explicit);
  for (const [value, pattern] of Object.entries(containerPatterns)) {
    if (pattern.test(explicit) && !(prefilled && value === 'syringe'))
      add('container', value);
  }
  if (/\b(?:single[- ]dose|dose unique|dose seul)\b/i.test(explicit))
    add('doseCount', 'single-dose');
  if (/\b(?:multi[- ]?dose|mdv)\b/i.test(explicit))
    add('doseCount', 'multidose');
  const preparation = label.split(/\s+(?:for|pour)\s+/i)[0];
  for (const form of [
    'powder',
    'suspension',
    'solution',
    'dispersion',
    'spray'
  ]) {
    if (new RegExp(`\\b${form}\\b`, 'i').test(preparation))
      add('dosageForm', form);
  }
  for (const route of [
    'intramuscular',
    'intranasal',
    'subcutaneous',
    'intradermal',
    'intravenous',
    'percutaneous',
    'oral'
  ]) {
    if (new RegExp(`\\b${route}\\b`, 'i').test(explicit)) add('route', route);
  }
  if (
    /\b(?:diluent|diluant)\b/i.test(label) &&
    !/\b(?:and|et|with|avec|powder|poudre|kit)\b|\+/i.test(label)
  ) {
    add('component', 'diluent');
  }

  const withoutRatio = extractStrength(label, add);
  const multiplication = withoutRatio.replace(
    /(\d)\s*[x×]\s*(?=[.,\d])/gi,
    '$1 x '
  );
  const packByContainer = multiplication.match(
    /\b([1-9]\d*)\s*[x×]\s*(?:vials?|flacons?|syringes?|seringues?|pfs|spr|tubes?)\b|\b([1-9]\d*)\s*(?:vials|flacons|syringes|seringues|tubes)\b|\b([1-9]\d*)(?:pfs|spr)\b/i
  );
  const unitsByVolume = multiplication.match(
    new RegExp(
      String.raw`\b([1-9]\d*)\s*[x×]\s*${number}\s*${volumeUnit}\b|${number}\s*${volumeUnit}\s*[x×]\s*([1-9]\d*)\b(?![.,]\d)`,
      'i'
    )
  );
  const volumes = [...multiplication.matchAll(volume)];
  if (volumes.length === 1) {
    const [match] = volumes;
    const millilitres = inMillilitres(parseNumber(match[1]), match[2]);
    const following = multiplication.slice(match.index + match[0].length);
    const perUnit =
      unitsByVolume ||
      /^\s*(?:vials?|flacons?|pfs|spr|(?:pre[ -]?filled )?syringes?|seringues?|tubes?)\b/i.test(
        following
      );
    if (millilitres)
      add(
        'volume',
        `${millilitres} mL`,
        perUnit ? { scope: 'per-unit' } : undefined
      );
  }
  const labelledDoses = label.match(/\b([1-9]\d*)\s*doses?\b/i);
  const count =
    unitsByVolume?.[1] ??
    unitsByVolume?.[2] ??
    packByContainer?.[1] ??
    packByContainer?.[2] ??
    packByContainer?.[3];
  if (count) add('packageQuantity', count, { scope: 'units' });
  if (labelledDoses && / - \d+ doses?\b/i.test(label)) {
    add('packageQuantity', labelledDoses[1], { scope: 'doses' });
  }
  return evidence;
}
