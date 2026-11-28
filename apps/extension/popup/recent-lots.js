import {
  INVENTORY_BATCH_KEY,
  MULTIPLE_INJECT_QUEUE_KEY
} from '../popup-inventory.js';
import { writeOutput, sendRuntimeMessage, getLocalStorage } from './browser.js';
import { escapeHtml } from '../popup-ui.js';
import { logAnalyticsEvent } from './activity.js';

const RECENT_CHART_LOTS_KEY = 'vaxlink_recent_chart_lots_v1';
const SKIPPED_DOSE_HISTORY_KEY = 'vaxlink_skipped_dose_history_v1';
async function loadRecentChartLots() {
  const [recent, skipped] = await Promise.allSettled([
    chrome.storage.session?.get(RECENT_CHART_LOTS_KEY),
    getLocalStorage([SKIPPED_DOSE_HISTORY_KEY])
  ]);
  renderRecentChartLots(
    recent.value?.[RECENT_CHART_LOTS_KEY],
    skipped.value?.[SKIPPED_DOSE_HISTORY_KEY]
  );
}

function renderRecentChartLots(history, skippedHistory) {
  const recent = Array.isArray(history) ? history : [];
  const skipped = Array.isArray(skippedHistory) ? skippedHistory : [];
  for (const mode of ['immunization', 'inventory']) {
    const list = document.getElementById(`${mode}RecentChartLots`);
    if (!list) continue;
    const rows = [
      ...(mode === 'immunization'
        ? skipped.map((row) => ({ row, restore: true }))
        : []),
      ...recent.map((row) => ({ row, restore: false }))
    ];
    if (!rows.length) {
      const empty = document.createElement('li');
      empty.textContent = 'No recent scans.';
      list.replaceChildren(empty);
      continue;
    }
    list.replaceChildren(
      ...rows.map(({ row, restore }) => {
        const item = document.createElement('li');
        const label = document.createElement('div');
        const name = row.tradename || row.generic_name || row.name;
        const title = document.createElement('strong');
        title.textContent = name;
        const expiry =
          row.inventory_expiry || row.barcode_expiry || row.nvc_lot_expiry;
        const details = document.createElement('div');
        details.textContent = `Lot ${row.lot} · ${expiry ? `Expiry ${expiry}` : 'Expiry unknown'}${restore ? ' · Removed from tray' : ''}`;
        label.append(title, details);
        const add = document.createElement('button');
        add.type = 'button';
        add.textContent = restore ? 'Restore' : 'Add again';
        add.setAttribute(
          'aria-label',
          restore
            ? `Restore ${name}, lot ${row.lot}`
            : `Add ${name}, lot ${row.lot} again`
        );
        add.addEventListener('click', () => {
          if (restore) void restoreSkippedDose(row, add);
          else void addRecentChartLot(row, mode);
        });
        item.append(label, add);
        return item;
      })
    );
  }
}

async function restoreSkippedDose(row, button) {
  button.disabled = true;
  try {
    const response = await sendRuntimeMessage({
      action: 'mutateQueue',
      operation: 'restore_skipped_dose',
      storageKey: MULTIPLE_INJECT_QUEUE_KEY,
      payload: { id: row.id }
    });
    if (!response?.success)
      throw new Error(response?.error || 'Could not restore this scan.');
    writeOutput('Scan restored to the Immunization tray.', 'success');
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  } finally {
    button.disabled = false;
    void loadRecentChartLots();
  }
}

async function addRecentChartLot(row, mode) {
  const dialog = document.getElementById('recentChartLotDialog');
  if (dialog.open) return;
  const inventory = mode === 'inventory';
  const destination = inventory ? 'Inventory' : 'Immunization';
  const expired =
    !inventory && globalThis.VaxLinkExpiryDate.isExpiredVaccine(row);
  const reference = expired
    ? ' It will be saved for reference. VaxLink will block chart entry.'
    : '';
  document.getElementById('recentChartLotMessage').textContent =
    `Add ${row.tradename || row.generic_name || row.name}, lot ${row.lot}, to the ${destination} tray?${reference}`;
  dialog.returnValue = '';
  const confirmed = await new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => resolve(dialog.returnValue === 'add'),
      { once: true }
    );
    dialog.showModal();
  });
  if (!confirmed) return;
  try {
    const response = await sendRuntimeMessage({
      action: 'mutateQueue',
      operation: 'add_from_history',
      storageKey: inventory ? INVENTORY_BATCH_KEY : MULTIPLE_INJECT_QUEUE_KEY,
      payload: { id: row.id, confirmed, confirmExpired: expired }
    });
    if (!response?.success)
      throw new Error(response?.error || 'Could not add the recent lot.');
    if (!response.alreadyInTray)
      logAnalyticsEvent('queue_saved', {
        workflow: mode,
        queue: inventory ? 'inventory' : 'multiple',
        source: 'popup',
        queueSizeAfter: response.rows?.length || 0
      });
    writeOutput(
      response.alreadyInTray
        ? `This lot is already in the ${destination} tray.`
        : `Lot added to ${destination}.`,
      response.alreadyInTray ? 'info' : 'success'
    );
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  }
}

export { loadRecentChartLots, RECENT_CHART_LOTS_KEY, SKIPPED_DOSE_HISTORY_KEY };
