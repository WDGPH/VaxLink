importScripts(
  'build-info.js',
  'panorama-agent-rules.js',
  'shared/panorama-agent-codes.js',
  'shared/panorama-agent-mapping.js',
  'shared/gs1-parser.js',
  'shared/expiry-date.js',
  'shared/scan-data.js',
  'shared/monograph-product.js',
  'shared/panorama-page.js',
  'shared/workflow.js',
  'shared/activity-events.js',
  'shared/vaccine-label.js',
  'shared/nvc-lot-report.js',
  'shared/tray-doses.js',
  'scanner/scanner-lock-session.js',
  'scanner/scanner-daemon-protocol.js',
  'debug/detail-fields.js',
  'debug/barcode-fields.js',
  'debug/event-fields.js',
  'recent-activity.js'
);

importScripts(
  'worker/storage-upgrade.js',
  'worker/browser.js',
  'worker/event-store.js',
  'worker/panorama-tabs.js',
  'worker/catalogue/validate.js',
  'worker/catalogue/vaccine-fields.js',
  'worker/catalogue/product-indexes.js',
  'worker/catalogue/build-indexes.js',
  'worker/catalogue/resolve-product.js',
  'worker/catalogue/overlay.js',
  'worker/catalogue/reconcile-overlay.js',
  'worker/catalogue/stickers.js',
  'worker/catalogue/sync.js',
  'worker/analytics/record-events.js',
  'worker/analytics/reports.js',
  'worker/tray/verified-deductions.js',
  'worker/tray/dose-reservations.js',
  'worker/tray/edit-tray.js',
  'worker/tray/append-scan.js',
  'worker/tray/recent-lots.js',
  'worker/tray/skipped-doses.js',
  'worker/tray/messages.js',
  'worker/scanner/host.js',
  'worker/scanner/status.js',
  'worker/scanner/connection.js',
  'worker/scanner/pairing.js',
  'worker/scanner/lock.js',
  'worker/scanner/chart-context.js',
  'worker/scanner/prepare-scan.js',
  'worker/scanner/held-scans.js',
  'worker/scanner/waiting-grid.js',
  'worker/scanner/resume.js',
  'worker/scanner/chart-delivery.js',
  'worker/scanner/capture.js',
  'worker/scanner/route-scan.js',
  'worker/scanner/tray-notice.js',
  'worker/toolbar.js',
  'worker/workstation-health.js',
  'worker/debug.js',
  'worker/clear-activity.js',
  'worker/messages.js'
);

function startForBrowserEvent(trigger) {
  initializeNVCSync();
  synchronizeScannerLockState();
  void Promise.resolve(upgradeScannerGrantCleanup)
    .then(() => maybeStartScannerDaemon(trigger))
    .catch((error) => {
      const event = trigger === 'install' ? 'install' : 'browser start';
      console.warn('Scanner daemon startup failed on ' + event + ':', error);
    });
}

// Register listeners synchronously so a cold worker can receive its first event.
chrome.runtime.onInstalled.addListener((details) => {
  prepareStorageForExtensionUpdate(details);
  if (storageUpgrade) initQueueBadge();
  void Promise.resolve(storageUpgrade).then(
    () => startForBrowserEvent('install'),
    (error) => console.warn('Could not clear VaxLink 1.x data:', error)
  );
});
chrome.runtime.onStartup.addListener(() => {
  void queueTrayWrite(() =>
    chrome.storage.local.remove(VERIFIED_TRAY_DEDUCTIONS_KEY)
  ).catch(() => {});
  clearLegacyScannerGrants();
  startForBrowserEvent('startup');
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm && alarm.name === AUTO_SYNC_ALARM_NAME) {
    maybeAutoRefreshNVCBundle('alarm');
  }
});
chrome.runtime.onMessage.addListener(handleBackgroundMessage);
monitorPanoramaTabs();
registerScannerTestCleanup();
initializeScannerLockMonitoring();

if (globalThis.VaxLinkRecentActivity.isPackagedAlpha())
  void recentActivity.observeSessionStart().catch(() => {});

watchQueueBadge();
initQueueBadge();
