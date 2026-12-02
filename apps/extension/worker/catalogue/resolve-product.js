const NVC_GTIN_CORRECTIONS = {
  // NVC 1.140 GS1 descriptions explicitly distinguish these packages, whose
  // DINs are shared by adult and pediatric concepts. Review if the NVC
  // GTIN-to-DIN association or the linked tradename changes.
  // https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC
  '00067055042966': ['02229702', '6901000087101'],
  '00067055042997': ['02229702', '6891000087102'],
  '00067055045233': ['02243676', '6931000087109'],
  // Documented local correction, absent from the NVC 1.140 GTIN subset.
  // https://github.com/WDGPH/VaxLink/commit/e6a3c7a
  '00067055046339': ['02243676', '6951000087100']
};

// The NVC lists both presentations for these previously verified adult lots.
// Keep each correction tied to its original DIN and exact scanned batch.
const NVC_LOT_CORRECTIONS = {
  y016312: ['02243676', '6951000087100'],
  y020519: ['02243676', '6951000087100'],
  y018089: ['02229702', '6901000087101']
};

function commonNvcValue(values) {
  return values.length && values.every((value) => value === values[0])
    ? values[0] || null
    : null;
}

function nvcCandidateCodes(candidates) {
  return [...new Set(candidates.map(({ code }) => code))].sort();
}

function readGtinProduct(gtin, indexes, omitCorrection) {
  const mappings = indexes.gtinsByCode[gtin] || [];
  const dins = [...new Set(mappings.map(({ din }) => din))];
  const candidates = dins.flatMap((din) => indexes.productsByDin[din] || []);
  const brand = commonNvcValue(mappings.map((record) => record.brand));
  const [expectedDin, expectedCode] =
    omitCorrection === gtin ? [] : NVC_GTIN_CORRECTIONS[gtin] || [];
  if (expectedCode) {
    const representations = indexes.productsByCode[expectedCode] || [];
    const legacyWithoutDin =
      gtin === '00067055046339' && !representations.some(({ din }) => din);
    const corrected = representations.filter(
      ({ din }) => din === expectedDin || legacyWithoutDin
    );
    if (
      (!dins.length || (dins.length === 1 && dins[0] === expectedDin)) &&
      corrected.length
    ) {
      return {
        candidates: corrected,
        din: expectedDin,
        brand,
        source: 'gtin_correction'
      };
    }
    if (dins.length)
      return { candidates, brand, source: 'gtin', contradictory: true };
  }
  return {
    candidates,
    din: dins.length === 1 ? dins[0] : null,
    brand,
    source: dins.length ? 'gtin' : null,
    contradictory: dins.length > 1
  };
}

function readLotEvidence(concept, lotKey, indexes, omitCorrection) {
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
  const [expectedDin, expectedCode] =
    omitCorrection !== lotKey && Object.hasOwn(NVC_LOT_CORRECTIONS, lotKey)
      ? NVC_LOT_CORRECTIONS[lotKey]
      : [];
  const corrected =
    expectedCode &&
    codes.includes(expectedCode) &&
    (!din || din === expectedDin) &&
    candidates.filter(
      (candidate) =>
        candidate.code === expectedCode &&
        (!candidate.din || candidate.din === expectedDin)
    );
  return {
    concept,
    codes,
    din,
    candidates: corrected?.length ? corrected : candidates,
    corrected: Boolean(corrected?.length),
    mapping,
    unverifiedCodes: codes.filter(
      (code) => !indexes.productsByCode[code]?.length
    ),
    contradictory:
      dins.length > 1 ||
      (din &&
        codes.some((code) => indexes.productsByCode[code]?.length) &&
        !candidates.length)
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
    ...(equivalentNimenrix
      ? { nvc_candidate_codes: codes, manufacturer: null }
      : {})
  };
}

function resolveNvcProductAndLot(lot, gtin, indexes, omitCorrection = {}) {
  const lotKey = typeof lot === 'string' ? normalizeCodeKey(lot) : '';
  const gtinProduct = readGtinProduct(
    exactNvcGtin(gtin),
    indexes,
    omitCorrection.gtin
  );
  const lotRecords = indexes.lotsByNumber[lotKey] || [];
  const lots = lotRecords.map((concept) =>
    readLotEvidence(concept, lotKey, indexes, omitCorrection.lot)
  );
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
  if (source === 'gtin_correction') result.nvc_override = 'gtin';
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
