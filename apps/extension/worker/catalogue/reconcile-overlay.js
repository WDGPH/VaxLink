function overlayDecision(upstreamState, detail, evidence) {
  return { upstreamState, detail, evidence };
}

function sameOverlayCodes(actual, expected) {
  const distinct = new Set(actual);
  return (
    distinct.size === expected.length &&
    expected.every((code) => distinct.has(code))
  );
}

function hasForeignCoding(concept) {
  const foreignDin = (concept.property || []).some(
    (p) =>
      p.code === 'drugIdentificationNumber' &&
      [p.valueCoding, ...(p.valueCodeableConcept?.coding || [])].some(
        isForeignNvcDinCoding
      )
  );
  return (
    foreignDin ||
    getLotTradenameReferences(concept).some((ref) =>
      isForeignNvcTradenameSystem(ref.system)
    )
  );
}

function reviewedCandidates(record, indexes) {
  const candidates = (indexes.productsByDin[record.din] || []).filter(
    (candidate) => !record.tradename || candidate.code === record.tradename
  );
  if (
    candidates.some(
      (c) =>
        c.foreignDin ||
        c.foreignGeneric ||
        (record.expectedGeneric && c.genericCode !== record.expectedGeneric)
    )
  )
    return [];
  const product = assembleNvcProduct(candidates, record.din);
  return product.nvc_product_status === 'resolved' && product.nvc_concept_code
    ? candidates
    : [];
}

function reconcileOverlayGtin(record, indexes) {
  const gtin = record.identifier;
  const official = readOfficialGtinProduct(gtin, indexes);
  const concepts = indexes.gtinConceptsByCode[gtin] || [];
  const block = {
    candidates: official.candidates,
    brand: null,
    din: null,
    source: official.source,
    contradictory: true
  };
  const candidates = reviewedCandidates(record, indexes);
  if (!candidates.length)
    return overlayDecision(
      'reference_missing_or_changed',
      'The reviewed DIN and tradename do not identify one presentation.',
      // A stale reviewed GTIN must not fall through to an unrelated lot.
      block
    );
  const reviewed = {
    candidates,
    din: record.din,
    brand: record.packaging.brand || official.brand,
    description: record.packaging.shortDescriptionEnglish || null,
    packageLevel: record.packaging.packageLevel || null,
    source: record.intent === 'addition' ? 'gtin_supplement' : 'gtin_correction'
  };
  if (!concepts.length) {
    // Some older releases predate the entire GS1 table. The reviewed packages
    // still identify the same presentations in those specific cached releases.
    const historical =
      indexes.hasGtinCodeSystem === false &&
      record.legacyVersions.includes(indexes.catalogueInfo.releaseVersion) &&
      sameOverlayCodes(
        nvcCandidateCodes(indexes.productsByDin[record.din] || []),
        record.expectedCodes
      );
    return overlayDecision(
      'still_missing',
      historical
        ? 'This reviewed historical release predates the GTIN table.'
        : 'The official catalogue has no record for this GTIN.',
      record.intent === 'addition' || historical ? reviewed : null
    );
  }
  const directCodes = [];
  for (const concept of concepts) {
    const dins = (concept.property || []).filter(
      (p) => p.code === 'drugIdentificationNumber'
    );
    if (
      !dins.length ||
      dins.some((p) => p.valueCoding?.code !== record.din) ||
      hasForeignCoding(concept)
    )
      return overlayDecision(
        'contradictory_evidence',
        'The upstream package has a missing, changed or conflicting DIN or coding system.',
        block
      );
    const refs = getLotTradenameReferences(concept);
    if (refs.some((ref) => !ref.code || ref.code !== candidates[0].code))
      return overlayDecision(
        'contradictory_evidence',
        'An upstream tradename disagrees with the reviewed presentation.',
        block
      );
    directCodes.push(...refs.map((ref) => ref.code));
    for (const [key, value] of Object.entries(record.packaging)) {
      const observed = (concept.property || []).filter((p) => p.code === key);
      // A new upstream addition may omit package fields. A disambiguation needs
      // the assertions that identified this package when it was reviewed.
      if (
        (!observed.length && record.intent === 'disambiguation') ||
        observed.some((p) => p.valueString !== value)
      )
        return overlayDecision(
          'contradictory_evidence',
          'The reviewed package field changed: ' + key,
          block
        );
    }
  }
  const upstream = assembleNvcProduct(official.candidates, official.din);
  if (
    upstream.nvc_product_status === 'resolved' &&
    upstream.nvc_concept_code === candidates[0].code
  )
    return overlayDecision(
      'no_longer_requires_overlay',
      'The official GTIN and DIN resolve to the reviewed presentation.'
    );
  if (
    directCodes.length &&
    concepts.every((c) => getLotTradenameReferences(c).length)
  )
    return overlayDecision(
      'consistent_with_overlay',
      'The upstream tradename agrees with the reviewed target.',
      reviewed
    );
  if (
    record.expectedCodes.length &&
    !sameOverlayCodes(
      nvcCandidateCodes(official.candidates),
      record.expectedCodes
    )
  )
    return overlayDecision(
      'reference_missing_or_changed',
      'The presentations sharing this DIN have changed.',
      block
    );
  if (record.intent === 'addition')
    return overlayDecision(
      'still_ambiguous',
      'The GTIN has appeared upstream with a shared DIN. Review the new package before narrowing it.'
    );
  return overlayDecision(
    'still_ambiguous',
    'The upstream DIN is shared by several presentations.',
    reviewed
  );
}

