const GTIN_TRADENAME_CODE_OVERRIDES = Object.freeze({
  // RECOMBIVAX HB adult lots scanned with this GTIN are ambiguous in NVC.
  // Force adult tradename code (6951000087100) so the GTIN path is always reliable.
  '00067055046339': '6951000087100'
});

// Lot numbers known to be mislinked in the NVC bundle: the NVC associates these
// adult RECOMBIVAX HB lots with the pediatric tradename. The lot override fires
// when no GTIN is present in the barcode (the GTIN_TRADENAME_CODE_OVERRIDES path
// only activates when AI(01) is scanned). Both mechanisms resolve to the same
// adult tradename code; having both ensures the override works regardless of
// barcode format. Add new lots here as they are discovered.
const LOT_TRADENAME_CODE_OVERRIDES = Object.freeze({
  // RECOMBIVAX HB adult — NVC incorrectly links to pediatric tradename
  Y016312: '6951000087100',
  Y020519: '6951000087100',
  // VAQTA (HA) adult — NVC lists this lot's pediatric tradename link before
  // the adult one, so the default first-match resolution picks pediatric.
  Y018089: '6901000087101'
});

function resolveTradenameCodeOverrideByGtin(gtin) {
  const gtinKey = normalizeGtinKey(gtin);
  if (!gtinKey) return '';
  return normalizeCodeKey(GTIN_TRADENAME_CODE_OVERRIDES[gtinKey] || '');
}

function resolveTradenameCodeOverrideByLot(lot) {
  const lotKey = normalizeLotMapKey(lot);
  if (!lotKey) return '';
  return normalizeCodeKey(LOT_TRADENAME_CODE_OVERRIDES[lotKey] || '');
}

function lookupVaccineLot(lotNumber, options = {}) {
  const indexes = options.indexes || nvcIndexes;
  if (!lotNumber) {
    bgLog('lookupVaccineLot: no lot number provided');
    return null;
  }

  bgLog('lookupVaccineLot: Looking up lot:', lotNumber);

  try {
    const lotKey = String(lotNumber).trim().toLowerCase();
    if (!lotKey) {
      return null;
    }

    // Try to find by lot number first
    let concept = indexes.lotByLotNumber[lotKey];

    // If not found, try direct code then prefix map (O(1)).
    // Skip code/prefix for all-numeric keys (GTIN mistaken for lot -> wrong hit).
    if (!concept && !looksLikeGtinOrNumericId(lotKey)) {
      concept = indexes.lotByCode[lotKey] || indexes.lotByCodePrefix[lotKey];
    }

    if (!concept) {
      bgLog('No matching lot found for:', lotNumber);
      return null;
    }

    // Extract vaccine info from lot concept
    const vaccineInfo = {
      lot_number: extractLotNumber(concept) || lotNumber,
      lot_expiry: extractLotExpiry(concept),
      din: extractLotDIN(concept),
      manufacturer: extractLotManufacturer(concept)
    };

    const lotMapKey = normalizeLotMapKey(vaccineInfo.lot_number || lotNumber);
    const lotCodeMapKey = normalizeLotMapKey(concept.code || '');
    const lotAgentMappedInfo =
      indexes.lotAgentMappingByLot?.[lotMapKey] ||
      indexes.lotAgentMappingByLot?.[lotCodeMapKey] ||
      null;
    if (lotAgentMappedInfo) {
      bgLog('Lot-agent mapping matched:', {
        lotMapKey,
        lotCodeMapKey,
        lotAgentMappedInfo
      });
      mergeDefinedVaccineFields(vaccineInfo, lotAgentMappedInfo);
      if (!vaccineInfo.din && lotAgentMappedInfo.din) {
        vaccineInfo.din = lotAgentMappedInfo.din;
      }
    }

    mergeDefinedVaccineFields(
      vaccineInfo,
      extractLotDirectVaccineInfo(concept)
    );

    bgLog('Extracted from lot concept:', vaccineInfo);

    // Get tradename info
    const tradenameRefs = getLotTradenameReferences(concept);
    bgLog('Lot tradename references:', tradenameRefs);
    // GTIN override takes priority; lot override fires when no GTIN in the barcode.
    const gtinOverrideCode = resolveTradenameCodeOverrideByGtin(options.gtin);
    const lotOverrideCode = resolveTradenameCodeOverrideByLot(lotNumber);
    const effectiveOverrideCode = gtinOverrideCode || lotOverrideCode;
    const byCodeCandidates = [];
    let resolvedTradename = null;
    for (const ref of tradenameRefs) {
      if (!ref.code) continue;
      const info = lookupTradenameByCode(ref.code, indexes);
      if (info) {
        byCodeCandidates.push({ ref, info });
      }
    }

    if (effectiveOverrideCode && byCodeCandidates.length > 0) {
      const overrideMatch = byCodeCandidates.find(
        ({ ref }) => normalizeCodeKey(ref.code) === effectiveOverrideCode
      );
      if (overrideMatch) {
        resolvedTradename = overrideMatch.info;
        const overrideSource = gtinOverrideCode
          ? `GTIN ${options.gtin}`
          : `lot ${lotNumber}`;
        bgLog(
          'Tradename resolved from override (',
          overrideSource,
          '):',
          overrideMatch.ref.code
        );
        vaccineInfo.nvc_override = gtinOverrideCode ? 'gtin' : 'lot';
      }
    }

    if (!resolvedTradename && byCodeCandidates.length > 0) {
      resolvedTradename = byCodeCandidates[0].info;
      bgLog(
        'Tradename resolved from first code reference:',
        byCodeCandidates[0].ref.code
      );
    }

    if (!resolvedTradename) {
      for (const ref of tradenameRefs) {
        const label = ref.display || ref.raw || '';
        if (!label) continue;
        resolvedTradename = lookupTradenameByName(label, indexes);
        if (resolvedTradename) {
          bgLog('Tradename resolved from name reference:', label);
          break;
        }
      }
    }

    if (resolvedTradename) {
      mergeDefinedVaccineFields(vaccineInfo, resolvedTradename);
    } else if (vaccineInfo.din) {
      const tradenameInfo = lookupTradenameByDIN(vaccineInfo.din, indexes);
      bgLog('Tradename info from DIN:', tradenameInfo);
      if (tradenameInfo) {
        mergeDefinedVaccineFields(vaccineInfo, tradenameInfo);
      }
    }

    bgLog('Final vaccine info:', vaccineInfo);
    return vaccineInfo;
  } catch (e) {
    console.error('Error looking up vaccine lot:', e);
    return nvcFailure('unavailable');
  }
}

