const NVC_GTIN_CORRECTIONS = {
  // NVC 1.140 GS1 descriptions explicitly distinguish these packages, whose
  // DINs are shared by adult and pediatric concepts.
  // https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC
  '00067055042966': ['02229702', '6901000087101'],
  '00067055042997': ['02229702', '6891000087102'],
  '00067055045233': ['02243676', '6931000087109'],
  // Documented local correction, absent from the NVC 1.140 GTIN subset.
  '00067055046339': ['02243676', '6951000087100']
};

// The NVC lists both presentations for these previously verified adult lots.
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

function readGtinProduct(gtin, indexes) {
  const mappings = indexes.gtinsByCode[gtin] || [];
  const dins = [...new Set(mappings.map(({ din }) => din))];
  const candidates = dins.flatMap((din) => indexes.productsByDin[din] || []);
  const brand = commonNvcValue(mappings.map((record) => record.brand));
  const [expectedDin, expectedCode] = NVC_GTIN_CORRECTIONS[gtin] || [];
  if (expectedCode) {
    const corrected = (indexes.productsByCode[expectedCode] || []).filter(
      ({ din }) => din === expectedDin || (!din && gtin === '00067055046339')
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
    if (dins.length) return { candidates, brand, contradictory: true };
  }
  return {
    candidates,
    din: dins.length === 1 ? dins[0] : null,
    brand,
    source: dins.length === 1 ? 'gtin' : null,
    contradictory: dins.length > 1
  };
}

function readLotEvidence(concept, lotKey, indexes) {
  const refs = getLotTradenameReferences(concept);
  const codes = [
    ...new Set(refs.map(({ code }) => normalizeCodeKey(code)).filter(Boolean))
  ];
  const { info: mapping, dins: mappedDins } = readNvcLotMapping(
    concept,
    indexes
  );
  const dins = [...new Set([...extractLotDINs(concept), ...mappedDins])];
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
  const [expectedDin, expectedCode] = Object.hasOwn(NVC_LOT_CORRECTIONS, lotKey)
    ? NVC_LOT_CORRECTIONS[lotKey]
    : [];
  const corrected =
    expectedCode &&
    codes.includes(expectedCode) &&
    (!din || din === expectedDin) &&
    candidates.filter(({ code }) => code === expectedCode);
  return {
    concept,
    codes,
    din,
    candidates: corrected?.length ? corrected : candidates,
    corrected: Boolean(corrected?.length),
    mapping,
    contradictory:
      dins.length > 1 ||
      (din &&
        codes.some((code) => indexes.productsByCode[code]?.length) &&
        !candidates.length)
  };
}

function readNvcLotMapping(concept, indexes) {
  const lotKey = normalizeLotMapKey(extractLotNumber(concept));
  const exact = indexes.lotMappingsByCode[normalizeCodeKey(concept.code)] || [];
  // A punctuation-insensitive alias is useful only when it represents a single
  // catalogue record. Exact lot code mappings can still identify either row.
  const byNumber =
    indexes.lotsByMappingKey[lotKey]?.length === 1
      ? indexes.lotMappingsByNumber[lotKey] || []
      : [];
  const records = [...new Set([...exact, ...byNumber])];
  const info = {};
  for (const field of Object.keys(records[0] || {})) {
    info[field] = commonNvcValue(
      records.map((record) => record[field]).filter(Boolean)
    );
  }
  return {
    info,
    dins: [
      ...new Set(
        records.map((record) => exactNvcDin(record.din)).filter(Boolean)
      )
    ]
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

function resolveNvcProductAndLot(lot, gtin, indexes) {
  const lotKey = typeof lot === 'string' ? normalizeCodeKey(lot) : '';
  const gtinProduct = readGtinProduct(exactNvcGtin(gtin), indexes);
  const lotRecords = indexes.lotsByNumber[lotKey] || [];
  const lots = lotRecords.map((concept) =>
    readLotEvidence(concept, lotKey, indexes)
  );
  let productCandidates = gtinProduct.candidates;
  let source = gtinProduct.source;
  let lotStatus = 'missing';
  let matchedLot;

  if (lots.length && gtinProduct.contradictory) {
    lotStatus = 'conflict';
  } else if (lots.length) {
    const supported = lots.filter((record) => !record.contradictory);
    const compatible = gtinProduct.din
      ? supported.filter((record) => isCompatibleNvcLot(record, gtinProduct))
      : supported;
    const unknown =
      gtinProduct.din &&
      supported.some((record) => !record.din && !record.codes.length);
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
    if (
      info.nvc_product_status === 'resolved' &&
      (source === 'lot' || source === 'lot_correction')
    ) {
      mergeDefinedVaccineFields(result, {
        ...matchedLot.mapping,
        ...Object.fromEntries(Object.entries(info).filter(([, value]) => value))
      });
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
