import {
  bindPopupNotices,
  clearPopupReceipt,
  unidentifiedProductNotice
} from './popup/notices.js';
import {
  writeOutput,
  getLocalStorage,
  setLocalStorage,
  sendRuntimeMessage
} from './popup/browser.js';
import {
  bindHeldScannerActions,
  renderHeldScannerScans
} from './popup/held-scans.js';
import {
  loadRecentChartLots,
  SKIPPED_DOSE_HISTORY_KEY,
  RECENT_CHART_LOTS_KEY
} from './popup/recent-lots.js';
import { setupRecentActivityControls } from './popup/debug.js';
import {
  loadAnalyticsSummary,
  exportAnalyticsJson,
  logAnalyticsEvent
} from './popup/activity.js';
import {
  loadAutofillSettings,
  bindAutofillSettings,
  bindResetSettings
} from './popup/autofill-settings.js';
import { showBarcodeHelp } from './popup/scan-data.js';
import { bindTrayTransfer, bindTrayEntry } from './popup/tray-entry.js';
import { useTrayDose } from './popup/use-dose.js';
import { watchPopupPanoramaTabs } from './popup/panorama-tabs.js';
import './shared/workflow.js';
import './shared/vaccine-label.js';
import { initializeScannerSettings } from './scanner-settings.js';
import {
  ScanQueueManager,
  INVENTORY_BATCH_KEY,
  MULTIPLE_INJECT_QUEUE_KEY
} from './popup-inventory.js';
import {
  escapeHtml,
  renderNVCStatus,
  formatNVCRefreshMessage,
  setButtonBusy
} from './popup-ui.js';
import {
  SCANNER_DAEMON_ACTIONS,
  buildScannerStatusDescriptor,
  normalizeScannerStatusSnapshot
} from './scanner/scanner-daemon-shared.js';

const carrySupportPage = globalThis.location?.hash === '#carry-support';
let refreshNvcBtn;
let exportCsvBtn;
let clearInventoryBtn;
let clearMultipleBtn;
let immunizationModeBtn;
let inventoryModeBtn;
let multipleModeSection;
let inventoryModeSection;
let renderPopupPanoramaTabWarning;
let nvcStatusDiv;
let nvcStatusTimer;
let refreshRecentActivity;
let settingsToggleBtn;
let settingsPanel;
let analyticsToggleBtn;
let analyticsPanel;
let mainWorkflowPanel;
let scannerSetupPrompt;
let scannerConnectionNote;
let continueWithoutScanner = false;
let multipleQueueCount;
let inventoryQueueCount;
let multipleInjectManager;
let inventoryManager;
let activeMode = 'immunization';
let workflowChosen = false;
let panelChosen = false;
let scannerStatusSnapshot = normalizeScannerStatusSnapshot(null);
let scannerStatusRequest = 0;
const HELD_SCANS_KEY = 'vaxlink_pending_scan_inbox_v1';

const {
  AUTOFILL_STORAGE_KEYS,
  SETTINGS_PANEL_OPEN_KEY,
  WORKFLOW_MODE_KEY,
  normalizeWorkflowMode
} = globalThis.VaxLinkWorkflow;

