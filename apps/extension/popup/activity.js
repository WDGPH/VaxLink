import { writeOutput, sendRuntimeMessage } from './browser.js';
import { escapeHtml } from '../popup-ui.js';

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
    if (analyticsSummaryDiv) {
      analyticsSummaryDiv.textContent =
        'Local activity is unavailable on this device.';
    }
  }
}

function renderAnalyticsSummary(summary) {
  const analyticsSummaryDiv = document.getElementById('analyticsSummary');
  if (!summary || !analyticsSummaryDiv) return;
  const metrics = (day) => {
    const scannerCaptures = ['single', 'multiple', 'inventory'].reduce(
      (total, workflow) => total + (day.workflows?.[workflow]?.liveScans || 0),
      0
    );
    const manualEntries = ['single', 'multiple', 'inventory'].reduce(
      (total, workflow) =>
        total + (day.workflows?.[workflow]?.popupParses || 0),
      0
    );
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
    <tr><th scope="row">${escapeHtml(label)}</th><td>${formatAnalyticsNumber(todayMetrics[label])}</td><td>${formatAnalyticsNumber(allMetrics[label])}</td></tr>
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
    ['Trays & exports', ['Immunization tray adds', 'Inventory exports']]
  ];
  analyticsSummaryDiv.innerHTML = `
    <table class="activity-table" aria-label="Activity statistics">
      <thead><tr><td></td><th scope="col">Today</th><th scope="col">All time</th></tr></thead>
      ${groups
        .map(
          ([title, labels]) => `
        <tbody aria-label="${escapeHtml(title)}">
          <tr class="activity-group"><th scope="rowgroup" colspan="3">${escapeHtml(title)}</th></tr>
          ${labels.map(renderRow).join('')}
        </tbody>
      `
        )
        .join('')}
    </table>
  `;
}

function formatAnalyticsNumber(value) {
  if (typeof value === 'string') return value;
  const num = Number(value) || 0;
  return num.toLocaleString();
}

function downloadTextFile(filename, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function exportAnalyticsJson() {
  try {
    const result = await sendRuntimeMessage({ action: 'getAnalyticsExport' });
    if (!result?.success)
      throw new Error(result?.error || 'Could not export analytics');
    const data = result.data;
    const filename = `vaxlink-activity-${data.exportedAt.replace(/[:.]/g, '-')}.json`;
    downloadTextFile(
      filename,
      JSON.stringify(data, null, 2),
      'application/json;charset=utf-8'
    );
    await loadAnalyticsSummary();
    writeOutput(`Analytics export ready: ${filename}`, 'success');
  } catch (error) {
    writeOutput(error.message || 'Could not export analytics', 'error');
  }
}

export {
  loadAnalyticsSummary,
  renderAnalyticsSummary,
  exportAnalyticsJson,
  logAnalyticsEvent,
  downloadTextFile
};
