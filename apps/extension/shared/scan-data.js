(function attachScanData(root) {
  function applyScannerLookup(parsed, result, formatExpiry) {
    parsed.nvc_catalogue_version = result?.catalogueVersion;
    if (!result) return;
    parsed.nvc_lot_expiry = result.lot_expiry;
    if (result.error) {
      parsed.lookup_error = result.error;
      parsed.lookup_error_category = result.errorCategory;
      return;
    }
    parsed.nvc_lot_matched = true;
    parsed.tradename = result.tradename;
    parsed.generic_name = result.generic_name;
    parsed.disease = result.disease;
    parsed.antigen = result.antigen;
    parsed.manufacturer = result.manufacturer;
    parsed.din = result.din;
    parsed.route = result.route;
    parsed.strength = result.strength;
    parsed.dose_value = result.dose_value;
    parsed.dose_unit = result.dose_unit;
    parsed.drug_code = result.din;
    parsed.nvc_override = result.nvc_override || null;
    parsed.name = result.generic_name || result.tradename || result.din;
    if (!parsed.lot && result.lot_number) parsed.lot = result.lot_number;
    if (!parsed.expiry && result.lot_expiry)
      parsed.expiry = formatExpiry?.(result.lot_expiry) || result.lot_expiry;
  }

  function queueRecordVaccineFields(data, fallbackName) {
    return {
      name:
        data.name || data.generic_name || data.tradename || fallbackName || '',
      tradename: data.tradename || '',
      generic_name: data.generic_name || '',
      disease: data.disease || '',
      antigen: data.antigen || '',
      manufacturer: data.manufacturer || '',
      gtin: data.gtin || '',
      lot: data.lot || '',
      serial: data.serial || '',
      route: data.route || '',
      strength: data.strength || '',
      dose_value: data.dose_value || '',
      dose_unit: data.dose_unit || '',
      dose_tracking: data.dose_tracking || 'manual',
      din: data.din || '',
      drug_code: data.drug_code || data.din || '',
      lookup_error: data.lookup_error || '',
      lookup_error_category: data.lookup_error_category || '',
      nvc_catalogue_version: data.nvc_catalogue_version || '',
      nvc_lot_matched: data.nvc_lot_matched === true
    };
  }

  root.VaxLinkScanData = Object.freeze({
    applyScannerLookup,
    queueRecordVaccineFields
  });
})(globalThis);
