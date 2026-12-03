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
      'The experiment needs an observed GTIN. It cannot resolve a lot-only input.'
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
    const code = api.normalizeCodeKey(record.identifier);
    const [lot, gtin] = isLot
      ? [record.lotNumber, null]
      : [null, record.identifier];
    const select = (map, key) =>
      new Map(map.has(key) ? [[key, map.get(key)]] : []);
    // Keep the results of validating the whole overlay. Isolating a duplicate
    // before validation could make a rejected record look safe in the report.
    const isolated = {
      ...overlay,
      gtins: select(overlay.gtins, isLot ? undefined : code),
      lots: new Map(
        isLot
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
      isolatedEntry.productStatus === 'resolved' &&
      (!isLot || isolatedEntry.lotStatus === 'matched');
    let necessity = null;
    if (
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
      experimentalCouldReplace:
        assessed && !experimental.limitation
          ? sameResolution(experimental.resolution, isolatedEntry)
          : null
    };
  });
  return {
    version: overlay.version,
    issues: overlay.issues,
    experiment: experiment.limitation
      ? { limitation: experiment.limitation }
      : {
          algorithmVersion: experiment.algorithmVersion,
          commit: experiment.commit
        },
    records
  };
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
    return `${product} · Agent ${agent} · lot ${result.lotStatus}`;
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
          ? `${lotNumber} (${identifier})`
          : identifier || '(missing code)';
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
        `### ${kind === 'lot' ? 'Lot' : 'GTIN'} ${escape(reference)}`,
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