document.addEventListener('DOMContentLoaded', async () => {
  // The retired 1.x inventory pages used Web Storage, which only a page
  // can clear. Their preview and last tab have no use in this release.
  globalThis.localStorage?.removeItem('vaxlink_session_batch_preview_v1');
  globalThis.localStorage?.removeItem('vaxlink_inventory_active_tab_v1');
  bindPopupNotices();
  const version = document.getElementById('extensionVersion');
  const manifest = chrome.runtime.getManifest();
  if (version)
    version.textContent = `v${manifest.version_name || manifest.version}`;

  if (carrySupportPage) {
    settingsPanel = document.getElementById('settingsPanel');
    mainWorkflowPanel = document.getElementById('mainWorkflowPanel');
    const troubleshooting = document.getElementById('recentActivitySettings');
    settingsPanel.replaceChildren(troubleshooting);
    refreshRecentActivity = setupRecentActivityControls(carrySupportPage);
    applyPopupPanel('settings');
    document.getElementById('closePanelBtn')?.focus();
    document
      .getElementById('closePanelBtn')
      .addEventListener('click', () => globalThis.close());
    return;
  }

  refreshNvcBtn = document.getElementById('refreshNvcBtn');
  exportCsvBtn = document.getElementById('exportCsvBtn');
  clearInventoryBtn = document.getElementById('clearInventoryBtn');
  clearMultipleBtn = document.getElementById('clearMultipleBtn');
  immunizationModeBtn = document.getElementById('immunizationModeBtn');
  inventoryModeBtn = document.getElementById('inventoryModeBtn');
  multipleModeSection = document.getElementById('multipleModeSection');
  inventoryModeSection = document.getElementById('inventoryModeSection');
  renderPopupPanoramaTabWarning = watchPopupPanoramaTabs(
    document.getElementById('panoramaTabWarning'),
    () => activeMode === 'immunization'
  );
  nvcStatusDiv = document.getElementById('nvcStatus');
  settingsToggleBtn = document.getElementById('settingsToggleBtn');
  settingsPanel = document.getElementById('settingsPanel');
  analyticsToggleBtn = document.getElementById('analyticsToggleBtn');
  analyticsPanel = document.getElementById('analyticsPanel');
  mainWorkflowPanel = document.getElementById('mainWorkflowPanel');
  scannerSetupPrompt = document.getElementById('scannerSetupPrompt');
  scannerConnectionNote = document.getElementById('scannerConnectionNote');
  multipleQueueCount = document.getElementById('multipleQueueCount');
  const moveToInventory = document.getElementById('moveToInventoryBtn');
  const moveToImmunization = document.getElementById('moveToImmunizationBtn');
  inventoryQueueCount = document.getElementById('inventoryQueueCount');

  multipleInjectManager = new ScanQueueManager({
    storageKey: MULTIPLE_INJECT_QUEUE_KEY,
    summaryEl: document.getElementById('multipleQueueSummary'),
    listEl: document.getElementById('multipleQueueList'),
    reportMenuEl: document.getElementById('immunizationTrayReports'),
    clearButton: clearMultipleBtn,
    transferButton: moveToInventory,
    onCount: renderMultipleModeCount,
    onUseRecord: (record) => useTrayDose(record, activeMode),
    onNotice: (message) => writeOutput(escapeHtml(message), 'error')
  });

  inventoryManager = new ScanQueueManager({
    storageKey: INVENTORY_BATCH_KEY,
    summaryEl: document.getElementById('inventorySummary'),
    listEl: document.getElementById('inventoryList'),
    reportMenuEl: document.getElementById('inventoryTrayReports'),
    clearButton: clearInventoryBtn,
    transferButton: moveToImmunization,
    onCount: renderInventoryCount,
    exportButton: exportCsvBtn,
    onNotice: (message) => writeOutput(escapeHtml(message), 'error'),
    exportFilenamePrefix: 'vaxlink-inventory'
  });

  refreshRecentActivity = setupRecentActivityControls(carrySupportPage);
  // Navigation is available while the saved trays and preferences load.
  if (immunizationModeBtn) {
    immunizationModeBtn.addEventListener('click', () =>
      setActiveMode('immunization')
    );
  }
  if (inventoryModeBtn) {
    inventoryModeBtn.addEventListener('click', () =>
      setActiveMode('inventory')
    );
  }

  if (settingsToggleBtn) {
    settingsToggleBtn.addEventListener('click', () => {
      const nextState = settingsPanel?.hidden ?? true;
      void setPopupPanel(nextState ? 'settings' : 'workflow');
      if (nextState) {
        void loadScannerStatus();
      }
    });
  }
  analyticsToggleBtn?.addEventListener('click', () => {
    const nextState = analyticsPanel?.hidden ?? true;
    void setPopupPanel(nextState ? 'analytics' : 'workflow');
    if (nextState) void loadAnalyticsSummary();
  });
  document.getElementById('closePanelBtn')?.addEventListener('click', () => {
    const returnTo = settingsPanel?.hidden
      ? analyticsToggleBtn
      : settingsToggleBtn;
    void setPopupPanel('workflow');
    returnTo?.focus();
  });
  document
    .getElementById('openScannerSettingsBtn')
    ?.addEventListener('click', () => {
      const section = document.getElementById('scannerSettingsSection');
      void setPopupPanel('settings');
      document.getElementById('workstationSettings').open = true;
      document.getElementById('scannerSettingsTitle')?.focus();
      section?.scrollIntoView({ block: 'nearest' });
    });
  document
    .getElementById('continueWithoutScannerBtn')
    ?.addEventListener('click', () => {
      continueWithoutScanner = true;
      renderScannerStatusUi();
      document
        .querySelector(
          activeMode === 'immunization'
            ? '#immunizationTrayMenu summary'
            : '#inventoryTrayMenu summary'
        )
        ?.focus();
    });

  chrome.storage.onChanged.addListener(handlePopupStorageChanged);
  const preferencesReady = Promise.all([
    loadWorkflowMode(),
    loadSettingsPanelState()
  ]);
  await Promise.all([multipleInjectManager.load(), inventoryManager.load()]);
  bindTrayTransfer(moveToInventory, multipleInjectManager, 'Inventory');
  bindTrayTransfer(moveToImmunization, inventoryManager, 'Immunization');
  await preferencesReady;
  await loadAutofillSettings();
  await loadAnalyticsSummary();
  await loadScannerStatus();
  logAnalyticsEvent('popup_open', { workflow: activeMode, source: 'popup' });
  chrome.runtime.onMessage.addListener(handleRuntimeMessage);

  for (const id of ['immunizationTrayMenu', 'inventoryTrayMenu']) {
    const menu = document.getElementById(id);
    if (!menu) continue;
    const summary = menu.querySelector('summary');
    menu.addEventListener('click', (event) => {
      if (event.target.closest('button, a')) {
        if (menu.contains(document.activeElement)) summary.focus();
        menu.open = false;
      }
    });
    menu.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && menu.open) {
        event.preventDefault();
        menu.open = false;
        summary.focus();
      }
    });
  }

  bindAutofillSettings();
  const finishTrayEntries = bindTrayEntry(
    multipleInjectManager,
    inventoryManager,
    () => activeMode
  );

  if (refreshNvcBtn) {
    refreshNvcBtn.addEventListener('click', () => {
      clearTimeout(nvcStatusTimer);
      setButtonBusy(refreshNvcBtn, true, 'Checking…');
      chrome.runtime.sendMessage({ action: 'refreshNVCBundle' }, (response) => {
        setButtonBusy(refreshNvcBtn, false);
        const failed = chrome.runtime.lastError;
        loadNVCStatus(
          failed
            ? 'Could not recheck the catalogue. Try again.'
            : formatNVCRefreshMessage(response),
          !failed && response?.success === true
        );
      });
    });
  }

  document
    .getElementById('exportAllAnalyticsBtn')
    ?.addEventListener('click', exportAnalyticsJson);

  bindResetSettings(finishTrayEntries);

  if (exportCsvBtn) {
    exportCsvBtn.addEventListener('click', () => {
      const filename = inventoryManager.exportCsv();
      if (!filename) {
        writeOutput('Add at least one scan before exporting CSV.', 'error');
        return;
      }
      logAnalyticsEvent('inventory_export', {
        workflow: 'inventory',
        source: 'popup_button',
        rows: inventoryManager.count,
        count: 1
      });
      writeOutput(
        `CSV export started for ${inventoryManager.count} scan(s).`,
        'success'
      );
    });
  }

  for (const [button, manager, workflow, label] of [
    [clearMultipleBtn, multipleInjectManager, 'multiple', 'Immunization'],
    [clearInventoryBtn, inventoryManager, 'inventory', 'Inventory']
  ]) {
    button?.addEventListener('click', async () => {
      try {
        await manager.clear();
        logAnalyticsEvent('queue_cleared', {
          workflow,
          queue: workflow,
          source: 'popup_button'
        });
        writeOutput(`${label} tray cleared.`, 'info');
      } catch (error) {
        writeOutput(escapeHtml(error.message), 'error');
      }
    });
  }

  document
    .getElementById('dismissQueueSaveNotice')
    ?.addEventListener('click', () => {
      document.getElementById('queueSaveNotice').hidden = true;
    });

  loadNVCStatus();
  bindHeldScannerActions(() => activeMode);
  void renderHeldScannerScans();
  void loadRecentChartLots(() => activeMode);
});

