function describe(info, coverage) {
  const { agent, reason } = coverage(info);
  return {
    productStatus: info.nvc_product_status ?? 'unidentified',
    tradename: info.nvc_concept_code ?? null,
    candidates: info.nvc_candidate_codes ?? [],
    din: info.din ?? null,
    presentation: info.tradename ?? null,
    genericCode: info.nvc_generic_code ?? null,
    genericName: info.generic_name ?? null,
    route: info.route ?? null,
    strength: info.strength ?? null,
    dose: info.dose_value ?? null,
    doseUnit: info.dose_unit ?? null,
    agent: agent ?? null,
    agentReason: reason ?? null,
    lotStatus: info.nvc_lot_status ?? 'missing',
    ...(info.nvc_lot_source === 'lot_addition' && {
      lotSource: info.nvc_lot_source
    }),
    expiry: info.lot_expiry ?? null,
    originalExpiry: info.nvc_original_expiry ?? null,
    extensionApproved: info.nvc_extension_approved ?? null
  };
}

function readExperiment(input, bundleHash) {
  const { presentations } = input || {};
  let limitation;
  if (input === undefined)
    limitation = 'No experimental presentation report supplied.';
  else if (input?.catalogue?.hash !== bundleHash)
    limitation = 'The experimental report used a different NVC bundle.';
  else if (
    presentations?.algorithmVersion !== '1.0' ||
    presentations.status !== 'complete' ||
    !Array.isArray(presentations.rows)
  )
    limitation = 'Expected a complete experimental report from algorithm 1.0.';
  if (limitation) return { limitation };
  const rows = new Map(presentations.rows.map((row) => [row?.gtin, row]));
  if (rows.size !== presentations.rows.length || rows.has(undefined))
    return {
      limitation: 'The experimental report has missing or duplicate GTINs.'
    };
  const commit = /^[a-f0-9]{40}$/.test(input.commit) ? input.commit : null;
  return { algorithmVersion: presentations.algorithmVersion, commit, rows };
}

function compareExperiment(record, experiment, indexes, api) {
  const unavailable = (limitation) => ({ status: 'unavailable', limitation });
  if (record.kind === 'lot')
    return unavailable(
      record.intent === 'addition'
        ? 'The package experiment cannot establish a lot association.'
        : 'The experiment needs an observed GTIN. It cannot resolve a lot-only input.'
    );
  if (experiment.limitation) return unavailable(experiment.limitation);
  const row = experiment.rows.get(record.identifier);
  const choice = row?.strategies?.E;
  if (
    !['resolved', 'equivalent', 'ambiguous', 'review', 'unidentified'].includes(
      choice?.status
    )
  )
    return unavailable('The experimental report has no result for this GTIN.');

  const { status, code, agent, agentReason, reason } = choice;
  const result = { status, tradename: code, agent, agentReason, reason };
  if (status !== 'resolved') return result;
  if (!row.valid || row.issues?.length !== 0 || row.dins?.length !== 1)
    return unavailable(
      'The experimental GTIN record lacks a verified, unique DIN.'
    );

  // The experiment records a choice. Read the clinical fields and Agent again
  // with this checkout's own terminology and rules before comparing the choice.
  const [din] = row.dins;
  const upstream = indexes.gtinsByCode[record.identifier] || [];
  if (!upstream.length || upstream.some((mapping) => mapping.din !== din))
    return unavailable(
      'The experimental DIN disagrees with the current official index.'
    );
  const candidates = (indexes.productsByDin[din] || []).filter(
    (item) => item.code === code
  );
  const resolution = describe(
    { ...api.assembleNvcProduct(candidates, din), din },
    api.coverage
  );
  if (
    resolution.productStatus !== 'resolved' ||
    resolution.tradename !== code ||
    resolution.agent !== agent ||
    (resolution.agentReason || (agent === null ? 'no decision' : null)) !==
      agentReason
  )
    return {
      ...result,
      limitation:
        'This checkout did not reproduce the experimental product or Agent decision.'
    };
  return { ...result, resolution };
}

const sameResolution = (left, right) =>
  JSON.stringify(left) === JSON.stringify(right);

