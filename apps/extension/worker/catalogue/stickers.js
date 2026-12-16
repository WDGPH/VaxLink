function stickerIdentity(result, selected, indexes) {
  if (result.nvc_product_status !== 'resolved') return 'unverified';
  const codes = result.nvc_concept_code
    ? [result.nvc_concept_code]
    : result.nvc_candidate_codes || [];
  if (
    !codes.includes(selected.code) ||
    (selected.din && result.din && selected.din !== result.din)
  )
    return 'mismatch';
  if (!selected.din || result.din === selected.din) return 'match';
  // A matched lot can identify a concept without identifying its DIN.
  const dins = new Set(
    codes.flatMap((code) =>
      (indexes.productsByCode[code] || []).map(({ din }) => din).filter(Boolean)
    )
  );
  return dins.size === 1 && dins.has(selected.din) ? 'match' : 'unverified';
}

function stickerRow(candidate, indexes, batch = {}) {
  const {
    strength,
    dose_value: doseValue,
    dose_unit: doseUnit
  } = candidate.info;
  const name = nvcPresentationName(candidate, indexes.overlay);
  // A missing label rule can leave several formulations with the same brand.
  const shared = indexes.productsByDin[candidate.din]?.some(
    (other) =>
      other.genericCode !== candidate.genericCode &&
      nvcPresentationName(other, indexes.overlay) === name
  );
  return {
    name,
    code: candidate.code,
    din: candidate.din || batch.din || '',
    formulation: [
      shared && candidate.info.generic_name,
      strength,
      doseValue && doseUnit && doseValue + ' ' + doseUnit
    ]
      .filter(Boolean)
      .join(' · '),
    ...batch
  };
}

function stickerPackageChoices(row, packageCodes, indexes) {
  const choices = [];
  for (const gtin of packageCodes) {
    const product = readGtinProduct(gtin, indexes);
    if (
      product.contradictory ||
      (row.din && product.din !== row.din) ||
      !product.candidates.some(({ code }) => code === row.code)
    )
      continue;
    if (!VaxLinkGS1Parser.isRetailBarcode(gtin) || /^0+$/.test(gtin)) continue;
    const identity = resolveNvcProductAndLot(row.lot, gtin, indexes);
    if (
      stickerIdentity(identity, row, indexes) !== 'match' ||
      ['conflict', 'ambiguous'].includes(identity.nvc_lot_status)
    )
      continue;
    const supporting = (indexes.gtinsByCode[gtin] || []).filter(
      ({ din }) => din === identity.din
    );
    const localPackage = supporting.length === 0;
    choices.push({
      gtin,
      source: localPackage ? 'correction' : 'nvc',
      description: localPackage
        ? (product.description ?? null)
        : commonNvcValue(supporting.map(({ description }) => description)),
      packageLevel: localPackage
        ? (product.packageLevel ?? null)
        : commonNvcValue(supporting.map(({ packageLevel }) => packageLevel))
    });
  }
  return choices;
}

async function findStickerProducts({ query, productOnly }) {
  await loadNVCBundle();
  if (!hasUsableNVCCatalogue())
    return {
      error:
        'Catalogue unavailable. You can enter the package details manually.'
    };
  const term = typeof query === 'string' ? normalizeCodeKey(query) : '';
  if (!term || term.length > 120) return { rows: [], total: 0 };
  const indexes = nvcIndexes;
  const packageCodes = [
    ...new Set([
      ...Object.keys(indexes.gtinsByCode),
      ...(indexes.overlay?.gtins.keys() || [])
    ])
  ].sort();
  const exactGtin =
    /^(?:\d{8}|\d{12,14})$/.test(term) &&
    VaxLinkGS1Parser.isRetailBarcode(term) &&
    packageCodes.includes(term.padStart(14, '0'))
      ? term.padStart(14, '0')
      : '';
  const matchedPackage = exactGtin && readGtinProduct(exactGtin, indexes);
  const matchedPackages =
    matchedPackage && !matchedPackage.contradictory
      ? matchedPackage.candidates
      : [];
  const nameTerm = normalizeNameKey(term);
  const names = new Set(
    Object.entries(indexes.productsByName)
      .filter(([name]) => nameTerm && name.includes(nameTerm))
      .flatMap(([, candidates]) => candidates)
  );
  const rows = [];
  const add = (candidate, batch) => {
    const row = stickerRow(candidate, indexes, batch);
    if (
      row.name &&
      (row.din === term ||
        normalizeCodeKey(row.lot).includes(term) ||
        normalizeCodeKey(row.name).includes(term) ||
        names.has(candidate) ||
        matchedPackages.includes(candidate))
    )
      rows.push(row);
  };
  if (productOnly) {
    for (const candidate of Object.values(indexes.productsByCode).flat())
      add(candidate);
  } else {
    for (const records of Object.values(indexes.lotsByNumber)) {
      for (const record of records) {
        const evidence = readLotEvidence(record, indexes);
        if (evidence.contradictory) continue;
        const batch = {
          lot: extractLotNumber(record),
          expiry: extractLotExpiry(record)
        };
        for (const candidate of evidence.candidates) {
          add(candidate, {
            ...batch,
            din: candidate.din || evidence.din || ''
          });
        }
      }
    }
  }
  rows.sort(
    (a, b) =>
      Number(normalizeCodeKey(b.lot) === term) -
        Number(normalizeCodeKey(a.lot) === term) ||
      String(b.expiry || '').localeCompare(String(a.expiry || '')) ||
      a.name.localeCompare(b.name)
  );
  return {
    rows: rows.slice(0, 50).map((row) => ({
      ...row,
      packages: stickerPackageChoices(row, packageCodes, indexes)
    })),
    total: rows.length
  };
}

async function preflightSticker({ payload, selected }) {
  if (typeof payload !== 'string' || !payload || payload.length > 64)
    throw new Error('The sticker barcode could not be read.');
  const parsed = VaxLinkGS1Parser.parseGS1Barcode(payload);
  await loadNVCBundle();
  const result = hasUsableNVCCatalogue()
    ? resolveNvcProductAndLot(parsed.lot, parsed.gtin, nvcIndexes)
    : unavailableNvcLookup('unavailable');
  const { nvc_product_status: productStatus, nvc_lot_status: lotStatus } =
    result;
  const identity = selected && stickerIdentity(result, selected, nvcIndexes);
  return {
    productStatus,
    lotStatus,
    localLotNotice:
      result.nvc_lot_source === 'lot_addition'
        ? globalThis.VaxLinkNvcLotReport.catalogueMissLabel(result)
        : '',
    name: result.tradename,
    unverifiedGtin: Boolean(parsed.gtin && !result.nvc_gtin_din),
    compatibleExpiry: lotStatus === 'matched' ? result.lot_expiry : null,
    identity
  };
}