function handleRuntimeMessage(request) {
  if (request?.action === SCANNER_DAEMON_ACTIONS.STATUS_CHANGED) {
    scannerStatusRequest += 1;
    applyScannerStatus(request.status);
    return false;
  }
  if (
    request?.action === 'scannerDaemon.scanEcho' &&
    request.response?.success !== false
  ) {
    clearPopupReceipt();
    const { status, vaccine, barcodeReason } = request.response?.response || {};
    const extensionNotice =
      globalThis.VaxLinkScanData.expiryExtensionNotice(vaccine);
    if (status === 'missing_lot' || status === 'parse_error')
      showBarcodeHelp(status, barcodeReason);
    else if (status === 'expired') {
      const expirySource =
        globalThis.VaxLinkExpiryDate.getExpiryStatus(vaccine?.barcode_expiry)
          .flag === 'expired'
          ? 'barcode'
          : 'recorded';
      const message = extensionNotice
        ? `The ${expirySource} expiry date has passed. VaxLink stopped chart entry. ${extensionNotice}`
        : 'This vaccine is expired. Use an in-date vaccine.';
      writeOutput(escapeHtml(message), 'error');
    } else if (request.response?.unidentifiedProduct)
      writeOutput(unidentifiedProductNotice(), 'warning');
    else if (extensionNotice) writeOutput(escapeHtml(extensionNotice));
  }
  return false;
}

