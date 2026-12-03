let nvcBundle = null;
let nvcIndexes = {};
let bundleLoadPromise = null;
let nvcInitializationPromise = null;
let nvcRefreshPromise = null;
let catalogueOverlayPromise;
let nvcCacheInvalid = false;
let nvcHealth = {};
let nvcUsingCache = false;
const NVC_LOOKUP_WAIT_MS = 5000;
const NVC_DOWNLOAD_TIMEOUT_MS = 15000;
const DEFAULT_NVC_SOURCE_URL = 'https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC';
const AUTO_SYNC_INTERVAL_MINUTES = 24 * 60;
const AUTO_SYNC_ALARM_NAME = 'nvc-auto-sync';
const CATALOGUE_OVERLAY_PATH = 'worker/catalogue/catalogue-overlay.json';

const NVC_FETCH_HEADERS = {
  Accept: 'application/json+fhir',
  'x-app-desc': 'PHAC NVC Client'
};

const STORAGE_KEYS = {
  bundle: 'nvc_bundle_override',
  updatedAt: 'nvc_bundle_updated_at',
  lastCheckAt: 'nvc_bundle_last_check_at',
  bundleSha256: 'nvc_bundle_sha256',
  lastModified: 'nvc_bundle_last_modified',
  health: 'nvc_bundle_health'
};

