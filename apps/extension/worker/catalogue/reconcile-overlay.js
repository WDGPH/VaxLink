function overlayDecision(upstreamState, detail, evidence) {
  return { upstreamState, detail, evidence };
}

// Never use an inactive target to resolve ambiguity. Require a known GTIN
// or lot to stand on its own before letting the other narrow the result.
function outsideOverlayRange(official, block) {
  const resolved =
    official &&
    !official.contradictory &&
    !official.unverifiedCodes?.length &&
    assembleNvcProduct(official.candidates, official.din).nvc_product_status ===
      'resolved';
  return overlayDecision(
    'outside_version_range',
    'No matching NVC release interval.',
    resolved ? null : block
  );
}

function sameOverlayCodes(actual, expected) {
  const distinct = new Set(actual);
  return (
    distinct.size === expected.length &&
    expected.every((code) => distinct.has(code))
  );
}

// Any NVC product for the DIN takes precedence over a reviewed local product.
function reviewedProductsByDin(din, indexes, overlay) {
  const official = indexes.productsByDin[din];
  return official?.length ? official : overlay?.localProducts?.get(din) || [];
}

function reviewedCandidates(record, indexes, overlay) {
  const candidates = reviewedProductsByDin(record.din, indexes, overlay).filter(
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

function packageConflict(concept, din, tradename) {
  const dins = (concept.property || []).filter(
    (p) => p.code === 'drugIdentificationNumber'
  );
  if (
    !dins.length ||
    dins.some((p) => p.valueCoding?.code !== din) ||
    hasForeignCoding(concept)
  )
    return 'The upstream package has a missing, changed or conflicting DIN or coding system.';
  if (getLotTradenameReferences(concept).some((ref) => ref.code !== tradename))
    return 'An upstream tradename disagrees with the reviewed presentation.';
}

function reconcileOverlayGtin(record, indexes, overlay) {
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
  if (!record.inRange) return outsideOverlayRange(official, block);
  const candidates = reviewedCandidates(record, indexes, overlay);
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
      record.intent === 'disambiguation' &&
      !indexes.hasGtinCodeSystem &&
      predatesNvcGtinTable(indexes.catalogueInfo.releaseVersion) &&
      sameOverlayCodes(
        nvcCandidateCodes(indexes.productsByDin[record.din] || []),
        record.expectedCodes
      );
    // Without a reviewed package, a conflicting lot could select a different presentation.
    if (!historical && record.intent === 'disambiguation')
      return overlayDecision(
        'reference_missing_or_changed',
        'The package needed to verify this correction is missing.',
        block
      );
    return overlayDecision(
      'still_missing',
      historical
        ? 'This reviewed historical release predates the GTIN table.'
        : 'The official catalogue has no record for this GTIN.',
      reviewed
    );
  }
  for (const concept of concepts) {
    const conflict = packageConflict(concept, record.din, candidates[0].code);
    if (conflict)
      return overlayDecision('contradictory_evidence', conflict, block);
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
  if (concepts.every((c) => getLotTradenameReferences(c).length))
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
  const [concept] = concepts;
  const official = concepts.length === 1 && readLotEvidence(concept, indexes);
  const blocked = { contradictory: true };
  if (!record.inRange && record.intent === 'correction')
    return outsideOverlayRange(official, blocked);
  if (!official)
    return overlayDecision(
      'reference_missing_or_changed',
      concepts.length
        ? 'Several upstream records match this lot rule.'
        : 'The reviewed lot concept is missing.',
      blocked
    );
  const numbers = (concept.property || []).filter(
    (p) => p.code === 'lotNumber'
  );
  const candidates = reviewedCandidates(record, indexes);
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
  if (
    record.intent === 'addition' ||
    !sameOverlayCodes(official.codes, record.expectedCodes)
  )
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

// Match exactly at scan time, but reject reuses under the NVC's broader
// comparison so two local claims can never describe the same upstream lot.
function reconcileLotAddition(record, indexes, overlay) {
  const key = normalizeCodeKey(record.lotNumber);
  if (
    overlay.records.some(
      (other) => other !== record && normalizeCodeKey(other.lotNumber) === key
    )
  ) {
    const message = 'Duplicate local lot for ' + record.identifier;
    overlay.issues.push(message);
    return overlayDecision('not_assessable', message);
  }
  const candidates = reviewedCandidates(record, indexes, overlay);
  if (!candidates.length)
    return overlayDecision(
      'reference_missing_or_changed',
      'The reviewed DIN, tradename and generic must identify one presentation.'
    );
  if (indexes.conflictingLotNumbers.has(key))
    return overlayDecision(
      'contradictory_evidence',
      'An upstream lot record has conflicting identifiers or printed lot numbers.'
    );
  const concepts = indexes.lotsByNumber[key];
  if (concepts?.length) {
    const { upstreamState, detail } = reconcileOverlayLot(
      record,
      indexes,
      concepts
    );
    // Even a conflicting upstream lot takes precedence over the local entry.
    return overlayDecision(upstreamState, detail);
  }
  if (indexes.lotMappingsByNumber[key]?.length)
    return overlayDecision(
      'contradictory_evidence',
      'An upstream lot mapping exists without a corresponding lot record.'
    );
  return overlayDecision(
    'still_missing',
    'The reviewed lot identifies the product. The NVC has no lot record or verified expiry.',
    // A rule for a local product takes its generic from the product record.
    {
      ...record,
      expectedGeneric: record.expectedGeneric || candidates[0].genericCode,
      candidates
    }
  );
}

// Reconcile against the complete DIN group before a lot can narrow it.
// A supplier transfer never authorizes a choice of manufacturer.
function matchesEquivalentProducts(candidates, expectedCodes) {
  return (
    sameOverlayCodes(nvcCandidateCodes(candidates), expectedCodes) &&
    candidates.every(
      (c) => c.passiveImmunizingAgent === candidates[0].passiveImmunizingAgent
    ) &&
    Object.keys(candidates[0].info).every(
      (field) =>
        field === 'manufacturer' ||
        commonNvcValue(candidates.map((c) => c.info[field]))
    )
  );
}

function reconcilePresentations(result, indexes) {
  for (const rule of result.presentations) {
    if (!rule.inRange) continue;
    const { key, din, intent, expectedCodes, expectedGeneric } = rule;
    if (
      result.presentations.some(
        (other) =>
          other !== rule &&
          other.inRange &&
          other.key === key &&
          other.din === din
      )
    ) {
      result.issues.push('Duplicate presentation rule for ' + key);
      continue;
    }
    const candidates = (din ? indexes.productsByDin : indexes.productsByCode)[
      key
    ];
    if (
      !candidates?.length ||
      candidates.some(
        (c) =>
          c.foreignDin || c.foreignGeneric || c.genericCode !== expectedGeneric
      )
    )
      continue;

    if (din) {
      if (matchesEquivalentProducts(candidates, expectedCodes))
        result.equivalences.set(din, expectedCodes);
      continue;
    }
    const brand = commonNvcValue(candidates.map((c) => c.info.tradename));
    const name = commonNvcValue(candidates.map((c) => c.clinicalName));
    if (!brand || !name || (intent === 'adult-label' && name !== brand))
      continue;
    result.labels.set(
      key,
      intent === 'adult-label' && !/\badult\b/i.test(brand)
        ? brand + ' (adult)'
        : name
    );
  }
}

// A local product stands in for a missing NVC tradename. It applies only
// while the NVC has no product for its DIN and no other rule claims the DIN.
function reconcileProducts(result, indexes) {
  for (const product of result.products) {
    const decide = (upstreamState, detail, applied = false) =>
      Object.assign(product, { upstreamState, detail, applied });
    if (!product.inRange) {
      decide('outside_version_range', 'No matching NVC release interval.');
      continue;
    }
    if (result.products.some((o) => o !== product && o.din === product.din)) {
      const message = 'Duplicate local product for DIN ' + product.din;
      result.issues.push(message);
      decide('not_assessable', message);
      continue;
    }
    if (indexes.productsByDin[product.din]?.length) {
      decide(
        'no_longer_requires_overlay',
        'The NVC now lists this DIN. Point its rules at the NVC tradename.'
      );
      continue;
    }
    result.localProducts.set(product.din, [
      {
        code: product.identifier,
        genericCode: product.genericCode,
        conflictingGenericCodes: false,
        passiveImmunizingAgent: null,
        din: product.din,
        clinicalName: null,
        info: {
          tradename: product.display,
          disease: null,
          antigen: null,
          ...product.info
        }
      }
    ]);
    decide(
      'still_missing',
      'The NVC has no product for this DIN. The reviewed product supplies its identity.',
      true
    );
  }
}

function reconcileCatalogueOverlay(bundle, indexes) {
  const result = {
    version: null,
    issues: [],
    records: [],
    labels: new Map(),
    equivalences: new Map(),
    presentations: [],
    products: [],
    localProducts: new Map(),
    gtins: new Map(),
    lots: new Map(),
    lotAdditions: new Map()
  };
  try {
    Object.assign(
      result,
      readCatalogueOverlay(bundle, indexes.catalogueInfo.releaseVersion)
    );
  } catch (error) {
    result.issues.push(error.message);
    return result;
  }
  reconcilePresentations(result, indexes);
  reconcileProducts(result, indexes);
  for (const record of result.records) {
    if (record.upstreamState) continue;
    const gtin = record.kind === 'gtin';
    const concepts =
      record.intent === 'correction'
        ? (indexes.lotByCode[normalizeCodeKey(record.identifier)] || []).filter(
            (concept) => concept.code === record.identifier
          )
        : [];
    let decision;
    const addition = record.kind === 'lot' && record.intent === 'addition';
    if (addition) {
      decision = reconcileLotAddition(record, indexes, result);
      record.retirementGap =
        record.afterRange &&
        decision.upstreamState !== 'no_longer_requires_overlay';
      if (!record.inRange) decision = outsideOverlayRange();
    } else {
      decision = gtin
        ? reconcileOverlayGtin(record, indexes, result)
        : reconcileOverlayLot(record, indexes, concepts);
    }
    const { evidence, upstreamState, detail } = decision;
    Object.assign(record, {
      upstreamState,
      detail,
      applied: Boolean(evidence && !evidence.contradictory)
    });
    if (!evidence) continue;
    if (addition) result.lotAdditions.set(record.lotNumber, evidence);
    else if (gtin) result.gtins.set(record.identifier, evidence);
    else for (const concept of concepts) result.lots.set(concept, evidence);
  }
  return result;
}