function handlePopupStorageChanged(changes, area) {
  if (
    (area === 'session' && RECENT_CHART_LOTS_KEY in changes) ||
    (area === 'local' && SKIPPED_DOSE_HISTORY_KEY in changes)
  )
    void loadRecentChartLots(() => activeMode);
  if (area !== 'local') return;
  if (AUTOFILL_STORAGE_KEYS.some((key) => key in changes))
    void loadAutofillSettings();
  if (WORKFLOW_MODE_KEY in changes) {
    workflowChosen = true;
    applyWorkflowMode(
      normalizeWorkflowMode({
        [WORKFLOW_MODE_KEY]: changes[WORKFLOW_MODE_KEY].newValue
      })
    );
  }
  if (
    SETTINGS_PANEL_OPEN_KEY in changes &&
    changes[SETTINGS_PANEL_OPEN_KEY].newValue === undefined
  )
    panelChosen = true;
  if (HELD_SCANS_KEY in changes) void renderHeldScannerScans();
  const activity = changes.vaxlink_analytics_v1;
  const resetAt = activity?.newValue?.resetAt;
  if (resetAt && resetAt !== activity.oldValue?.resetAt)
    void refreshPopupAfterReset();
  else if (
    activity?.newValue?.countsResetAt !== activity?.oldValue?.countsResetAt
  )
    void loadAnalyticsSummary();
}

async function refreshPopupAfterReset() {
  continueWithoutScanner = false;
  document.getElementById('inventoryBarcodeInput').value = '';
  document.getElementById('queueBarcodeInput').value = '';
  document.getElementById('queueSaveNoticeText').textContent = '';
  document.getElementById('queueSaveNotice').hidden = true;
  document.getElementById('output').replaceChildren();
  document.getElementById('output').style.display = 'none';
  await Promise.all([
    loadAutofillSettings(),
    loadAnalyticsSummary(),
    loadScannerStatus(),
    refreshRecentActivity?.()
  ]);
}

function renderInventoryCount(count) {
  if (inventoryQueueCount) {
    inventoryQueueCount.textContent = String(count);
    inventoryQueueCount.hidden = !count;
  }
}

function renderMultipleModeCount(count) {
  if (multipleQueueCount) {
    multipleQueueCount.textContent = String(count);
    multipleQueueCount.hidden = !count;
  }
}

async function loadScannerStatus() {
  const request = ++scannerStatusRequest;
  try {
    const response = await sendRuntimeMessage({
      action: SCANNER_DAEMON_ACTIONS.GET_STATUS
    });
    if (request !== scannerStatusRequest) return;
    if (response && response.success && response.status) {
      applyScannerStatus(response.status);
      return;
    }
  } catch (_) {
    // Leave the last known UI in place if the daemon status is temporarily unavailable.
  }
  if (request === scannerStatusRequest) renderScannerStatusUi();
}

function applyScannerStatus(status) {
  scannerStatusSnapshot = normalizeScannerStatusSnapshot(status);
  renderScannerStatusUi();
}

function renderScannerStatusUi() {
  const descriptor = buildScannerStatusDescriptor(scannerStatusSnapshot);
  const needsSetup = ['never_configured', 'permission_lost'].includes(
    scannerStatusSnapshot.state
  );
  const showSetup = needsSetup && !continueWithoutScanner;
  mainWorkflowPanel?.classList.toggle('scanner-setup-required', showSetup);
  if (scannerSetupPrompt) scannerSetupPrompt.hidden = !showSetup;
  if (scannerConnectionNote) {
    scannerConnectionNote.textContent = needsSetup ? '' : descriptor.bannerText;
    scannerConnectionNote.hidden = !scannerConnectionNote.textContent;
  }
}