function reconcileOverlayLot(record, indexes, concepts) {
  if (concepts.length !== 1)
    return overlayDecision(
      'reference_missing_or_changed',
      concepts.length
        ? 'Several upstream records use this lot concept code.'
        : 'The reviewed lot concept is missing.',
      { contradictory: true }
    );
  const [concept] = concepts;
  const official = readLotEvidence(concept, indexes);
  const numbers = (concept.property || []).filter(
    (p) => p.code === 'lotNumber'
  );
  const candidates = reviewedCandidates(record, indexes);
  const blocked = { contradictory: true };
  if (
    !candidates.length ||
    numbers.length !== 1 ||
    numbers[0].valueString !== record.lotNumber
  )
    return overlayDecision(
      'reference_missing_or_changed',
      'The lot number or reviewed presentation has changed.',
      blocked
    );
  const dinProperties = (concept.property || []).filter(
    (p) => p.code === 'drugIdentificationNumber'
  );
  const exactDirectDin =
    dinProperties.length &&
    dinProperties.every((p) => {
      const values = [
        p.valueCoding?.code,
        p.valueString,
        ...(p.valueCodeableConcept?.coding || []).map((c) => c.code)
      ].filter((value) => value !== undefined);
      return values.length && values.every((value) => value === record.din);
    });
  if (
    !exactDirectDin ||
    official.din !== record.din ||
    official.contradictory ||
    official.unverifiedCodes.length ||
    hasForeignCoding(concept) ||
    getLotTradenameReferences(concept).some((ref) => !ref.code)
  )
    return overlayDecision(
      'contradictory_evidence',
      'The lot has a missing or conflicting DIN or tradename.',
      blocked
    );
  if (
    sameOverlayCodes(official.codes, [record.tradename]) &&
    assembleNvcProduct(official.candidates, official.din).nvc_concept_code ===
      record.tradename
  )
    return overlayDecision(
      'no_longer_requires_overlay',
      'The exact upstream lot now points to the reviewed presentation.'
    );
  if (!sameOverlayCodes(official.codes, record.expectedCodes))
    return overlayDecision(
      'contradictory_evidence',
      'The upstream lot associations differ from the reviewed set.',
      blocked
    );
  return overlayDecision(
    official.codes.length > 1 ? 'still_ambiguous' : 'consistent_with_overlay',
    'The exact lot and its original associations match the review.',
    { candidates, corrected: true }
  );
}

function reconcileCatalogueOverlay(bundle, indexes) {
  const result = {
    version: null,
    issues: [],
    records: [],
    gtins: new Map(),
    lots: new Map()
  };
  try {
    readCatalogueOverlay(bundle, result);
  } catch (error) {
    result.issues.push(error.message);
    return result;
  }
  // A reused lot number does not identify the reviewed batch. Even a reused
  // concept code needs attention if two different upstream records claim it.
  const lotCodes = new Set(
    result.records.filter((r) => r.kind === 'lot').map((r) => r.identifier)
  );
  const lots = new Map();
  for (const group of Object.values(indexes.lotsByNumber)) {
    for (const concept of group) {
      if (lotCodes.has(concept.code)) {
        if (!lots.has(concept.code)) lots.set(concept.code, []);
        lots.get(concept.code).push(concept);
      }
    }
  }
  for (const record of result.records) {
    if (record.upstreamState) continue;
    const gtin = record.kind === 'gtin';
    const concepts = lots.get(record.identifier) || [];
    const decision =
      record.reviewStatus !== 'reviewed'
        ? overlayDecision('not_assessable', 'This mapping awaits review.')
        : gtin
          ? reconcileOverlayGtin(record, indexes)
          : reconcileOverlayLot(record, indexes, concepts);
    const { evidence, upstreamState, detail } = decision;
    Object.assign(record, {
      upstreamState,
      detail,
      applied: Boolean(evidence && !evidence.contradictory)
    });
    if (!evidence) continue;
    if (gtin) result.gtins.set(record.identifier, evidence);
    else for (const concept of concepts) result.lots.set(concept, evidence);
  }
  return result;
}
