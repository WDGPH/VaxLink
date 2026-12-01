import {
  writeOutput,
  getLocalStorage,
  setLocalStorage,
  sendRuntimeMessage,
  readDialogChoice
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
  AUTO_RESOLVE_FUNDING_KEY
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
let exportAllAnalyticsBtn;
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
let scannerCaptureError = false;
const HELD_SCANS_KEY = 'vaxlink_pending_scan_inbox_v1';

const { WORKFLOW_MODE_KEY, normalizeWorkflowMode } = globalThis.VaxLinkWorkflow;
const SETTINGS_PANEL_OPEN_KEY = 'vaxlink_settings_panel_open_v1';

document.addEventListener('DOMContentLoaded', async () => {
  // The retired 1.x inventory pages used Web Storage, which only a page
  // can clear. Their preview and last tab have no use in this release.
  globalThis.localStorage?.removeItem('vaxlink_session_batch_preview_v1');
  globalThis.localStorage?.removeItem('vaxlink_inventory_active_tab_v1');
  const version = document.getElementById('extensionVersion');
  const manifest = chrome.runtime.getManifest();
  if (version)
    version.textContent = `v${manifest.version_name || manifest.version}`;

  if (carrySupportPage) {
    settingsPanel = document.getElementById('settingsPanel');
    mainWorkflowPanel = document.getElementById('mainWorkflowPanel');
    for (const section of settingsPanel.children)
      section.hidden = section.id !== 'recentActivitySettings';
    refreshRecentActivity = setupRecentActivityControls(carrySupportPage);
    applyPopupPanel('settings');
    document.getElementById('recentActivitySettingsTitle')?.focus();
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
  exportAllAnalyticsBtn = document.getElementById('exportAllAnalyticsBtn');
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
      document.getElementById('scannerSettingsTitle')?.focus();
      section?.scrollIntoView({ block: 'nearest' });
    });
  document
    .getElementById('continueWithoutScannerBtn')
    ?.addEventListener('click', () => {
      continueWithoutScanner = true;
      renderScannerStatusUi();
      const target =
        activeMode === 'immunization'
          ? document.getElementById('queueEntryToggleBtn')
          : document.getElementById('inventoryEntryToggleBtn');
      target?.focus();
    });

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
  chrome.storage.onChanged.addListener(handlePopupStorageChanged);

  for (const id of ['immunizationTrayMenu', 'inventoryTrayMenu']) {
    const menu = document.getElementById(id);
    if (!menu) continue;
    const summary = menu.querySelector('summary');
    menu.addEventListener('click', (event) => {
      if (event.target.closest('button')) {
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
  document
    .getElementById('acknowledgeScannerErrorBtn')
    ?.addEventListener('click', () => {
      chrome.runtime.sendMessage(
        { action: 'acknowledgeScannerCaptureError' },
        (response) => {
          if (chrome.runtime.lastError || !response?.success) return;
          scannerCaptureError = response.captureError === true;
          renderScannerStatusUi();
        }
      );
    });
  if (clearMultipleBtn) {
    clearMultipleBtn.addEventListener('click', async () => {
      try {
        await multipleInjectManager.clear();
      } catch (error) {
        writeOutput(escapeHtml(error.message), 'error');
        return;
      }
      logAnalyticsEvent('queue_cleared', {
        workflow: 'multiple',
        queue: 'multiple',
        source: 'popup_button'
      });
      writeOutput('Multiple Immunizations tray cleared.', 'info');
    });
  }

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

  if (exportAllAnalyticsBtn) {
    exportAllAnalyticsBtn.addEventListener('click', async () => {
      await exportAnalyticsJson();
    });
  }

  const clearActivity = document.getElementById('clearActivityBtn');
  clearActivity?.addEventListener('click', async () => {
    const status = document.getElementById('clearActivityStatus');
    status.textContent = '';
    if (
      (await readDialogChoice(
        document.getElementById('clearActivityDialog')
      )) !== 'clear'
    )
      return;
    clearActivity.disabled = true;
    status.textContent = 'Clearing activity…';
    try {
      await finishTrayEntries();
      const result = await sendRuntimeMessage({
        action: 'clearLocalActivity',
        confirmed: true
      });
      if (!result?.success)
        throw new Error(
          result?.error || 'Could not clear all activity. Try again.'
        );
      document.getElementById('inventoryBarcodeInput').value = '';
      document.getElementById('queueBarcodeInput').value = '';
      document.getElementById('queueSaveNoticeText').textContent = '';
      document.getElementById('queueSaveNotice').hidden = true;
      document.getElementById('output').replaceChildren();
      document.getElementById('output').style.display = 'none';
      await Promise.all([loadAnalyticsSummary(), loadScannerStatus()]);
      status.textContent = 'Local activity cleared.';
    } catch (error) {
      status.textContent =
        error.message || 'Could not clear all activity. Try again.';
    } finally {
      clearActivity.disabled = false;
      clearActivity.focus();
    }
  });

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

  if (clearInventoryBtn) {
    clearInventoryBtn.addEventListener('click', async () => {
      await inventoryManager.clear();
      logAnalyticsEvent('queue_cleared', {
        workflow: 'inventory',
        queue: 'inventory',
        source: 'popup_button'
      });
      writeOutput('Inventory tray cleared.', 'info');
    });
  }

  document
    .getElementById('dismissQueueSaveNotice')
    ?.addEventListener('click', () => {
      document.getElementById('queueSaveNotice').hidden = true;
    });

  loadNVCStatus();
  bindHeldScannerActions();
  void renderHeldScannerScans();
  void loadRecentChartLots();
});

function handleRuntimeMessage(request) {
  if (request?.action === SCANNER_DAEMON_ACTIONS.STATUS_CHANGED) {
    scannerStatusRequest += 1;
    applyScannerStatus(request.status);
    return false;
  }
  if (request?.action === 'scannerDaemon.scanEcho') {
    if (request.response?.success === false) {
      scannerCaptureError = true;
      renderScannerStatusUi();
    } else {
      const { status, vaccine } = request.response?.response || {};
      const extensionNotice =
        globalThis.VaxLinkScanData.expiryExtensionNotice(vaccine);
      if (status === 'missing_lot' || status === 'parse_error')
        showBarcodeHelp(status);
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
      } else if (extensionNotice) writeOutput(escapeHtml(extensionNotice));
    }
  }
  return false;
}

function handlePopupStorageChanged(changes, area) {
  if (
    (area === 'session' && RECENT_CHART_LOTS_KEY in changes) ||
    (area === 'local' && SKIPPED_DOSE_HISTORY_KEY in changes)
  )
    void loadRecentChartLots();
  if (area === 'local' && AUTO_RESOLVE_FUNDING_KEY in changes)
    void loadAutofillSettings();
  if (area === 'local' && HELD_SCANS_KEY in changes)
    void renderHeldScannerScans();
}

function renderInventoryCount(count) {
  if (inventoryQueueCount) inventoryQueueCount.textContent = String(count);
}

function renderMultipleModeCount(count) {
  const normalized = Math.max(0, Number.parseInt(count, 10) || 0);
  if (multipleQueueCount) multipleQueueCount.textContent = String(normalized);
  if (immunizationModeBtn)
    immunizationModeBtn.textContent =
      normalized > 0 ? `Immunization (${normalized})` : 'Immunization';
}

async function loadScannerStatus() {
  const request = ++scannerStatusRequest;
  try {
    const response = await sendRuntimeMessage({
      action: SCANNER_DAEMON_ACTIONS.GET_STATUS
    });
    if (request !== scannerStatusRequest) return;
    if (response && response.success && response.status) {
      scannerCaptureError = response.captureError === true;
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
  const captureWarning = document.getElementById('scannerCaptureWarning');
  if (captureWarning) captureWarning.hidden = !scannerCaptureError;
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
