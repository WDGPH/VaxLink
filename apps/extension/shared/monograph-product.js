(() => {
  function monographIdentifiers(din, codes) {
    if (
      typeof din !== 'string' ||
      !/^\d{8}$/.test(din) ||
      !Array.isArray(codes) ||
      !codes.length ||
      codes.length > 2 ||
      !codes.every(
        (code) => typeof code === 'string' && /^\d{1,18}$/.test(code)
      )
    )
      return null;
    return { din, codes };
  }

  function monographProduct(row) {
    if (
      row?.nvc_product_status !== 'resolved' ||
      !['matched', 'missing'].includes(row.nvc_lot_status)
    )
      return null;

    // The resolver can identify one product shared by two tradename concepts.
    return monographIdentifiers(
      row.din,
      row.nvc_concept_code ? [row.nvc_concept_code] : row.nvc_candidate_codes
    );
  }

  globalThis.VaxLinkMonographProduct = Object.freeze({
    monographIdentifiers,
    monographProduct
  });
})();