export function reviewCatalogueOverlay(
  indexes,
  overlay,
  input,
  bundleHash,
  api
) {
  const experiment = readExperiment(input, bundleHash);
  const records = overlay.records.map((record) => {
    const isLot = record.kind === 'lot';
    const localLot = isLot && record.intent === 'addition';
    const code = api.normalizeCodeKey(record.identifier);
    const [lot, gtin] = isLot
      ? [record.lotNumber, record.gtin ?? null]
      : [null, record.identifier];
    const select = (map, key) =>
      new Map(map.has(key) ? [[key, map.get(key)]] : []);
    // Keep the results of validating the whole overlay. Isolating a duplicate
    // before validation could make a rejected record look safe in the report.
    const isolated = {
      labels: new Map(),
      equivalences: new Map(),
      gtins: select(overlay.gtins, isLot ? undefined : code),
      lotAdditions: select(overlay.lotAdditions, localLot ? gtin + lot : null),
      lots: new Map(
        isLot && !localLot
          ? [...overlay.lots].filter(
              ([concept]) => concept.code === record.identifier
            )
          : []
      )
    };
    const resolve = (catalogue) =>
      describe(api.resolveNvcProductAndLot(lot, gtin, catalogue), api.coverage);
    const official = resolve(indexes);
    const reviewedOverlay = resolve({ ...indexes, overlay });
    const isolatedEntry = resolve({ ...indexes, overlay: isolated });
    const experimental = compareExperiment(record, experiment, indexes, api);
    const assessed =
      record.inRange === true &&
      isolatedEntry.productStatus === 'resolved' &&
      (!isLot || isolatedEntry.lotStatus === 'matched');
    // Lot additions check for an exact upstream replacement. For corrections,
    // a disappearing lot can be routine. Only flag ambiguity while the
    // original lot concept is still present under the same printed number.
    const retirementGap = localLot
      ? record.retirementGap
      : record.afterRange === true &&
        (isLot
          ? (official.productStatus === 'ambiguous' ||
              official.lotStatus === 'ambiguous') &&
            !!indexes.lotsByNumber[api.normalizeCodeKey(lot)]?.some(
              (concept) => concept.code === record.identifier
            )
          : official.productStatus !== 'resolved');
    let necessity = null;
    // A local lot can depend on a reviewed GTIN. It never creates a match in
    // the NVC, even when the same scan resolves the product independently.
    if (
      localLot &&
      record.applied &&
      reviewedOverlay.lotSource === 'lot_addition'
    )
      necessity = 'Still necessary on this snapshot';
    else if (
      assessed &&
      ['no_longer_requires_overlay', 'consistent_with_overlay'].includes(
        record.upstreamState
      )
    )
      necessity = sameResolution(isolatedEntry, official)
        ? 'Unnecessary on this snapshot'
        : 'Still changes the result';
    else if (assessed && record.applied)
      necessity = sameResolution(isolatedEntry, official)
        ? 'Unnecessary on this snapshot'
        : 'Still necessary on this snapshot';
    return {
      ...record,
      official,
      experimental,
      reviewedOverlay,
      isolatedEntry,
      necessity,
      retirementGap,
      experimentalCouldReplace:
        assessed && !experimental.limitation
          ? sameResolution(experimental.resolution, isolatedEntry)
          : null
    };
  });
  return {
    version: overlay.version,
    issues: overlay.issues,
    presentations: overlay.presentations.map(
      ({ identifier, intent, key, din, nvcVersions, inRange }) => {
        const group =
          (din ? indexes.productsByDin : indexes.productsByCode)[key] || [];
        // Supplier records can share a product name even when the NVC
        // cannot resolve the DIN to a single tradename concept.
        const product = api.commonNvcValue(group.map((c) => c.info.tradename));
        const official = din
          ? api.assembleNvcProduct(group, din).nvc_product_status
          : product;
        const row = {
          identifier,
          intent,
          key,
          nvcVersions,
          inRange,
          product,
          official
        };
        if (inRange === false) return { ...row, assessment: 'Inactive' };
        const reviewed =
          din && overlay.equivalences.has(din)
            ? api.assembleNvcProduct(group, din, overlay).nvc_product_status
            : overlay.labels.get(key);
        const assessment = !reviewed
          ? 'Check evidence'
          : reviewed === official
            ? 'Retirement review'
            : 'Still needed';
        return { ...row, reviewed, assessment };
      }
    ),
    experiment: experiment.limitation
      ? { limitation: experiment.limitation }
      : {
          algorithmVersion: experiment.algorithmVersion,
          commit: experiment.commit
        },
    records
  };
}

