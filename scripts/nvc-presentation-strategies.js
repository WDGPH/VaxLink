import { normalizedRoute } from './nvc-presentation-enrichment.js';

// Only compare attributes that describe the same pharmaceutical quantity or role.
const quantitative = ['quantity', 'concentration', 'volume'];
const all = [
  'formulation',
  ...quantitative,
  'variant',
  'dosageForm',
  'route',
  'container'
];

function values(evidence, attribute) {
  return [
    ...new Set(
      evidence
        .filter(
          (item) =>
            item.attribute === attribute &&
            (attribute !== 'volume' || item.scope === 'per-unit')
        )
        .map((item) => item.value)
    )
  ].sort();
}

function outcome(status, reason, extra = {}) {
  return { status, code: null, agent: null, reason, ...extra };
}

function productionResult(info, api) {
  const decision = api.VaxLinkPanoramaAgentMapping.decide(info);
  const equivalent =
    info.nvc_product_status === 'resolved' &&
    !info.nvc_concept_code &&
    info.nvc_candidate_codes?.length > 1;
  return outcome(
    equivalent ? 'equivalent' : info.nvc_product_status || 'unidentified',
    info.nvc_product_source || 'no mapping',
    {
      code: info.nvc_concept_code || null,
      agent: decision.agent ?? null,
      agentReason:
        decision.reason || (decision.agent === undefined ? 'no decision' : null)
    }
  );
}

function compare(row, candidate) {
  const comparison = {};
  const codedRoutes = normalizedRoute(candidate.evidence);
  const clinicalEvidence = [...candidate.evidence, ...codedRoutes];
  for (const key of all) {
    const observed = values(row.evidence, key);
    const expected = values(clinicalEvidence, key);
    if (observed.length > 1) comparison[key] = 'multiple values';
    // Several routes can be valid for one product. An unknown coded route also
    // prevents a positive mismatch with a known label route.
    else if (
      key === 'route' &&
      (expected.length > 1 ||
        candidate.evidence.filter((item) => item.attribute === 'nvcRoute')
          .length > codedRoutes.length)
    )
      comparison[key] = 'NVC route not comparable';
    else if (observed.length && expected.length > 1)
      comparison[key] = 'multiple values';
    else if (observed.length && expected.length) {
      const unspecifiedSyringe =
        key === 'container' &&
        [observed[0], expected[0]].sort().join('|') ===
          'prefilled syringe|syringe';
      comparison[key] =
        observed[0] === expected[0]
          ? 'agree'
          : unspecifiedSyringe
            ? 'Compatible, subtype unspecified'
            : 'disagree';
    } else if (observed.length) comparison[key] = 'GS1 only';
    else if (expected.length) comparison[key] = 'NVC only';
  }
  return comparison;
}

function classify(row, candidates, keys, indexes, api) {
  if (!row.valid || row.issues.length || row.dins.length > 1)
    return outcome('review', 'Invalid or conflicting GS1 record');
  if (
    row.evidence.some(
      (item) => item.attribute === 'component' && item.value === 'diluent'
    )
  )
    return outcome('review', 'Package identifies a diluent');
  if (!candidates.length) return outcome('unidentified', 'No linked tradename');
  if (candidates.some((candidate) => candidate.issues?.length))
    return outcome('review', 'Conflicting candidate records');
  const checks = candidates.map(({ code }) =>
    keys.map((key) => row.comparisons[code][key])
  );
  if (checks.some((check) => check.includes('multiple values')))
    return outcome('review', 'Multiple values for a comparable attribute');
  const possible = candidates.filter((_, i) => !checks[i].includes('disagree'));
  if (!possible.length)
    return outcome(
      'review',
      'Presentation evidence conflicts with every candidate'
    );
  if (possible.length === 1) {
    const [best] = possible;
    const supported = checks[candidates.indexOf(best)];
    if (
      candidates.some(
        (other, i) =>
          other !== best &&
          !checks[i].some(
            (state, k) => state === 'disagree' && supported[k] === 'agree'
          )
      )
    )
      return outcome(
        'ambiguous',
        'No positive discriminator against every competing candidate'
      );
  } else if (possible.length < candidates.length) {
    return outcome('ambiguous', 'More than one compatible candidate');
  }

  // Assembly checks for conflicting representations and the production-recognized
  // supplier transfer. Its presentation display is used only after selection.
  const codes = possible.map(({ code }) => code);
  const products = (indexes.productsByDin[row.dins[0]] || []).filter((item) =>
    codes.includes(item.code)
  );
  const info = api.assembleNvcProduct(products, row.dins[0]);
  if (info.nvc_product_status !== 'resolved')
    return outcome(
      'ambiguous',
      'Insufficient evidence to distinguish presentations'
    );
  const reason =
    possible.length > 1
      ? 'Common clinical identity'
      : candidates.length === 1
        ? 'Single linked candidate'
        : 'Distinguishing presentation evidence';
  const discriminators =
    possible.length === 1 && candidates.length > 1
      ? Object.fromEntries(
          candidates
            .filter((other) => other !== possible[0])
            .map((other) => [
              other.code,
              keys.filter(
                (key) =>
                  row.comparisons[possible[0].code][key] === 'agree' &&
                  row.comparisons[other.code][key] === 'disagree'
              )
            ])
        )
      : undefined;
  return {
    ...productionResult({ ...info, din: row.dins[0] }, api),
    reason,
    ...(discriminators && { discriminators })
  };
}

