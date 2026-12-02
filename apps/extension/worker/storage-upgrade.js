let storageUpgrade = null;
let upgradeScannerGrantCleanup = null;
const LEGACY_SCANNER_GRANTS_PENDING_KEY =
  'vaxlink_legacy_scanner_grants_pending';

function deleteLegacyInventoryDatabase() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('vaxlink_inventory_ops_v2');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error('Close the old inventory page to remove its data.'));
  });
}

function packagedMajorVersion() {
  return Number(chrome.runtime.getManifest().version.split('.')[0]);
}

function clearLegacyScannerGrants(firstAttempt = false) {
  if (
    packagedMajorVersion() < 2 ||
    (!firstAttempt && upgradeScannerGrantCleanup)
  )
    return;
  upgradeScannerGrantCleanup = Promise.resolve(storageUpgrade)
    .then(async () => {
      if (firstAttempt) {
        await setStorage({ [LEGACY_SCANNER_GRANTS_PENDING_KEY]: true }).catch(
          (error) =>
            console.warn('Could not save scanner permission cleanup:', error)
        );
      } else {
        const stored = await getStorage([
          LEGACY_SCANNER_GRANTS_PENDING_KEY,
          SCANNER_PROFILE_STORAGE_KEY
        ]);
        if (!stored[LEGACY_SCANNER_GRANTS_PENDING_KEY]) return;
        if (stored[SCANNER_PROFILE_STORAGE_KEY]) {
          // A new pairing supersedes the automatic retry.
          await chrome.storage.local.remove(LEGACY_SCANNER_GRANTS_PENDING_KEY);
          return;
        }
      }
      const warning = await forgetSavedScanners();
      if (warning) throw new Error(warning);
      await chrome.storage.local.remove(LEGACY_SCANNER_GRANTS_PENDING_KEY);
    })
    .catch((error) =>
      console.warn('Could not forget previous scanner permissions:', error)
    );
}

function prepareStorageForExtensionUpdate(details) {
  if (
    packagedMajorVersion() < 2 ||
    !['install', 'update'].includes(details?.reason)
  )
    return;
  // Chrome packages 2.0 candidates as 2.0.0.N. Their data belongs to 2.0.
  if (details.reason === 'update' && /^[01]\./.test(details.previousVersion)) {
    storageUpgrade = chrome.storage.local.clear();
    clearLegacyScannerGrants(true);
  } else if (details.reason === 'update') clearLegacyScannerGrants();

  // The database is unused in 2.0. Retry deletion on later updates if needed.
  void deleteLegacyInventoryDatabase().catch((error) =>
    console.warn('Could not remove the old inventory database:', error)
  );
}
