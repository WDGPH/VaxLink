function lookupVaccineInfoByLot(lot, gtin, waitForDownload) {
  return new Promise((resolve) => {
    const request = {
      action: 'lookupVaccineInfo',
      lot,
      waitForDownload,
      ...(gtin && { gtin })
    };
    chrome.runtime.sendMessage(request, (response) => {
      const error = chrome.runtime.lastError;
      if (error) {
        console.warn('Hands-free lot lookup failed:', error.message);
      }
      resolve(
        !error && response
          ? response
          : {
              error: 'NVC lookup is unavailable',
              errorCategory: 'unavailable'
            }
      );
    });
  });
}

function getLocalStorage(keys) {
  return new Promise((resolve, reject) => {
    chrome.storage.local.get(keys, (result) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(result);
    });
  });
}
async function handleHandsFreeScan(
  scanValue,
  source,
  scannerDelivery,
  activity,
  scannerResultSound,
  capturedAt
) {
  const {
    contextToken,
    scannerRoute: { startBy }
  } = scannerDelivery;
  const workflow = 'immunization';
  const trimmed = String(scanValue || '').trim();
  if (!trimmed) {
    return {
      accepted: true,
      success: false,
      status: 'empty_scan',
      error: 'Scan event missing raw text'
    };
  }

  if (!isPanoramaChartActive() || Date.now() >= startBy) {
    return {
      accepted: false,
      success: false,
      status: 'cancelled',
      error: 'Autofill stopped: chart lost focus or entry timed out'
    };
  }

  const entryBlocked = panoramaEntryBlockReason();
  if (entryBlocked) {
    warnPanoramaEntryBlocked(entryBlocked);
    return {
      accepted: false,
      success: false,
      status: 'entry_blocked',
      error: entryBlocked
    };
  }

  const scanCapturedAt = capturedAt || new Date().toISOString();

  const now = Date.now();
  if (
    trimmed === lastHandledScanValue &&
    now - lastHandledScanAt < 1500 &&
    isPanoramaAutofillCurrent({ _vaxlinkOwner: lastHandledScanOwner })
  ) {
    return {
      accepted: true,
      success: true,
      status: 'duplicate_ignored',
      duplicate_ignored: true
    };
  }
  const diagnostics = globalThis.VaxLinkBarcodeDebug;
  let parsed;
  try {
    const parser = globalThis.VaxLinkGS1Parser;
    parsed = parser.isRetailBarcode(trimmed)
      ? {}
      : parser.parseGS1Barcode(trimmed);
  } catch (error) {
    if (chartActivity?.isCurrent(activity)) {
      const barcode = diagnostics.barcode(trimmed, 'malformed', null, error);
      chartActivity.record(activity, 'barcode', barcode);
      chartActivity.record(
        activity,
        'nvc_lookup',
        diagnostics.lookup(barcode.identifiers, null, 'not_attempted')
      );
    }
    console.warn('Hands-free scan ignored (not valid GS1):', error.message);
    if (!scannerResultSound) playAudioCue('error');
    showVaxlinkToast({ _barcodeFeedback: 'parse_error' });
    logAnalyticsEvent('parse_error', {
      workflow,
      source
    });
    return {
      accepted: true,
      success: false,
      status: 'parse_error',
      error: error.message || 'Scan was not valid GS1'
    };
  }
  if (!String(parsed.lot || '').trim()) {
    if (chartActivity?.isCurrent(activity)) {
      const barcode = diagnostics.barcode(trimmed, 'missing_lot');
      chartActivity.record(activity, 'barcode', barcode);
      chartActivity.record(
        activity,
        'nvc_lookup',
        diagnostics.lookup(barcode.identifiers, null, 'no_lot')
      );
    }
    logAnalyticsEvent('barcode_missing_lot', {
      workflow,
      source
    });
    showVaxlinkToast({ _barcodeFeedback: 'missing_lot' });
    return {
      accepted: true,
      success: false,
      status: 'missing_lot',
      error: 'The barcode has no lot number'
    };
  }
  if (chartActivity?.isCurrent(activity))
    chartActivity.record(
      activity,
      'barcode',
      diagnostics.barcode(trimmed, 'parsed', parsed)
    );
  logAnalyticsEvent('parse_success', {
    workflow,
    source,
    expiryFlag: VaxLinkExpiryDate.getExpiryStatus(parsed.expiry).flag
  });
  parsed.scanned_at = parsed.scanned_at || scanCapturedAt;
  parsed.barcode_expiry = parsed.expiry || '';
  parsed._scannerResultSound = scannerResultSound;
  const { applyScannerLookup, productUseIssue, scannerLookupSnapshot } =
    globalThis.VaxLinkScanData;

  try {
    if (!globalThis.VaxLinkExpiryDate.isExpiredVaccine(parsed)) {
      const lookup = await lookupVaccineInfoByLot(
        parsed.lot,
        parsed.gtin,
        true
      );
      if (chartActivity?.isCurrent(activity)) {
        chartActivity.record(
          activity,
          'nvc_lookup',
          diagnostics.lookup(parsed, lookup)
        );
      }
      applyScannerLookup(parsed, lookup);
      if (!parsed.expiry && parsed.nvc_lot_expiry) {
        parsed.expiry =
          toIsoDate(parsed.nvc_lot_expiry) || parsed.nvc_lot_expiry;
        parsed.expiry_source = 'nvc';
      }
      const matched = parsed.nvc_lot_matched === true;
      const unusable = !!parsed.lookup_error || !!productUseIssue(parsed);
      if (
        unusable &&
        !scannerResultSound &&
        !VaxLinkExpiryDate.isExpiredVaccine(parsed)
      )
        playAudioCue('error');
      if (matched || unusable)
        logAnalyticsEvent(matched ? 'lookup_success' : 'lookup_error', {
          workflow,
          source,
          vaccineLabel: parsed.tradename || parsed.generic_name || '',
          manufacturer: parsed.manufacturer || '',
          expiryFlag: VaxLinkExpiryDate.getVaccineExpiryStatus(parsed).flag
        });
    } else if (chartActivity?.isCurrent(activity))
      chartActivity.record(
        activity,
        'nvc_lookup',
        diagnostics.lookup(parsed, null, 'skipped_expired')
      );
  } catch (error) {
    chartActivity?.record(
      activity,
      'nvc_lookup',
      diagnostics.lookup(parsed, null)
    );
    console.warn('Hands-free lookup error:', error);
    logAnalyticsEvent('lookup_error', {
      workflow,
      source
    });
  }

  const catalogueMiss =
    (globalThis.VaxLinkNvcLotReport?.isCatalogueMiss?.(parsed) ??
    parsed.lookup_error_category === 'not_found')
      ? { missingCatalogueVersion: parsed.nvc_catalogue_version ?? null }
      : {};
  const vaccine = scannerLookupSnapshot(parsed);

  // The saved scan still belongs to its original Single form while lookup runs.
  if (
    !isPanoramaChartActive() ||
    Date.now() >= startBy ||
    !canAutomaticallyFillPanoramaSingle(contextToken)
  ) {
    return {
      ...catalogueMiss,
      vaccine,
      accepted: false,
      success: false,
      status: 'cancelled',
      error: 'Chart context changed. The scan was held.'
    };
  }

  const expired = globalThis.VaxLinkExpiryDate.isExpiredVaccine(parsed);
  const finalExpiryFlag = expired
    ? 'expired'
    : VaxLinkExpiryDate.getExpiryStatus(parsed.expiry || parsed.nvc_lot_expiry)
        .flag;
  const analytics = {
    workflow,
    source,
    vaccineLabel: parsed.tradename || parsed.generic_name || '',
    manufacturer: parsed.manufacturer || '',
    expiryFlag: finalExpiryFlag
  };
  logAnalyticsEvent('scan_captured', analytics);

  if (
    !expired &&
    parsed.nvc_product_status === 'unidentified' &&
    Object.hasOwn(catalogueMiss, 'missingCatalogueVersion')
  ) {
    showChartCatalogueNotice(parsed, scannerDelivery.captureId, { held: true });
    return {
      ...catalogueMiss,
      vaccine,
      accepted: false,
      success: false,
      status: 'unknown_agent',
      error: productUseIssue(parsed)
    };
  }
  const blocked = blockIneligibleChartUse(parsed);
  if (blocked) return { accepted: true, ...catalogueMiss, ...blocked, vaccine };

  showChartCatalogueNotice(parsed, scannerDelivery.captureId, { held: true });

  if (!getPanoramaAgentCandidates(parsed).length) {
    const warning =
      parsed.nvc_product_status === 'resolved'
        ? 'VaxLink identified the product but could not match its presentation to a Panorama Agent. The scan was held. Verify the vaccine before entering it.'
        : 'VaxLink could not identify the Agent for this lot. The scan was held. Verify the vaccine before entering it.';
    if (parsed.lookup_error_category !== 'not_found')
      warnPanoramaEntryBlocked(warning);
    return {
      accepted: false,
      success: false,
      status: 'unknown_agent',
      ...catalogueMiss,
      vaccine,
      error: warning
    };
  }
  if (
    !(await checkPanoramaScannerRoute(scannerDelivery)) ||
    !isPanoramaChartActive() ||
    Date.now() >= startBy ||
    !canAutomaticallyFillPanoramaSingle(contextToken)
  ) {
    return {
      ...catalogueMiss,
      vaccine,
      accepted: false,
      success: false,
      status: 'cancelled',
      error: 'Chart context changed. The scan was held.'
    };
  }
  const owned = beginPanoramaAutofill(parsed, true, {
    automatic: true,
    startBy
  });
  owned._vaxlinkOwner.scannerDelivery = scannerDelivery;
  owned._vaxlinkOwner.activity = activity;

  parsed._vaxlinkResultSource = source;
  logAnalyticsEvent('autofill_attempt', analytics);
  const autofillResult = autoFillPanorama(parsed);
  const success = isAutofillSuccess(autofillResult);
  const pending = isAutofillPending(autofillResult);
  if (success || pending) {
    lastHandledScanValue = trimmed;
    lastHandledScanAt = Date.now();
    lastHandledScanOwner = parsed._vaxlinkOwner;
  }
  if (!pending) logAnalyticsEvent('autofill_result', { ...analytics, success });
  if (success) {
    showVaxlinkToast(parsed);
  } else if (!pending) {
    if (!scannerResultSound) playAudioCue('error');
    if (parsed.lookup_error) showVaxlinkToast(parsed);
  }
  return {
    ...catalogueMiss,
    vaccine,
    accepted: true,
    success,
    pending,
    chartNeedsReview:
      !success && !pending && parsed._vaxlinkOwner?.writeAttempted === true,
    status: autofillResult?.status || 'failed',
    error:
      autofillResult?.error ||
      (!success && !pending ? 'Could not auto-fill fields' : '')
  };
}