export function formatPresentationReview(overlay, escape) {
  if (!overlay.presentations.length) return [];
  return [
    '',
    '| Presentation rule | NVC product | Tradename code or DIN | NVC versions | VaxLink result | Assessment |',
    '|---|---|---|---|---|---|',
    ...overlay.presentations.map((row) => {
      const result = row.reviewed || '—';
      const cells = [
        row.identifier,
        row.product || '—',
        row.key,
        row.nvcVersions || '—',
        row.intent === 'equivalence' && row.official
          ? row.official + ' → ' + result
          : result,
        row.assessment
      ];
      return '| ' + cells.map(escape).join(' | ') + ' |';
    }),
    ''
  ];
}

export function formatOverlayReview(overlay, escape) {
  const describeResult = (result) => {
    const product = [
      result.productStatus,
      result.tradename || result.candidates.join(', '),
      result.presentation
    ]
      .filter(Boolean)
      .join(' · ');
    const agent =
      result.agent ||
      ['review', result.agentReason].filter(Boolean).join(' · ');
    const lot =
      result.lotSource === 'lot_addition'
        ? 'reviewed locally, missing from the NVC, expiry unverified'
        : result.lotStatus;
    return `${product} · Agent ${agent} · lot ${lot}`;
  };
  return [
    '## WDGPH catalogue overlay review',
    '',
    `Overlay version ${escape(overlay.version ?? 'unavailable')}.`,
    overlay.experiment.limitation
      ? escape(overlay.experiment.limitation)
      : `Compared with experimental GTIN presentation resolution ${escape(overlay.experiment.algorithmVersion)} for this bundle.`,
    '',
    ...overlay.issues.map((issue) => `- ${escape(issue)}`),
    ...formatPresentationReview(overlay, escape),
    ...overlay.records.map((record) => {
      const {
        kind,
        identifier,
        lotNumber,
        intent,
        din,
        tradename,
        upstreamState,
        detail,
        necessity,
        official,
        reviewedOverlay,
        isolatedEntry,
        experimental,
        experimentalCouldReplace
      } = record;
      const reference =
        kind === 'lot' && lotNumber
          ? `${lotNumber} (${identifier})${record.gtin ? ' · GTIN ' + record.gtin : ''}`
          : identifier || '(missing code)';
      const heading = `### ${kind === 'lot' ? 'Lot' : 'GTIN'} ${escape(reference)} · NVC ${escape(record.nvcVersions || '—')}`;
      if (record.inRange === false)
        return [
          '',
          heading,
          '',
          record.retirementGap
            ? 'Inactive · Unresolved after retirement.'
            : 'Inactive for this NVC release.',
          '',
          `- Official NVC · ${escape(describeResult(official))}`
        ].join('\n');
      const experiment = [
        experimental.status,
        experimental.tradename,
        experimental.agent,
        experimental.limitation || experimental.reason
      ]
        .filter(Boolean)
        .join(' · ');
      const replacement =
        experimentalCouldReplace === null
          ? 'Replacement not assessed'
          : experimentalCouldReplace
            ? 'Experiment reproduces the result on this snapshot'
            : 'Experiment does not reproduce the result';
      return [
        '',
        heading,
        '',
        `${escape(intent || 'Unknown intent')} · DIN ${escape(din || 'unknown')} · Tradename ${escape(tradename || 'resolved by DIN')}.`,
        `${escape(upstreamState.replaceAll('_', ' '))}${detail ? ` · ${escape(detail.replace(/\.$/, ''))}` : ''}. ${necessity || 'Necessity not assessed'}.`,
        '',
        `- Official NVC · ${escape(describeResult(official))}`,
        `- Reviewed overlay · ${escape(describeResult(reviewedOverlay))}`,
        `- This entry alone · ${escape(describeResult(isolatedEntry))}`,
        `- Experiment · ${escape(experiment.replace(/\.$/, ''))}. ${replacement}.`
      ].join('\n');
    }),
    '',
    'Review supporting evidence and older catalogue caches before retiring an entry.'
  ].join('\n');
}
