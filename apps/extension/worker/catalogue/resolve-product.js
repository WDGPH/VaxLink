function commonNvcValue(values) {
  return values.length && values.every((value) => value === values[0])
    ? values[0] || null
    : null;
}

function nvcCandidateCodes(candidates) {
  return [...new Set(candidates.map(({ code }) => code))].sort();
}

function readGtinProduct(gtin, indexes) {
  return (
    indexes.overlay?.gtins.get(gtin) || readOfficialGtinProduct(gtin, indexes)
  );
}

function readOfficialGtinProduct(gtin, indexes) {
  const mappings = indexes.gtinsByCode[gtin] || [];
  const dins = [...new Set(mappings.map(({ din }) => din))];
  const candidates = dins.flatMap((din) => indexes.productsByDin[din] || []);
  const brand = commonNvcValue(mappings.map((record) => record.brand));
  return {
    candidates,
    din: dins.length === 1 ? dins[0] : null,
    brand,
    source: dins.length ? 'gtin' : null,
    contradictory: dins.length > 1
  };
}

function readLotEvidence(concept, indexes) {
  const refs = getLotTradenameReferences(concept);
  const codes = [
    ...new Set(refs.map(({ code }) => normalizeCodeKey(code)).filter(Boolean))
  ];
  const mapping = readNvcLotMapping(concept, indexes);
  const dins = [...new Set([...extractLotDINs(concept), ...mapping.dins])];
  const din = dins.length === 1 ? dins[0] : null;
  let candidates = codes.flatMap((code) => indexes.productsByCode[code] || []);
  if (!codes.length) {
    candidates = din
      ? indexes.productsByDin[din] || []
      : refs.flatMap(
          ({ display, raw }) =>
            indexes.productsByName[normalizeNameKey(display || raw)] || []
        );
  }
  if (din) {
    if (candidates.some((candidate) => candidate.din === din)) {
      candidates = candidates.filter((candidate) => candidate.din === din);
    } else {
      candidates = candidates.filter((candidate) => !candidate.din);
    }
  }
  return {
    concept,
    codes,
    din,
    candidates,
    mapping,
    unverifiedCodes: codes.filter(
      (code) => !indexes.productsByCode[code]?.length
    ),
    contradictory:
      dins.length > 1 ||
      (din &&
        codes.some((code) => indexes.productsByCode[code]?.length) &&
        !candidates.length),
    ...indexes.overlay?.lots.get(concept)
  };
}

function readNvcLotMapping(concept, indexes) {
  const lotKey = normalizeCodeKey(extractLotNumber(concept));
  const exact = indexes.lotMappingsByCode[normalizeCodeKey(concept.code)] || [];
  // A lot-number mapping is insufficient to distinguish duplicate records.
  // A mapping by exact lot code can still address either individual record.
  const byNumber =
    indexes.lotsByNumber[lotKey]?.length === 1
      ? indexes.lotMappingsByNumber[lotKey] || []
      : [];
  const records = [...new Set([...exact, ...byNumber])];
  return {
    tradename: commonNvcValue(
      records.map(({ tradename }) => tradename).filter(Boolean)
    ),
    dins: records.flatMap(({ dins }) => dins)
  };
}

function assembleNvcProduct(candidates, din) {
  const codes = nvcCandidateCodes(candidates);
  if (!codes.length) return {};
  const equivalentNimenrix =
    din === '02402904' &&
    codes.length === 2 &&
    codes[0] === '19351000087108' &&
    codes[1] === '21781000087106' &&
    candidates.every(({ genericCode }) => genericCode === '7121000087107') &&
    [
      'tradename',
      'generic_name',
      'disease',
      'antigen',
      'route',
      'strength',
      'dose_value',
      'dose_unit'
    ].every((field) =>
      candidates.every(({ info }) => info[field] === candidates[0].info[field])
    );
  // Health Canada transferred this DIN from GSK to Pfizer. A common
  // clinical identity is supported, but a supplier choice is not.
  // https://health-products.canada.ca/noc-ac/nocInfo?lang=eng&no=17720
  const conflictingPresentation =
    candidates.some(({ conflictingGenericCodes }) => conflictingGenericCodes) ||
    new Set(candidates.map(({ genericCode }) => genericCode).filter(Boolean))
      .size > 1 ||
    ['strength', 'dose_value', 'dose_unit'].some(
      (field) =>
        new Set(candidates.map(({ info }) => info[field]).filter(Boolean))
          .size > 1
    );
  if ((codes.length > 1 && !equivalentNimenrix) || conflictingPresentation) {
    return {
      nvc_product_status: 'ambiguous',
      nvc_candidate_codes: codes.slice(0, 8),
      tradename: commonNvcValue(candidates.map(({ info }) => info.tradename))
    };
  }
  const info = {};
  for (const field of Object.keys(candidates[0].info)) {
    info[field] = commonNvcValue(
      candidates.map((candidate) => candidate.info[field])
    );
  }
  if (!info.tradename && !info.generic_name) return {};
  const passive = candidates[0].passiveImmunizingAgent;
  return {
    ...info,
    tradename:
      commonNvcValue(candidates.map(({ presentation }) => presentation)) ||
      info.tradename,
    nvc_product_status: 'resolved',
    nvc_concept_code: codes.length === 1 ? codes[0] : null,
    nvc_generic_code: commonNvcValue(
      candidates.map(({ genericCode }) => genericCode)
    ),
    nvc_passive_immunizing_agent:
      typeof passive === 'boolean' &&
      candidates.every(
        (candidate) => candidate.passiveImmunizingAgent === passive
      )
        ? passive
        : null,
    ...(equivalentNimenrix
      ? { nvc_candidate_codes: codes, manufacturer: null }
      : {})
  };
}