function initHandsFreeScanner() {
  if (window.__vaxlinkHandsFreeInitialized) {
    return;
  }
  if (!isHandsFreeSupportedPage()) {
    return;
  }
  window.__vaxlinkHandsFreeInitialized = true;

  const keys = [
    WORKFLOW_MODE_KEY,
    LEGACY_POPUP_MODE_KEY,
    ...AUTOFILL_STORAGE_KEYS,
    AUDIO_FEEDBACK_KEY
  ];
  function applySettings(stored) {
    updatePanoramaWorkflowMode(normalizeWorkflowMode(stored));
    clearStaleChartCatalogueNotice();
    applyAutofillSettings(stored);
    audioFeedbackEnabled = normalizeAudioFeedbackSetting(stored);
  }

  chrome.storage.local.get(keys, (stored) => {
    applySettings(stored);
    panoramaSettingsInitialized = true;
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const changedKeys = keys.filter((key) => key in changes);
    if (!changedKeys.length) return;
    const next = { ...autofillSettings };
    for (const key of changedKeys) next[key] = changes[key].newValue;
    applySettings(next);
    if (next[GRID_DETAIL_AUTOFILL_KEY] === false)
      endMultipleSession('detail_disabled');
    const owner = panoramaAutofillOwner;
    const scanPreference = owner?.gridDetail
      ? GRID_DETAIL_AUTOFILL_KEY
      : owner?.kind === 'multiple_grid'
        ? GRID_SCAN_AUTOFILL_KEY
        : SINGLE_SCAN_AUTOFILL_KEY;
    if (
      (owner?.automatic && next[scanPreference] === false) ||
      (owner?.autoResolveFunding && next[AUTO_RESOLVE_FUNDING_KEY] === false)
    )
      cancelPanoramaAutofill();
  });

  for (const type of ['pointerdown', 'input', 'change', 'keydown']) {
    document.addEventListener(
      type,
      handlePanoramaAutofillUserInteraction,
      true
    );
  }
  document.addEventListener('click', handleMultipleFormClick, true);
  window.navigation?.addEventListener('navigate', observeGridDetailAnchor);
  window.navigation?.addEventListener('navigate', clearChartCatalogueNotice);
  for (const type of ['pagehide', 'popstate', 'hashchange']) {
    window.addEventListener(type, (event) => {
      clearChartCatalogueNotice();
      lockedScanChart = null;
      handleMultipleChartHistory(type, event);
      if (type === 'pagehide') chartActivity?.flush();
    });
  }
  window.addEventListener('blur', () => {
    clearChartCatalogueNotice();
    invalidateAutomaticPanoramaContext('window_blur');
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') return;
    clearChartCatalogueNotice();
    if (panoramaAutofillOwner?.trayDose) {
      endMultipleSession('tab_hidden');
      cancelPanoramaAutofill();
    } else {
      trayUseContextGeneration += 1;
      invalidateAutomaticPanoramaContext('tab_hidden');
    }
  });
}
