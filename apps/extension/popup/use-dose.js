import '../shared/scan-data.js';
import { sendRuntimeMessage, writeOutput } from './browser.js';
import { escapeHtml } from '../popup-ui.js';
let trayUseInFlight = false;

function recordPopupTrayUse(result) {
  void sendRuntimeMessage({ action: 'recordPopupTrayUse', result }).catch(
    () => {}
  );
}

async function useTrayDose(record, mode) {
  if (trayUseInFlight || mode !== 'immunization') return;
  if (globalThis.VaxLinkExpiryDate.blocksChartUse(record)) return;
  const issue = globalThis.VaxLinkScanData.productUseIssue(record);
  if (issue) return writeOutput(escapeHtml(issue), 'error');
  trayUseInFlight = true;
  let outcome = 'blocked';
  recordPopupTrayUse('selected');
  try {
    const [tab] = await chrome.tabs.query({
      active: true,
      currentWindow: true
    });
    if (!tab?.id) throw new Error('Open a Panorama immunization form.');
    const chart = await chrome.tabs
      .sendMessage(
        tab.id,
        { action: 'getPanoramaIntegration', forTrayUse: true },
        { frameId: 0 }
      )
      .catch(() => null);
    if (!chart?.supported)
      throw new Error(
        'Open a supported Panorama immunization page. If it’s already open, refresh it and try again.'
      );
    if (!chart?.ready || !chart.formContext?.ready || !chart.contextToken) {
      throw new Error(
        'Open a supported Panorama form that is ready for entry.'
      );
    }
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
          : 'Vaccine details filled. Review the chart before saving.';
    writeOutput(message, result.pending ? 'info' : 'success');
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  } finally {
    recordPopupTrayUse(outcome);
    trayUseInFlight = false;
  }
}

export { useTrayDose };
