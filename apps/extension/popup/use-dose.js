import '../shared/scan-data.js';
import '../shared/tray-doses.js';
import { sendRuntimeMessage, writeOutput } from './browser.js';
import { logAnalyticsEvent } from './activity.js';
import { escapeHtml } from '../popup-ui.js';
let trayUseInFlight = false;

function recordPopupTrayAction(event, result, mode = 'multiple') {
  void sendRuntimeMessage({
    action: 'recordPopupTrayAction',
    event,
    mode,
    result
  }).catch(() => {});
}

function bindPopupTrayControls(manager, workflow, label) {
  manager.bindClear(
    label,
    (message, tone) => writeOutput(escapeHtml(message), tone),
    (result) => recordPopupTrayAction('tray_clear', result, workflow),
    () =>
      logAnalyticsEvent('queue_cleared', {
        workflow,
        queue: workflow,
        source: 'popup_button'
      })
  );
  if (workflow === 'multiple') watchTrayAvailability(manager);
}

async function activeTrayTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function readActiveTrayChart(options) {
  const tab = await activeTrayTab();
  if (!tab?.id) return {};
  const chart = await chrome.tabs
    .sendMessage(
      tab.id,
      { action: 'getPanoramaIntegration', ...options },
      { frameId: 0 }
    )
    .catch(() => null);
  return { tab, chart };
}

function watchTrayAvailability(manager) {
  let revision = 0;
  const refresh = async () => {
    const version = ++revision;
    manager.setTrayTakeovers([]);
    if (!globalThis.VaxLinkTrayDoses.trayHasReservations(manager.rows)) return;
    try {
      const { tab, chart } = await readActiveTrayChart({
        forTrayAvailability: true
      });
      if (version !== revision || !tab?.id) return;
      const current = await activeTrayTab();
      if (version === revision && current?.id === tab.id) {
        manager.setTrayTakeovers(
          Array.isArray(chart?.trayTakeovers) ? chart.trayTakeovers : []
        );
      }
    } catch {
      // The next tray or tab change can retry an unavailable chart.
    }
  };
  manager.onRowsChanged = refresh;
  chrome.tabs?.onActivated?.addListener(refresh);
  chrome.tabs?.onUpdated?.addListener((_id, change, tab) => {
    if (tab.active && (change.url || change.status)) void refresh();
  });
  chrome.runtime.onMessage?.addListener((message, sender) => {
    if (
      message?.action === 'trayAvailabilityChanged' &&
      sender.id === chrome.runtime.id &&
      sender.frameId === 0 &&
      sender.tab?.active
    )
      void refresh();
  });
  globalThis.addEventListener?.('focus', refresh);
  void refresh();
}

async function useTrayDose(record, mode) {
  if (trayUseInFlight || mode !== 'immunization') return;
  const issue = globalThis.VaxLinkTrayDoses.trayDoseUseIssue(record, true);
  if (issue) return writeOutput(escapeHtml(issue), 'error');
  trayUseInFlight = true;
  let outcome = 'blocked';
  recordPopupTrayAction('tray_use', 'selected');
  try {
    const { tab, chart } = await readActiveTrayChart({ forTrayUse: true });
    if (!tab?.id) throw new Error('Open a Panorama immunization form.');
    if (!chart?.supported)
      throw new Error(
        'Open a supported Panorama immunization page. If it’s already open, refresh it and try again.'
      );
    if (!chart?.ready || !chart.formContext?.ready || !chart.contextToken) {
      throw new Error(
        'Open a supported Panorama form that is ready for entry.'
      );
    }
    const currentIssue = globalThis.VaxLinkTrayDoses.trayDoseUseIssue(
      record,
      chart.trayTakeovers?.includes(record.id)
    );
    if (currentIssue) throw new Error(currentIssue);
    outcome = 'error';
    const result = await chrome.tabs.sendMessage(
      tab.id,
      {
        action: 'useTrayVaccine',
        recordId: record.id,
        contextToken: chart.contextToken
      },
      { frameId: 0 }
    );
    outcome = 'blocked';
    if (result?.status === 'expired') return;
    if (!result?.success && !result?.pending)
      throw new Error(result?.error || 'Check the chart before trying again.');

    if (result.status === 'grid_added') {
      outcome = 'grid_added';
      writeOutput(
        result.carryToDetails
          ? 'Added to the grid. Check that Enter Details opens the matching step.'
          : 'Added to the grid. The vaccine stays in the tray for Enter Details.',
        'success'
      );
      return;
    }
    outcome = result.pending ? 'pending' : 'applied';
    const message =
      result.reason === 'funding_choice_required'
        ? 'Choose the funding category in Panorama to continue.'
        : result.pending
          ? 'VaxLink is waiting for Panorama. Check the chart before continuing.'
          : 'Vaccine details filled. Review the entries in Panorama.';
    writeOutput(message, result.pending ? 'info' : 'success');
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  } finally {
    recordPopupTrayAction('tray_use', outcome);
    trayUseInFlight = false;
  }
}

export { bindPopupTrayControls, useTrayDose };
