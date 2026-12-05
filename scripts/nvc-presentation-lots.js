const unique = (values) => [...new Set(values)].sort();
const ambiguous = (result) =>
  result.nvc_lot_status === 'ambiguous' ||
  result.nvc_product_status === 'ambiguous';
const matched = ({ status, lotStatus }) =>
  lotStatus === 'matched' && ['resolved', 'equivalent'].includes(status);

export function summarizeAmbiguousLots(
  rows,
  indexes,
  effectiveIndexes,
  production,
  date
) {
  if (!indexes) return null;
  const {
    resolveNvcProductAndLot: resolve,
    readLotEvidence,
    isCompatibleNvcLot,
    extractLotDINs,
    extractLotExpiry,
    VaxLinkExpiryDate: { getExpiryStatus, parseDateToLocal }
  } = production;
  const today = parseDateToLocal(date);
  const byLot = new Map();
  for (const row of rows) {
    for (const { lots, result, baseline } of row.scenarioGroups) {
      for (const lot of lots) {
        if (!byLot.has(lot)) byLot.set(lot, []);
        byLot.get(lot).push({ row, result, baseline });
      }
    }
  }

  const lots = [];
  for (const [lot, records] of Object.entries(indexes.lotsByNumber).sort()) {
    const current = resolve(lot, null, effectiveIndexes);
    const uncorrected = resolve(lot, null, indexes);
    if (!ambiguous(current) && !ambiguous(uncorrected)) continue;
    const raw = records.map((record) => readLotEvidence(record, indexes));
    const pairs = [];
    for (const { row, result, baseline } of byLot.get(lot) || []) {
      const [din] = row.dins;
      const product = { din, candidates: indexes.productsByDin[din] || [] };
      const supported = raw.filter(
        (record) =>
          !record.contradictory &&
          !record.unverifiedCodes.length &&
          isCompatibleNvcLot(record, product)
      );
      const withoutDescriptions = resolve(lot, row.gtin, indexes);
      const dinOnly = {
        lotStatus: withoutDescriptions.nvc_lot_status,
        productStatus: withoutDescriptions.nvc_product_status,
        code: withoutDescriptions.nvc_concept_code || null
      };
      const presentation = row.strategies.E;
      // The experiment omits local corrections. Preserve the counterfactual
      // result, but keep conflicts with a verified lot out of improvement counts.
      const correctionConflict = Boolean(
        current.nvc_lot_source === 'lot_correction' &&
        result.status === 'resolved' &&
        (baseline.lotStatus === 'conflict' ||
          (current.nvc_concept_code &&
            result.code !== current.nvc_concept_code))
      );
      const descriptionDiscriminating =
        supported.length === 1 &&
        matched(result) &&
        result.status === 'resolved' &&
        result.code === presentation.code &&
        Boolean(presentation.discriminators);
      const descriptionGain =
        descriptionDiscriminating &&
        !correctionConflict &&
        (dinOnly.lotStatus !== 'matched' ||
          dinOnly.productStatus !== 'resolved');
      const productionGain =
        supported.length === 1 &&
        matched(result) &&
        !matched(baseline) &&
        !correctionConflict;
      pairs.push({
        gtin: row.gtin,
        din,
        compatibleRecords: supported.map(({ concept }) => concept.code),
        dinOnly,
        baseline,
        result,
        correctionConflict,
        descriptionDiscriminating,
        descriptionGain,
        productionGain
      });
    }
    const expiry = getExpiryStatus(uncorrected.lot_expiry, today).flag;
    lots.push({
      lot,
      codes: unique(
        raw.flatMap(({ codes, candidates }) => [
          ...codes,
          ...candidates.map(({ code }) => code)
        ])
      ),
      dins: unique(
        raw.flatMap(({ concept, din, mapping, candidates }) => [
          ...extractLotDINs(concept),
          ...mapping.dins,
          ...(din
            ? [din]
            : candidates
                .map(({ din: candidateDin }) => candidateDin)
                .filter(Boolean))
        ])
      ),
      batchStatus: current.nvc_lot_status,
      productStatus: current.nvc_product_status,
      uncorrectedBatchStatus: uncorrected.nvc_lot_status,
      uncorrectedProductStatus: uncorrected.nvc_product_status,
      correctionSuppressesAmbiguity:
        ambiguous(uncorrected) && !ambiguous(current),
      expiryStatus: ['expired', 'unknown'].includes(expiry) ? expiry : 'inDate',
      records: records.map((record) => ({
        code: record.code,
        currentExpiry: extractLotExpiry(record)
      })),
      pairs
    });
  }
  const matchedPair = ({ compatibleRecords, result, correctionConflict }) =>
    !correctionConflict && compatibleRecords.length === 1 && matched(result);
  const count = (predicate) => lots.filter(predicate).length;
  const gains = lots.flatMap(({ lot, expiryStatus, pairs }) =>
    pairs
      .filter(({ descriptionGain }) => descriptionGain)
      .map(({ gtin, din, baseline, result }) => ({
        lot,
        expiryStatus,
        din,
        gtin,
        alreadyResolved: matched(baseline) && baseline.code === result.code
      }))
  );
  const counts = {
    total: lots.length,
    productionAmbiguous: count(
      ({ batchStatus, productStatus }) =>
        batchStatus === 'ambiguous' || productStatus === 'ambiguous'
    ),
    productionBatchAmbiguous: count(
      ({ batchStatus }) => batchStatus === 'ambiguous'
    ),
    correctionSuppressesAmbiguity: count(
      ({ correctionSuppressesAmbiguity }) => correctionSuppressesAmbiguity
    ),
    withCompatibleGtin: count(({ pairs }) =>
      pairs.some(({ compatibleRecords }) => compatibleRecords.length)
    ),
    withDinOnlyResolution: count(({ pairs }) =>
      pairs.some(
        ({ dinOnly }) =>
          dinOnly.lotStatus === 'matched' &&
          dinOnly.productStatus === 'resolved'
      )
    ),
    withDescriptionDiscriminatingGtin: count(({ pairs }) =>
      pairs.some(({ descriptionDiscriminating }) => descriptionDiscriminating)
    ),
    withoutDescriptionDiscriminatingGtin: count(({ pairs }) =>
      pairs.every(({ descriptionDiscriminating }) => !descriptionDiscriminating)
    ),
    withDescriptionGain: count(({ pairs }) =>
      pairs.some(({ descriptionGain }) => descriptionGain)
    ),
    descriptionGainPairs: gains.length,
    descriptionGainGtins: unique(gains.map(({ gtin }) => gtin)).length,
    descriptionGainDins: unique(gains.map(({ din }) => din)).length,
    descriptionGainInDate: unique(
      gains
        .filter(({ expiryStatus }) => expiryStatus === 'inDate')
        .map(({ lot }) => lot)
    ).length,
    descriptionGainAlreadyResolvedPairs: gains.filter(
      ({ alreadyResolved }) => alreadyResolved
    ).length,
    withProductionGain: count(({ pairs }) =>
      pairs.some(({ productionGain }) => productionGain)
    ),
    withCorrectionConflict: count(({ pairs }) =>
      pairs.some(({ correctionConflict }) => correctionConflict)
    ),
    withoutResolvedPair: count(({ pairs }) => !pairs.some(matchedPair)),
    inDate: count(({ expiryStatus }) => expiryStatus === 'inDate'),
    expired: count(({ expiryStatus }) => expiryStatus === 'expired'),
    expiryUnknown: count(({ expiryStatus }) => expiryStatus === 'unknown')
  };
  return { hypothetical: true, lots, counts };
}
