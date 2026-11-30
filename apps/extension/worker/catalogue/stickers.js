async function findStickerProducts({ query, productOnly }) {
  await loadNVCBundle();
  if (!hasUsableNVCCatalogue())
    return {
      error:
        'Catalogue unavailable. Recheck the National Vaccine Catalogue in Settings, then search again.'
    };
  const term = normalizeCodeKey(query);
  if (!term) return { rows: [] };
  const rows = [];
  if (productOnly) {
    for (const concept of Object.values(nvcIndexes.tradenameByCode)) {
      const name = extractTradenameDisplay(concept);
      const din = extractTradenameDIN(concept) || '';
      if (name && (normalizeCodeKey(name).includes(term) || din === term))
        rows.push({ name, din });
    }
  } else {
    for (const concept of Object.values(nvcIndexes.lotByCode)) {
      const lot = extractLotNumber(concept);
      if (!lot) continue;
      const key = normalizeCodeKey(lot);
      const refs = getLotTradenameReferences(concept);
      const override = resolveTradenameCodeOverrideByLot(lot);
      const corrected = refs.find((entry) => entry.code === override);
      const expiry =
        concept.property.find((p) => p.code === 'expiryDate')?.valueDateTime ||
        extractLotExpiry(concept);
      // A lot may occur on multiple presentations. Offer each by name.
      for (const ref of corrected ? [corrected] : refs) {
        const trade = nvcIndexes.tradenameByCode[normalizeCodeKey(ref.code)];
        const name =
          (trade && extractTradenameDisplay(trade)) || ref.display || ref.raw;
        if (
          name &&
          (key.includes(term) || normalizeCodeKey(name).includes(term))
        )
          rows.push({ name, lot, expiry });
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
  const matches = rows.slice(0, 50);
  for (const row of matches) {
    if (!row.lot) continue;
    const scanned = lookupVaccineLot(row.lot);
    if (scanned?.tradename && scanned.tradename !== row.name)
      row.scanName = scanned.tradename;
    if (scanned?.lot_expiry && scanned.lot_expiry !== row.expiry)
      row.scanExpiry = scanned.lot_expiry;
  }
  return { rows: matches, total: rows.length };
}
