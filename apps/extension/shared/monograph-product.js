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
    bookIcon:
      '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M12 6C9 4 5 3.5 2 4.5v14c3-1 7-.5 10 1.5 3-2 7-2.5 10-1.5v-14C19 3.5 15 4 12 6Zm0 0v14"/></svg>',
    monographIdentifiers,
    monographProduct
  });
})();
