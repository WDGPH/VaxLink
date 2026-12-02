import { sendRuntimeMessage, downloadJsonFile } from './browser.js';
import { escapeHtml } from '../popup-ui.js';
import '../shared/activity-events.js';

const recordPopupEvent =
  globalThis.VaxLinkActivityEvents.createRecorder(logAnalyticsEvent);

function logAnalyticsEvent(eventType, payload = {}) {
  void sendRuntimeMessage({ action: 'logAnalyticsEvent', eventType, payload })
    .then((result) => {
      if (result?.success) return loadAnalyticsSummary();
    })
    .catch(() => undefined);
}

async function loadAnalyticsSummary() {
  const analyticsSummaryDiv = document.getElementById('analyticsSummary');
  try {
    const result = await sendRuntimeMessage({ action: 'getAnalyticsSummary' });
    if (!result?.success) throw new Error(result?.error);
    renderAnalyticsSummary(result.summary);
  } catch (_) {
    const status = document.getElementById('activitySummaryStatus');
    if (status) {
      const hasCounts = !!document.getElementById('activityOverview');
      if (!hasCounts && analyticsSummaryDiv)
        analyticsSummaryDiv.replaceChildren();
      status.textContent = hasCounts
        ? 'Activity could not be refreshed. Showing the last counts.'
        : 'Local activity is unavailable on this device.';
      status.hidden = false;
    }
  }
}

function renderAnalyticsSummary(summary) {
  const analyticsSummaryDiv = document.getElementById('analyticsSummary');
  if (!summary || !analyticsSummaryDiv) return;
  const metrics = (day) => {
    let scannerCaptures = 0;
    let manualEntries = 0;
    for (const workflow of ['single', 'multiple', 'inventory']) {
      const stats = day.workflows?.[workflow];
      scannerCaptures += stats?.liveScans || 0;
      manualEntries += stats?.popupParses || 0;
    }
    const funding = day.funding || {};
    const matched = (funding.single || 0) + (funding.both || 0);
    const share = (count) =>
      matched ? `${Math.round(((count || 0) / matched) * 100)}%` : '—';
    return {
      Scans: scannerCaptures + manualEntries,
      'Funding prompts': funding.prompts || 0,
      'Funding choices': funding.choices || 0,
      'One funding category matched': share(funding.single),
      'Both funding categories matched': share(funding.both),
      'No funding category matched': funding.unmatched || 0,
      'Autofills verified': day.autofill?.success || 0,
      'Inventory exports': day.exports?.inventoryCount || 0,
      'Expiry notices shown': day.expiry?.noticesShown ?? '—',
      'Scanner captures': scannerCaptures,
      'Manual entries': manualEntries,
      'Immunization tray adds': day.queues?.multipleSaved || 0,
      'Doses used from tray': day.queues?.multipleUsed || 0,
      'Grid autofills attempted': day.chartResume?.chart_carry_attempt || 0,
      'Grid autofills verified': day.chartResume?.chart_carry_completed || 0,
      'Used from tray after a chart check failed':
        day.chartResume?.chart_carry_manual_use || 0,
      'Locked batches resumed': day.chartResume?.locked_batch_resumed || 0,
      'Batch resumes interrupted':
        day.chartResume?.locked_batch_interrupted || 0
    };
  };
  const todayMetrics = metrics(summary.today || {});
  const allMetrics = metrics(summary.rollup || {});
  const renderRow = (label) => `
    <tr><th scope="row">${escapeHtml(label)}</th><td>${escapeHtml(formatAnalyticsNumber(todayMetrics[label]))}</td><td>${escapeHtml(formatAnalyticsNumber(allMetrics[label]))}</td></tr>
  `;
  const groups = [
    [
      'Scanning',
      ['Scans', 'Scanner captures', 'Manual entries', 'Expiry notices shown']
    ],
    [
      'Charting',
      [
        'Autofills verified',
        'Doses used from tray',
        'Grid autofills attempted',
        'Grid autofills verified',
        'Used from tray after a chart check failed',
        'Locked batches resumed',
        'Batch resumes interrupted'
      ]
    ],
    [
      'Funding',
      [
        'Funding prompts',
        'Funding choices',
        'One funding category matched',
        'Both funding categories matched',
        'No funding category matched'
      ]
    ],
    ['Trays and exports', ['Immunization tray adds', 'Inventory exports']]
  ];
  document.getElementById('activitySummaryStatus').hidden = true;
  const columns =
    '<thead><tr><td></td><th scope="col">Today</th><th scope="col">All time</th></tr></thead>';
  analyticsSummaryDiv.innerHTML = `<table id="activityOverview" class="activity-table" aria-label="Activity summary">${columns}${groups
    .map(
      ([title, labels]) => `
      <tbody aria-label="${escapeHtml(title)}">
        <tr class="activity-group"><th scope="rowgroup" colspan="3">${escapeHtml(title)}</th></tr>
        ${labels.map(renderRow).join('')}
      </tbody>
    `
    )
    .join('')}</table>`;
}

function formatAnalyticsNumber(value) {
  if (typeof value === 'string') return value;
  const num = Number(value) || 0;
  return num.toLocaleString();
}

async function exportAnalyticsJson() {
  const status = document.getElementById('activityExportStatus');
  status.textContent = '';
  try {
    const result = await sendRuntimeMessage({ action: 'getAnalyticsExport' });
    if (!result?.success)
      throw new Error(result?.error || 'Could not download activity.');
    const data = result.data;
    const filename = `vaxlink-activity-${data.exportedAt.replace(/[:.]/g, '-')}.json`;
    downloadJsonFile(filename, data);
    status.textContent = 'Activity download started.';
    await loadAnalyticsSummary();
  } catch (error) {
    status.textContent = error.message || 'Could not download activity.';
  }
}

export {
  loadAnalyticsSummary,
  exportAnalyticsJson,
  recordPopupEvent,
  logAnalyticsEvent
};