// Build hypothetical pairs from an explicit DIN or, when absent, a lot's
// tradename reference. Evaluate every record sharing the selected lot number.
function relatedLots(indexes, api) {
  const byDin = new Map();
  for (const [lot, records] of Object.entries(indexes.lotsByNumber)) {
    const evidence = records.map((record) =>
      api.readLotEvidence(record, indexes)
    );
    const dins = new Set(
      evidence.flatMap((item) =>
        item.din
          ? [item.din]
          : [
              ...api.extractLotDINs(item.concept),
              ...item.mapping.dins,
              ...item.codes.flatMap((code) =>
                (indexes.productsByCode[code] || []).map(
                  (product) => product.din
                )
              )
            ]
      )
    );
    for (const din of dins) {
      if (!byDin.has(din)) byDin.set(din, []);
      byDin.get(din).push({ lot, evidence });
    }
  }
  return byDin;
}

function withLot(row, candidates, evidence, indexes, api) {
  const e = row.strategies.E;
  if (['review', 'unidentified'].includes(e.status))
    return { ...e, lotStatus: 'unassessed' };
  if (
    evidence.some(
      (item) =>
        item.contradictory ||
        item.unverifiedCodes.length ||
        (!item.din && !item.codes.length)
    )
  )
    return outcome('review', 'Unverified or contradictory lot record', {
      lotStatus: 'ambiguous'
    });
  const din = row.dins[0];
  const packageProduct = { din, candidates: indexes.productsByDin[din] || [] };
  const compatible = evidence.filter((record) =>
    api.isCompatibleNvcLot(record, packageProduct)
  );
  if (compatible.length !== 1)
    return outcome(
      'review',
      compatible.length
        ? 'Multiple compatible lot records'
        : 'Incompatible lot',
      { lotStatus: compatible.length ? 'ambiguous' : 'conflict' }
    );
  const [record] = compatible;
  if (!record.codes.length) return { ...e, lotStatus: 'matched' };
  const linked = candidates.filter((candidate) =>
    record.codes.includes(candidate.code)
  );
  if (
    !linked.length ||
    (e.code && !linked.some((candidate) => candidate.code === e.code))
  )
    return outcome(
      'review',
      'Package and lot identify incompatible presentations',
      { lotStatus: 'conflict' }
    );
  if (linked.length === candidates.length)
    return { ...e, lotStatus: 'matched' };
  const choice = classify(row, linked, all, indexes, api);
  return {
    ...choice,
    lotStatus: 'matched',
    reason: 'Lot reference and presentation evidence: ' + choice.reason
  };
}

export function compareStrategies(catalogue, indexes, effectiveIndexes, api) {
  const lots = indexes && relatedLots(indexes, api);
  for (const row of catalogue.rows) {
    const candidates = catalogue.candidates.filter(
      (item) => row.dins.includes(item.din) && row.codes.includes(item.code)
    );
    row.comparisons = Object.fromEntries(
      candidates.map((item) => [item.code, compare(row, item)])
    );
    row.scenarioGroups = [];
    if (!indexes) {
      row.strategies = Object.fromEntries(
        Array.from('ABCDE', (key) => [
          key,
          outcome('unavailable', 'Production rejected snapshot')
        ])
      );
      continue;
    }
    const baseline = (catalogueIndexes) =>
      productionResult(
        api.resolveNvcProductAndLot(null, row.gtin, catalogueIndexes),
        api
      );
    row.strategies = {
      A:
        !row.valid ||
        row.issues.includes('invalid-din') ||
        row.issues.includes('missing-din') ||
        row.dins.length > 1
          ? outcome('review', 'Invalid identifier or contradictory DIN mapping')
          : baseline(indexes),
      B: baseline(effectiveIndexes),
      C: classify(row, candidates, ['formulation'], indexes, api),
      D: classify(row, candidates, quantitative, indexes, api),
      E: classify(row, candidates, all, indexes, api)
    };
    const groups = new Map();
    for (const { lot, evidence } of row.dins.length === 1
      ? lots.get(row.dins[0]) || []
      : []) {
      const result = withLot(row, candidates, evidence, indexes, api);
      const info = api.resolveNvcProductAndLot(lot, row.gtin, effectiveIndexes);
      const baseline = {
        ...productionResult(info, api),
        lotStatus: info.nvc_lot_status
      };
      const signature = JSON.stringify([result, baseline]);
      if (!groups.has(signature))
        groups.set(signature, { result, baseline, lots: [] });
      groups.get(signature).lots.push(lot);
    }
    row.scenarioGroups = [...groups.values()];
  }
}