function lookupTradenameByCode(code, indexes = nvcIndexes) {
  const codeKey = normalizeCodeKey(code);
  const concept = indexes.tradenameByCode[codeKey];
  if (!concept) return null;

  return {
    tradename: extractTrademenameDisplay(concept),
    generic_name: extractTradenameGeneric(concept),
    disease: extractTradenameDisease(concept),
    antigen: extractTradenameAntigen(concept),
    manufacturer: extractTradenameManufacturer(concept),
    route: extractTradenameRoute(concept),
    strength: extractTradenameStrength(concept),
    dose_value: extractTradenameDoseValue(concept),
    dose_unit: extractTradenameDoseUnit(concept)
  };
}

function lookupTradenameByName(name, indexes = nvcIndexes) {
  const nameKey = normalizeNameKey(name);
  const concept = indexes.tradenameByName[nameKey];
  if (!concept) return null;
  return {
    tradename: extractTrademenameDisplay(concept),
    generic_name: extractTradenameGeneric(concept),
    disease: extractTradenameDisease(concept),
    antigen: extractTradenameAntigen(concept),
    manufacturer: extractTradenameManufacturer(concept),
    route: extractTradenameRoute(concept),
    strength: extractTradenameStrength(concept),
    dose_value: extractTradenameDoseValue(concept),
    dose_unit: extractTradenameDoseUnit(concept)
  };
}

function lookupTradenameByDIN(din, indexes = nvcIndexes) {
  const dinKey = normalizeDinKey(din);
  const concept = indexes.tradenameByDin[dinKey];
  if (!concept) return null;

  return {
    tradename: extractTrademenameDisplay(concept),
    generic_name: extractTradenameGeneric(concept),
    disease: extractTradenameDisease(concept),
    antigen: extractTradenameAntigen(concept),
    manufacturer: extractTradenameManufacturer(concept),
    route: extractTradenameRoute(concept),
    strength: extractTradenameStrength(concept),
    dose_value: extractTradenameDoseValue(concept),
    dose_unit: extractTradenameDoseUnit(concept)
  };
}