async function loadSettingsPanelState() {
  const stored = await getLocalStorage([SETTINGS_PANEL_OPEN_KEY]).catch(
    () => null
  );
  if (!panelChosen && !workflowChosen)
    applyPopupPanel(
      stored?.[SETTINGS_PANEL_OPEN_KEY] ? 'settings' : 'workflow'
    );
}

async function setPopupPanel(panel) {
  panelChosen = true;
  clearPopupReceipt();
  applyPopupPanel(panel);
  if (panel !== 'workflow') document.getElementById('closePanelBtn')?.focus();
  try {
    await setLocalStorage({ [SETTINGS_PANEL_OPEN_KEY]: panel === 'settings' });
  } catch (_) {
    // Keep the UI responsive even if the preference does not persist.
  }
}

function applyPopupPanel(panel) {
  const workflowHeader = document.getElementById('workflowHeader');
  const panelHeader = document.getElementById('panelHeader');
  const panelTitle = document.getElementById('panelTitle');
  const closeButton = document.getElementById('closePanelBtn');
  const title = carrySupportPage
    ? 'Report an autofill issue'
    : panel === 'settings'
      ? 'Settings'
      : 'Local Activity';
  if (workflowHeader) workflowHeader.hidden = panel !== 'workflow';
  if (panelHeader) panelHeader.hidden = panel === 'workflow';
  if (panelTitle) panelTitle.textContent = title;
  closeButton?.setAttribute('aria-label', `Close ${title}`);
  closeButton?.setAttribute('title', `Close ${title}`);
  if (panel === 'settings') {
    if (!carrySupportPage) initializeScannerSettings();
    void refreshRecentActivity?.();
  }
  if (settingsPanel) {
    settingsPanel.hidden = panel !== 'settings';
  }
  if (mainWorkflowPanel) mainWorkflowPanel.hidden = panel !== 'workflow';
  if (settingsToggleBtn) {
    settingsToggleBtn.setAttribute(
      'aria-expanded',
      String(panel === 'settings')
    );
  }
  const download = document.getElementById('exportAllAnalyticsBtn');
  if (download) download.hidden = panel !== 'analytics';
  if (analyticsPanel) analyticsPanel.hidden = panel !== 'analytics';
  analyticsToggleBtn?.setAttribute(
    'aria-expanded',
    String(panel === 'analytics')
  );
}

async function loadWorkflowMode() {
  const stored = await getLocalStorage([WORKFLOW_MODE_KEY]).catch(() => null);
  if (!workflowChosen) applyWorkflowMode(normalizeWorkflowMode(stored));
}

async function setActiveMode(mode) {
  workflowChosen = true;
  const previousMode = activeMode;
  if (previousMode !== mode) clearPopupReceipt();
  applyWorkflowMode(mode);
  try {
    await setLocalStorage({ [WORKFLOW_MODE_KEY]: mode });
  } catch (_) {
    return;
  }
  if (previousMode !== mode) {
    logAnalyticsEvent('workflow_mode_set', {
      workflow: mode,
      source: 'popup_tab'
    });
  }
}

function applyWorkflowMode(mode) {
  activeMode = mode;
  const destination = document.getElementById('recentScanDestination');
  if (destination)
    destination.textContent =
      activeMode === 'inventory' ? 'Inventory tray' : 'Immunization tray';
  toggleModeButton(immunizationModeBtn, activeMode === 'immunization');
  toggleModeButton(inventoryModeBtn, activeMode === 'inventory');
  if (multipleModeSection)
    multipleModeSection.hidden = activeMode !== 'immunization';
  if (inventoryModeSection)
    inventoryModeSection.hidden = activeMode !== 'inventory';
  renderPopupPanoramaTabWarning?.();
  renderScannerStatusUi();
}

function toggleModeButton(button, isActive) {
  if (!button) return;
  button.classList.toggle('active', isActive);
  button.setAttribute('aria-selected', isActive ? 'true' : 'false');
}

function loadNVCStatus(message, confirmed = false) {
  chrome.runtime.sendMessage({ action: 'getNVCUpdateStatus' }, (status) => {
    if (chrome.runtime.lastError || !status) {
      if (nvcStatusDiv) {
        nvcStatusDiv.hidden = false;
        nvcStatusDiv.textContent =
          'NVC status could not be checked. Try Recheck.';
      }
      return;
    }
    renderNVCStatus(status, nvcStatusDiv, message);
    clearTimeout(nvcStatusTimer);
    if (status.state === 'refreshing' || confirmed)
      nvcStatusTimer = setTimeout(loadNVCStatus, confirmed ? 6000 : 1000);
  });
}