async function sha256Hex(text) {
  const encoded = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest('SHA-256', encoded);
  return Array.from(new Uint8Array(hash))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function setupAutoSyncAlarm() {
  chrome.alarms.create(AUTO_SYNC_ALARM_NAME, {
    periodInMinutes: AUTO_SYNC_INTERVAL_MINUTES
  });
}

function initializeNVCSync() {
  setupAutoSyncAlarm();
  if (!nvcInitializationPromise) {
    nvcInitializationPromise = maybeAutoRefreshNVCBundle('startup');
  }
  return nvcInitializationPromise;
}

function hasUsableNVCCatalogue() {
  return !!nvcBundle;
}

function nvcFailure(category) {
  const messages = {
    source: 'Only the official NVC source is supported',
    network: 'Unable to download the NVC catalogue',
    timeout: 'NVC catalogue download timed out',
    http: 'The NVC server could not provide the catalogue',
    invalid: 'The NVC catalogue could not support vaccine lookups',
    storage: 'Unable to save the NVC catalogue',
    initializing: 'NVC catalogue is still loading. Try the lookup again.',
    unavailable:
      'NVC catalogue is unavailable. Barcode details have been kept.',
    not_found: 'Lot not found in the NVC catalogue',
    incomplete: 'NVC vaccine details are incomplete for this lot'
  };
  return {
    success: false,
    error: messages[category],
    errorCategory: category,
    usable: hasUsableNVCCatalogue()
  };
}

function unavailableNvcLookup(category) {
  return {
    ...nvcFailure(category),
    nvc_product_status: 'unavailable',
    nvc_lot_status: 'unavailable',
    nvc_lot_matched: false
  };
}

async function lookupVaccineInfo(lot, options = {}) {
  await loadNVCBundle();
  if (!hasUsableNVCCatalogue() && options.waitForDownload !== false) {
    let timer;
    try {
      await Promise.race([
        nvcRefreshPromise || initializeNVCSync(),
        new Promise((resolve) => {
          timer = setTimeout(resolve, NVC_LOOKUP_WAIT_MS);
        })
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  if (!hasUsableNVCCatalogue()) {
    return unavailableNvcLookup(
      nvcRefreshPromise
        ? 'initializing'
        : nvcCacheInvalid || nvcHealth.lastError === 'invalid'
          ? 'invalid'
          : 'unavailable'
    );
  }
  const info = resolveNvcProductAndLot(lot, options.gtin, nvcIndexes);
  const catalogueVersion = nvcIndexes.catalogueInfo?.releaseVersion ?? null;
  const errorCategory =
    info.nvc_product_status !== 'unidentified'
      ? null
      : info.nvc_lot_status === 'missing'
        ? 'not_found'
        : info.nvc_lot_status === 'matched'
          ? 'incomplete'
          : null;
  return {
    ...info,
    ...(errorCategory ? nvcFailure(errorCategory) : {}),
    catalogueVersion,
    overlayVersion: nvcIndexes.overlay?.version ?? null
  };
}

function prepareNVCCatalogue(data) {
  if (!validateBundleShape(data)) throw new Error('Invalid NVC catalogue');
  const indexes = buildNVCIndexes(data);
  if (
    !Object.keys(indexes.lotByCode).length ||
    !Object.keys(indexes.productsByCode).length
  ) {
    throw new Error('NVC catalogue has no usable lots or vaccine names');
  }
  const canEnrichLot = Object.values(indexes.lotsByNumber).some((records) =>
    records.some((concept) => {
      const evidence = readLotEvidence(concept, indexes);
      return (
        !evidence.contradictory &&
        evidence.candidates.some(
          ({ info }) => info.tradename || info.generic_name
        )
      );
    })
  );
  if (!canEnrichLot)
    throw new Error('NVC catalogue has no usable vaccine links');
  return indexes;
}

function loadPackagedCatalogueOverlay() {
  return (catalogueOverlayPromise ||= (async () => {
    const response = await fetch(chrome.runtime.getURL(CATALOGUE_OVERLAY_PATH));
    if (!response.ok) throw new Error('Could not read the packaged overlay');
    return response.json();
  })());
}

async function prepareEffectiveNVCCatalogue(data) {
  const indexes = prepareNVCCatalogue(data);
  try {
    indexes.overlay = reconcileCatalogueOverlay(
      await loadPackagedCatalogueOverlay(),
      indexes
    );
    if (indexes.overlay.issues.length)
      console.warn('WDGPH catalogue overlay:', indexes.overlay.issues);
  } catch (error) {
    console.warn('WDGPH catalogue overlay is unavailable:', error.message);
  }
  return indexes;
}

function loadNVCBundle() {
  if (bundleLoadPromise) return bundleLoadPromise;
  bundleLoadPromise = (async () => {
    try {
      const stored = await getStorage(Object.values(STORAGE_KEYS));
      const health = stored[STORAGE_KEYS.health];
      const errors = [
        'source',
        'network',
        'timeout',
        'http',
        'invalid',
        'storage'
      ];
      nvcHealth = {
        updatedAt: stored[STORAGE_KEYS.updatedAt] || null,
        lastCheckAt: stored[STORAGE_KEYS.lastCheckAt] || null,
        sha256: stored[STORAGE_KEYS.bundleSha256] || null,
        lastModified: stored[STORAGE_KEYS.lastModified] || null,
        lastAttemptAt: health?.lastAttemptAt || null,
        lastError: errors.includes(health?.lastError) ? health.lastError : null
      };
      if (!stored[STORAGE_KEYS.bundle]) return false;
      try {
        const indexes = await prepareEffectiveNVCCatalogue(
          stored[STORAGE_KEYS.bundle]
        );
        nvcBundle = stored[STORAGE_KEYS.bundle];
        nvcIndexes = indexes;
        nvcUsingCache = true;
        return true;
      } catch {
        nvcCacheInvalid = true;
        nvcHealth.lastError = 'invalid';
        return false;
      }
    } catch {
      nvcHealth.lastError = 'storage';
      return false;
    }
  })();
  return bundleLoadPromise;
}

function refreshNVCBundleFromUrl(sourceUrl, options = {}) {
  if (sourceUrl && sourceUrl !== DEFAULT_NVC_SOURCE_URL) {
    return Promise.resolve(nvcFailure('source'));
  }
  // All callers share this download and its result, including manual refreshes.
  if (nvcRefreshPromise) return nvcRefreshPromise;
  nvcRefreshPromise = performNVCRefresh(options).finally(() => {
    nvcRefreshPromise = null;
  });
  return nvcRefreshPromise;
}

async function downloadNVCCatalogue(headers) {
  const controller = new AbortController();
  let timer;
  try {
    return await Promise.race([
      (async () => {
        const response = await fetch(DEFAULT_NVC_SOURCE_URL, {
          cache: 'no-store',
          redirect: 'error',
          headers,
          signal: controller.signal
        });
        if (response.redirected || response.url !== DEFAULT_NVC_SOURCE_URL) {
          throw Object.assign(new Error(), { category: 'source' });
        }
        if (response.status === 304) return { response };
        if (!response.ok)
          throw Object.assign(new Error(), { category: 'http' });
        try {
          return { response, bundle: await response.json() };
        } catch {
          throw Object.assign(new Error(), { category: 'invalid' });
        }
      })(),
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          reject(Object.assign(new Error(), { category: 'timeout' }));
          controller.abort();
        }, NVC_DOWNLOAD_TIMEOUT_MS);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function performNVCRefresh(options) {
  const startedAt = Date.now();
  await loadNVCBundle();
  const trigger = options.trigger === 'manual' ? 'manual' : 'auto';
  nvcHealth.lastAttemptAt = new Date().toISOString();
  let category = 'storage';
  try {
    await setStorage({
      [STORAGE_KEYS.health]: {
        lastAttemptAt: nvcHealth.lastAttemptAt,
        lastError: nvcHealth.lastError
      }
    });
    const headers = { ...NVC_FETCH_HEADERS };
    if (nvcHealth.lastModified && hasUsableNVCCatalogue()) {
      headers['If-Modified-Since'] = nvcHealth.lastModified;
    }
    category = 'network';
    const { response, bundle } = await downloadNVCCatalogue(headers);
    const checkedAt = new Date().toISOString();
    const health = { lastAttemptAt: nvcHealth.lastAttemptAt, lastError: null };
    const firstRefresh = !hasUsableNVCCatalogue();
    let indexes = nvcIndexes;
    let computedSha256 = nvcHealth.sha256;
    let unchanged = response.status === 304;
    if (unchanged) {
      if (firstRefresh)
        throw Object.assign(new Error(), { category: 'invalid' });
    } else {
      category = 'invalid';
      indexes = await prepareEffectiveNVCCatalogue(bundle);
      computedSha256 = await sha256Hex(JSON.stringify(bundle));
      const previousSha256 =
        nvcHealth.sha256 ||
        (nvcBundle ? await sha256Hex(JSON.stringify(nvcBundle)) : null);
      unchanged = !firstRefresh && computedSha256 === previousSha256;
    }
    const addedLotCount = unchanged
      ? 0
      : Object.keys(indexes.lotByCode).filter(
          (code) => !Object.hasOwn(nvcIndexes.lotByCode || {}, code)
        ).length;
    const outcome = {
      firstRefresh,
      unchanged,
      addedLotCount,
      ...indexes.catalogueInfo,
      overlayVersion: indexes.overlay?.version ?? null
    };
    const lastModified =
      response.headers.get('Last-Modified') ||
      (response.status === 304 ? nvcHealth.lastModified : null);
    if (unchanged) {
      category = 'storage';
      await setStorage({
        [STORAGE_KEYS.lastCheckAt]: checkedAt,
        [STORAGE_KEYS.lastModified]: lastModified,
        [STORAGE_KEYS.bundleSha256]: computedSha256,
        [STORAGE_KEYS.health]: health
      });
      Object.assign(nvcHealth, {
        lastCheckAt: checkedAt,
        lastModified,
        sha256: computedSha256,
        lastError: null
      });
      return {
        success: true,
        ...outcome,
        sourceUrl: DEFAULT_NVC_SOURCE_URL,
        updatedAt: nvcHealth.updatedAt,
        checkedAt,
        usable: true
      };
    }
    category = 'storage';
    await setStorage({
      [STORAGE_KEYS.bundle]: bundle,
      [STORAGE_KEYS.bundleSha256]: computedSha256,
      [STORAGE_KEYS.lastCheckAt]: checkedAt,
      [STORAGE_KEYS.lastModified]: lastModified,
      [STORAGE_KEYS.updatedAt]: checkedAt,
      [STORAGE_KEYS.health]: health
    });
    // Make the replacement visible only after both indexing and saving succeed.
    nvcBundle = bundle;
    nvcIndexes = indexes;
    nvcUsingCache = false;
    nvcCacheInvalid = false;
    Object.assign(nvcHealth, {
      updatedAt: checkedAt,
      lastCheckAt: checkedAt,
      sha256: computedSha256,
      lastModified,
      lastError: null
    });
    await logAnalyticsEvent('nvc_refresh_result', {
      trigger,
      startedAt,
      success: true
    }).catch(() => undefined);
    return {
      success: true,
      ...outcome,
      sourceUrl: DEFAULT_NVC_SOURCE_URL,
      updatedAt: checkedAt,
      checkedAt,
      entryCount: bundle.entry.length,
      sha256: computedSha256,
      usable: true
    };
  } catch (error) {
    nvcHealth.lastError = error.category || category;
    if (hasUsableNVCCatalogue()) nvcUsingCache = true;
    await setStorage({
      [STORAGE_KEYS.health]: {
        lastAttemptAt: nvcHealth.lastAttemptAt,
        lastError: nvcHealth.lastError
      }
    }).catch(() => undefined);
    await logAnalyticsEvent('nvc_refresh_result', {
      trigger,
      startedAt,
      success: false
    }).catch(() => undefined);
    return nvcFailure(nvcHealth.lastError);
  }
}

async function maybeAutoRefreshNVCBundle(trigger) {
  await loadNVCBundle();
  if (nvcRefreshPromise) return nvcRefreshPromise;
  const last = Date.parse(nvcHealth.lastCheckAt || '');
  if (
    hasUsableNVCCatalogue() &&
    Date.now() - last < AUTO_SYNC_INTERVAL_MINUTES * 60000
  ) {
    return { success: true, skipped: true, reason: 'interval_not_elapsed' };
  }
  return refreshNVCBundleFromUrl(DEFAULT_NVC_SOURCE_URL, { trigger });
}

async function getNVCUpdateStatus() {
  await loadNVCBundle();
  const usable = hasUsableNVCCatalogue();
  return {
    sourceUrl: DEFAULT_NVC_SOURCE_URL,
    state: nvcRefreshPromise
      ? 'refreshing'
      : usable
        ? 'ready'
        : nvcCacheInvalid || nvcHealth.lastError === 'invalid'
          ? 'invalid'
          : 'unavailable',
    usable,
    usingCache: usable && nvcUsingCache,
    freshnessDegraded: usable && !!nvcHealth.lastError,
    updatedAt: nvcHealth.updatedAt || null,
    lastCheckAt: nvcHealth.lastCheckAt || null,
    lastAttemptAt: nvcHealth.lastAttemptAt || null,
    lastError: nvcHealth.lastError || null,
    sha256: nvcHealth.sha256 || null,
    ...(nvcIndexes.catalogueInfo || {
      lotCount: null,
      releaseVersion: null,
      releaseDate: null
    }),
    overlayVersion: nvcIndexes.overlay?.version ?? null,
    autoSyncIntervalMinutes: AUTO_SYNC_INTERVAL_MINUTES
  };
}

function handleCatalogueMessage(request, sender, sendResponse) {
  if (['findStickerProducts', 'preflightSticker'].includes(request.action)) {
    if (
      sender.id !== chrome.runtime.id ||
      sender.url !== chrome.runtime.getURL('stickers/index.html')
    ) {
      sendResponse({ success: false });
      return false;
    }
    return sendAsyncReply(
      sendResponse,
      request.action === 'findStickerProducts'
        ? findStickerProducts(request)
        : preflightSticker(request),
      'Catalogue lookup failed.'
    );
  }
  if (request.action === 'refreshNVCBundle') {
    refreshNVCBundleFromUrl(request.sourceUrl || DEFAULT_NVC_SOURCE_URL, {
      trigger: 'manual'
    }).then(sendResponse);
    return true;
  }

  if (request.action === 'getNVCUpdateStatus') {
    getNVCUpdateStatus().then(sendResponse);
    return true;
  }

  if (request.action === 'checkNVCBundleUpdates') {
    maybeAutoRefreshNVCBundle('manual_check').then(sendResponse);
    return true;
  }

  if (request.action === 'lookupVaccineInfo') {
    const isPopupLookup =
      isPopupMessageSender(sender) &&
      ['multiple', 'inventory'].includes(request.popupMode) &&
      typeof request.waitForDownload === 'boolean' &&
      Number.isSafeInteger(request.startedAt) &&
      request.startedAt > 0 &&
      Object.keys(request).every((key) =>
        [
          'action',
          'lot',
          'gtin',
          'waitForDownload',
          'popupMode',
          'startedAt',
          'barcodeIdentifiers'
        ].includes(key)
      );
    const debugTicket =
      isPopupLookup &&
      !scannerActivityReset &&
      recentActivity.open().catch(() => null);
    lookupVaccineInfo(request.lot, {
      gtin: request.gtin,
      waitForDownload: request.waitForDownload !== false
    })
      .catch(() => unavailableNvcLookup('unavailable'))
      .then(async (response) => {
        sendResponse(response);
        const ticket = await debugTicket;
        if (!ticket?.token || scannerActivityReset) return;
        // A later line in a batch still belongs to the original submission.
        const activity = await analyticsStore.load().catch(() => false);
        if (
          activity === false ||
          scannerActivityReset ||
          request.startedAt <= activity?.resetAt
        )
          return;
        const barcode = request.barcodeIdentifiers;
        const identifiers =
          barcode &&
          barcode.lot === request.lot &&
          (barcode.gtin || '') === (request.gtin || '')
            ? barcode
            : { lot: response.lot_number };
        // A ticket from before Clear all data cannot admit a delayed result.
        await recentActivity
          .append(ticket.token, ticket.source, [
            {
              operation: 1,
              mode: request.popupMode,
              stage: 'none',
              ms: 0,
              observedAt: Date.now(),
              event: 'nvc_lookup',
              ...globalThis.VaxLinkBarcodeDebug.lookup(identifiers, response)
            }
          ])
          .catch(() => {});
      });

    return true;
  }
}
