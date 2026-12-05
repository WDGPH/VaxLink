(() => {
  const catalogueErrors = [
    'not_found',
    'incomplete',
    'initializing',
    'invalid'
  ];

  function lookupResult(response) {
    if (response?.nvc_lot_status === 'conflict') return 'conflict';
    if (
      response?.nvc_lot_status === 'ambiguous' ||
      response?.nvc_product_status === 'ambiguous'
    )
      return 'ambiguous';
    if (
      response?.nvc_lot_status === 'missing' &&
      response?.nvc_product_status === 'resolved'
    )
      return 'product_only';
    if (response?.nvc_product_status === 'unidentified' && !response.error)
      return response.nvc_lot_status === 'missing' ? 'not_found' : 'incomplete';
    if (response?.nvc_product_status === 'unavailable' && !response.error)
      return 'unavailable';
    if (response && !response.error) return 'found';
    if (catalogueErrors.includes(response?.errorCategory))
      return response.errorCategory;
    return 'unavailable';
  }

  function lookupObservation(response, scan) {
    const result = lookupResult(response);
    // A batch can match even when the presentation is still ambiguous.
    const lookupMetric =
      scan?.nvc_lot_matched === true
        ? 'lookup_success'
        : scan === null ||
            scan?.lookup_error ||
            (scan?.lot && globalThis.VaxLinkScanData.productUseIssue(scan))
          ? 'lookup_error'
          : undefined;
    return { result, lookupMetric };
  }

  function metricFor(event, fields) {
    switch (event) {
      case 'barcode':
        if (fields.result === 'parsed') return 'parse_success';
        if (fields.result === 'missing_lot') return 'barcode_missing_lot';
        if (fields.result === 'malformed') return 'parse_error';
        break;
      case 'funding_prompt':
        return 'funding_prompt_shown';
      case 'funding_choice':
        return 'funding_choice_made';
      case 'funding_comparison':
        return event;
      case 'locked_resume':
        if (fields.trigger === 'manual' || fields.result === 'pending') break;
        if (fields.result === 'started') return 'locked_batch_resumed';
        if (fields.result !== 'assigned') return 'locked_batch_interrupted';
        break;
    }
  }

  function createRecorder(count, recordDetails) {
    return (event, { lookupMetric, ...fields }, usage, ...context) => {
      // Count at observation time. Debug can be off, waiting for a ticket,
      // or dropping old rows. Barcode identifiers stay in the Debug fields.
      const observedAt = Date.now();
      const metric =
        usage &&
        (event === 'nvc_lookup' ? lookupMetric : metricFor(event, fields));
      if (metric) {
        count(metric, {
          ...usage,
          ts: new Date(observedAt).toISOString(),
          ...(event === 'funding_comparison' && { outcome: fields.outcome })
        });
      }
      return recordDetails?.(event, { ...fields, observedAt }, ...context);
    };
  }

  globalThis.VaxLinkActivityEvents = {
    createRecorder,
    lookupObservation,
    lookupResult
  };
})();