function resolveNvcProductAndLot(lot, gtin, indexes) {
  const lotKey = typeof lot === 'string' ? normalizeCodeKey(lot) : '';
  const gtinProduct = readGtinProduct(exactNvcGtin(gtin), indexes);
  const lotRecords = indexes.lotsByNumber[lotKey] || [];
  const lots = lotRecords.map((concept) => readLotEvidence(concept, indexes));
  let productCandidates = gtinProduct.candidates;
  let source = gtinProduct.source;
  let lotStatus = 'missing';
  let matchedLot;

  if (lots.length && gtinProduct.contradictory) {
    lotStatus = 'conflict';
  } else if (lots.length) {
    const supported = lots.filter(
      (record) => !record.contradictory && !record.unverifiedCodes.length
    );
    const compatible = gtinProduct.din
      ? supported.filter((record) => isCompatibleNvcLot(record, gtinProduct))
      : supported;
    const unknown =
      lots.some((record) => record.unverifiedCodes.length) ||
      (supported.length && supported.length !== lots.length) ||
      (gtinProduct.din &&
        supported.some((record) => !record.din && !record.codes.length));
    if (unknown || compatible.length > 1) {
      lotStatus = 'ambiguous';
    } else if (!compatible.length) {
      lotStatus = 'conflict';
    } else {
      [matchedLot] = compatible;
      lotStatus = 'matched';
      if (gtinProduct.din) {
        const supportedCodes = nvcCandidateCodes(matchedLot.candidates);
        const narrowed = productCandidates.filter(({ code }) =>
          supportedCodes.includes(code)
        );
        if (narrowed.length && narrowed.length < productCandidates.length) {
          productCandidates = narrowed;
          source = matchedLot.corrected ? 'lot_correction' : 'gtin_lot';
        }
      } else if (!gtinProduct.contradictory) {
        productCandidates = matchedLot.candidates;
        source = matchedLot.corrected ? 'lot_correction' : 'lot';
      }
    }
  }

  const din = gtinProduct.din || matchedLot?.din || null;
  const info = gtinProduct.contradictory
    ? {
        nvc_product_status: 'ambiguous',
        nvc_candidate_codes: nvcCandidateCodes(productCandidates).slice(0, 8)
      }
    : assembleNvcProduct(productCandidates, din);
  if (lotStatus === 'ambiguous' && !info.nvc_product_status) {
    const codes = [...new Set(lots.flatMap((record) => record.codes))].sort();
    if (codes.length) {
      info.nvc_product_status = 'ambiguous';
      info.nvc_candidate_codes = codes.slice(0, 8);
    }
  }
  if (
    matchedLot &&
    gtinProduct.din &&
    info.nvc_product_status === 'ambiguous'
  ) {
    lotStatus = 'ambiguous';
    matchedLot = null;
  }
  const result = {
    nvc_product_status: 'unidentified',
    ...info,
    nvc_product_source: source || null,
    nvc_gtin_din: gtinProduct.din || null,
    nvc_lot_status: lotStatus,
    nvc_lot_matched: lotStatus === 'matched',
    din,
    tradename: info.tradename || gtinProduct.brand || null
  };
  if (matchedLot) {
    const { concept } = matchedLot;
    if (matchedLot.corrected) result.nvc_lot_source = 'lot_correction';
    result.lot_number = extractLotNumber(concept);
    result.lot_expiry = extractLotExpiry(concept);
    const original = concept.property?.find(
      ({ code }) => code === 'originalExpiryDate'
    )?.valueDateTime;
    if (original && original !== result.lot_expiry) {
      result.nvc_original_expiry = original;
      // A revised date alone does not establish that an extension was approved.
      const approval = concept.property.find(
        ({ code }) => code === 'shelfLifeExtensionApprovalDate'
      )?.valueDateTime;
      if (approval) result.nvc_extension_approved = approval;
    }
    if (info.nvc_product_status !== 'resolved') {
      const names = getLotTradenameReferences(concept).map(
        ({ display, raw }) => display || raw
      );
      result.tradename ||=
        commonNvcValue(names.filter(Boolean)) ||
        matchedLot.mapping.tradename ||
        null;
    }
    if (info.nvc_product_status === 'resolved' && !info.nvc_candidate_codes) {
      result.manufacturer ||= extractLotManufacturer(concept);
    }
  }
  if (source === 'gtin_correction' || source === 'gtin_supplement')
    result.nvc_override = 'gtin';
  if (source === 'lot_correction') result.nvc_override = 'lot';
  return result;
}

function isCompatibleNvcLot(record, gtinProduct) {
  if (!record.din && !record.codes.length) return false;
  if (record.din && record.din !== gtinProduct.din) return false;
  const codes = nvcCandidateCodes(record.candidates);
  if (codes.length) {
    return gtinProduct.candidates.some(({ code }) => codes.includes(code));
  }
  if (record.codes.length) {
    return gtinProduct.candidates.some(({ code }) =>
      record.codes.includes(code)
    );
  }
  return record.din === gtinProduct.din;
}
