(function () {
  const recipient = 'NVC-CNV@phac-aspc.gc.ca';
  const cc = 'innovation@wdgpublichealth.ca';
  const project = 'https://github.com/WDGPH/VaxLink';

  // Saved scans from before VaxLink kept the NVC passive-agent flag still
  // carry their generic concept. These concepts were marked passive in v1.140.
  const savedPassiveGenerics = new Set([
    '108723008',
    '108725001',
    '19331000087104',
    '21911000087100',
    '19431000087108',
    '333711001',
    '416653007',
    '7941000087100',
    '86337009',
    '77048008',
    '9778000',
    '62294009',
    '80834004',
    '79873000',
    '9542007',
    '7991000087107',
    '86080005',
    '58321000087103',
    '58311000087106',
    '777050007',
    '61231000087107',
    '58531000087106'
  ]);

  function isCatalogueMiss(data) {
    if (data?.barcode_lot_missing || !String(data?.lot || '').trim())
      return false;
    return data?.nvc_lot_status
      ? data.nvc_lot_status === 'missing'
      : data?.lookup_error_category === 'not_found';
  }

  function showCatalogueMiss(data) {
    if (!isCatalogueMiss(data) || data.catalogue_notice_dismissed === true)
      return false;
    const passive = Object.hasOwn(data, 'nvc_passive_immunizing_agent')
      ? data.nvc_passive_immunizing_agent === true
      : savedPassiveGenerics.has(data.nvc_generic_code);
    return !(identifiedProduct(data) && passive) && !showProductSupport(data);
  }

  function showProductSupport(data) {
    return (
      data?.nvc_product_status === 'unidentified' &&
      !data.catalogue_notice_dismissed &&
      ['matched', 'missing'].includes(data.nvc_lot_status) &&
      /^\d{14}$/.test(data.gtin || '') &&
      !/^0+$/.test(data.gtin) &&
      globalThis.VaxLinkGS1Parser.isRetailBarcode(data.gtin)
    );
  }

  function makeProductSupportDraft(data, barcode) {
    if (
      !showProductSupport(data) ||
      !barcode?.barcode_input ||
      barcode.gtin !== data.gtin
    )
      return '';
    const expiry = formatExpiry(barcode.expiry);
    const fields = [
      `GTIN on barcode: ${barcode.gtin}`,
      /^[\x20-\x7e]{1,20}$/.test(barcode.lot || '') &&
        `Lot on barcode: ${barcode.lot}`,
      expiry && `Expiry on barcode: ${expiry}`
    ].filter(Boolean);
    const body = [
      'VaxLink could not identify this product. Could you review it for the VaxLink catalogue?',
      '',
      ...fields,
      '',
      'Please copy these details from the package:',
      'Product name:',
      'Strength and presentation (for example, mg per mL, vial or prefilled syringe):',
      'Canadian DIN (8 digits, if available):',
      'Packaging level scanned (for example, outer carton or individual syringe):',
      'Number of units in this package:',
      'Additional notes (optional):',
      '',
      'If possible, attach a clear photo showing the product label and barcode. Exclude patient information.'
    ].join('\r\n');
    return `mailto:${cc}?subject=${encodeURIComponent('Unidentified product in VaxLink')}&body=${encodeURIComponent(body)}`;
  }

  function catalogueMissLabel(data) {
    return identifiedProduct(data)
      ? 'Product identified. Lot missing from the National Vaccine Catalogue.'
      : 'Lot missing from the National Vaccine Catalogue';
  }

  function identifiedProduct(data) {
    return (
      data?.nvc_product_status === 'resolved' &&
      !globalThis.VaxLinkScanData.productUseIssue(data)
    );
  }

  function heldReportData(scan, barcode) {
    if (!scan || (!barcode?.lot && !barcode?.gtin)) return null;
    const snapshot = scan.vaccine;
    if (
      !snapshot?.nvc_lot_status &&
      !Object.hasOwn(scan, 'missing_catalogue_version')
    )
      return null;
    return {
      ...snapshot,
      lot: barcode.lot,
      gtin: snapshot?.gtin || barcode.gtin,
      barcode_expiry: barcode.expiry,
      lookup_error_category: snapshot?.nvc_lot_status
        ? snapshot.lookup_error_category || ''
        : 'not_found',
      nvc_catalogue_version:
        snapshot?.nvc_catalogue_version || scan.missing_catalogue_version,
      catalogue_notice_dismissed: scan.catalogue_notice_dismissed
    };
  }

  function hasCatalogueMatch(data) {
    if (data?.nvc_lot_status)
      return data.nvc_lot_status === 'matched' && identifiedProduct(data);
    return (
      !!data &&
      !data.lookup_error &&
      !data.lookup_error_category &&
      (data.nvc_lot_matched === true ||
        (data.nvc_lot_matched === undefined &&
          !!formatExpiry(data.nvc_lot_expiry)))
    );
  }

  function cleanText(value) {
    return String(value || '')
      .replace(/[\x00-\x1f\x7f]/g, ' ')
      .trim()
      .slice(0, 120)
      .toWellFormed();
  }

  function formatExpiry(value) {
    const expiry = globalThis.VaxLinkExpiryDate.parseDateToLocal(value);
    return expiry
      ? `${String(expiry.getFullYear()).padStart(4, '0')}-${String(expiry.getMonth() + 1).padStart(2, '0')}-${String(expiry.getDate()).padStart(2, '0')}`
      : '';
  }

  function makeAgentMappingDraft(data, input) {
    if (
      !identifiedProduct(data) ||
      globalThis.VaxLinkExpiryDate.blocksChartUse(data) ||
      globalThis.VaxLinkPanoramaAgentMapping.decide(data).reason !== 'missing'
    )
      return '';

    const { tradename, generic_name, din, nvc_concept_code, nvc_generic_code } =
      data;
    const barcode = input?.barcode_input ? input : undefined;
    const scannedLot = barcode?.lot;
    const matched = data.nvc_lot_status === 'matched';
    const lot = scannedLot || (matched ? data.lot : '');
    const lotLabel =
      matched && (!scannedLot || scannedLot === data.lot)
        ? 'Catalogue lot'
        : 'Scanned lot';
    const label = cleanText(tradename || generic_name);
    const version = data.nvc_catalogue_version;
    const manifest = globalThis.chrome?.runtime?.getManifest?.();
    const extensionVersion = manifest?.version_name || manifest?.version;
    const channel = new Map([
      ['VaxLink', 'Production'],
      ['VaxLink Alpha', 'Alpha'],
      ['VaxLink Development', 'Development']
    ]).get(manifest?.name);
    const fields = [
      /^[\p{L}\p{N} ()+.,'’®™/_-]{1,120}$/u.test(label) && `Vaccine: ${label}`,
      /^[A-Za-z0-9-]{1,32}$/.test(nvc_concept_code || '') &&
        `NVC concept: ${nvc_concept_code}`,
      /^[A-Za-z0-9-]{1,32}$/.test(nvc_generic_code || '') &&
        `NVC generic concept: ${nvc_generic_code}`,
      /^[A-Za-z0-9 ._/-]{1,20}$/.test(lot || '') && `${lotLabel}: ${lot}`,
      /^\d{14}$/.test(barcode?.gtin || '') &&
        `GTIN on barcode: ${barcode.gtin}`,
      /^\d{8}$/.test(din || '') && `DIN: ${din}`,
      String(version).length <= 32 &&
        /^\d+(?:\.\d+)*$/.test(version) &&
        `Catalogue version: ${version}`,
      /^\d[\w.-]{0,31}$/.test(extensionVersion || '') &&
        `VaxLink version: ${extensionVersion}`,
      channel && `VaxLink channel: ${channel}`,
      ['gtin_correction', 'lot_correction'].includes(data.nvc_product_source) &&
        `Applied correction: ${data.nvc_product_source.split('_')[0]}`,
      data.nvc_product_source === 'gtin_supplement' &&
        'Product source: reviewed WDGPH supplemental mapping'
    ].filter(Boolean);
    const subject = 'VaxLink Agent mapping request';
    const body = [
      (data.nvc_product_source === 'gtin_supplement'
        ? 'A reviewed WDGPH mapping identified this vaccine. '
        : 'VaxLink identified this vaccine using the National Vaccine Catalogue. ') +
        'VaxLink could not find a supported Panorama Agent mapping. Could you review it?',
      '',
      ...fields
    ].join('\r\n');
    return `mailto:${cc}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  function makeDraft(
    data,
    { panorama = false, training = false, bothFundingCategories = false } = {}
  ) {
    if (panorama ? !hasCatalogueMatch(data) : !showCatalogueMiss(data))
      return '';

    const lot = String(data.lot || '').trim();
    if (!/^[\x20-\x7e]{1,20}$/.test(lot)) return '';
    const product = cleanText(data.tradename || data.generic_name);
    const gtin = data.gtin || '';
    const din = data.din || '';
    const manufacturer = panorama && cleanText(data.manufacturer);
    const catalogueExpiry = panorama && formatExpiry(data.nvc_lot_expiry);
    const scannedExpiry = formatExpiry(
      data.barcode_expiry ?? (panorama ? '' : data.expiry)
    );
    const expiryDate =
      panorama &&
      (data.expiry_source === 'nvc' ||
        (data.nvc_lot_matched !== true && scannedExpiry === catalogueExpiry))
        ? ''
        : scannedExpiry;
    const version = data.nvc_catalogue_version || '';
    const fields = [
      product && `Vaccine name: ${product}`,
      manufacturer && `Manufacturer: ${manufacturer}`,
      (panorama || identifiedProduct(data)) &&
        /^\d{8}$/.test(din) &&
        `DIN: ${din}`,
      /^\d{8,14}$/.test(gtin) && `GTIN: ${gtin}`,
      `Lot number: ${lot}`,
      expiryDate && `Expiry date on barcode: ${expiryDate}`,
      catalogueExpiry && `Expiry date in catalogue: ${catalogueExpiry}`,
      String(version).length <= 32 &&
        /^\d+(?:\.\d+)*$/.test(version) &&
        `Catalogue version checked: ${version}`
    ].filter(Boolean);
    const site = training ? 'Panorama training' : 'Panorama';
    const subject = panorama
      ? `Vaccine lot not found in ${site} — ${lot}`
      : `Missing vaccine lot in the National Vaccine Catalogue — ${lot}`;
    const request = panorama
      ? `The National Vaccine Catalogue matched this lot. VaxLink could not find a matching option in ${site}` +
        (bothFundingCategories ? ' under either funding category' : '') +
        `. Could you check whether this lot is available in ${site}?`
      : (identifiedProduct(data)
          ? 'VaxLink identified the product from its barcode. '
          : '') +
        'VaxLink could not find this vaccine lot in its copy of the National Vaccine Catalogue. Could you check whether the lot should be listed?';
    const body = [
      request,
      '',
      ...fields,
      '',
      `VaxLink project: ${project}`
    ].join('\r\n');
    return `mailto:${panorama ? '' : recipient}?cc=${encodeURIComponent(cc)}&subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  }

  globalThis.VaxLinkNvcLotReport = {
    isCatalogueMiss,
    catalogueMissLabel,
    hasCatalogueMatch,
    showCatalogueMiss,
    heldReportData,
    showProductSupport,
    makeProductSupportDraft,
    makeAgentMappingDraft,
    makeDraft
  };
})();
