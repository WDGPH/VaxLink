import {
  INVENTORY_BATCH_KEY,
  MULTIPLE_INJECT_QUEUE_KEY
} from '../popup-inventory.js';
import {
  writeOutput,
  sendRuntimeMessage,
  getLocalStorage,
  readDialogChoice
} from './browser.js';
import { escapeHtml } from '../popup-ui.js';
import { logAnalyticsEvent } from './activity.js';
import { appendCopyBarcode, createRowMenu, savedBarcode } from './row-menu.js';

const RECENT_CHART_LOTS_KEY = 'vaxlink_recent_chart_lots_v1';
const SKIPPED_DOSE_HISTORY_KEY = 'vaxlink_skipped_dose_history_v1';

export function recentScanExpiry(vaccine) {
  const { date, flag } =
    globalThis.VaxLinkExpiryDate.getVaccineExpiryStatus(vaccine);
  const expiry = globalThis.VaxLinkExpiryDate.parseDateToLocal(date);
  if (!expiry) return { text: 'Unknown', warning: '' };
  const year = String(expiry.getFullYear()).padStart(4, '0');
  const month = String(expiry.getMonth() + 1).padStart(2, '0');
  const day = String(expiry.getDate()).padStart(2, '0');
  return {
    text: `${year}-${month}-${day}`,
    warning:
      flag === 'expired'
        ? date === vaccine.barcode_expiry
          ? 'Past barcode expiry'
          : 'Expired'
        : ''
  };
}
async function loadRecentChartLots(currentMode) {
  const [recent, skipped] = await Promise.allSettled([
    chrome.storage.session?.get(RECENT_CHART_LOTS_KEY),
    getLocalStorage([SKIPPED_DOSE_HISTORY_KEY])
  ]);
  renderRecentChartLots(
    recent.value?.[RECENT_CHART_LOTS_KEY],
    skipped.value?.[SKIPPED_DOSE_HISTORY_KEY],
    currentMode
  );
}

function renderRecentChartLots(history, skippedHistory, currentMode) {
  const recent = Array.isArray(history) ? history : [];
  const skipped = Array.isArray(skippedHistory) ? skippedHistory : [];
  const list = document.getElementById('recentLotRows');
  if (!list) return;
  const rows = [
    ...skipped.map((row) => ({ row, restore: true })),
    ...recent
      .filter(
        (row) =>
          !skipped.some((dose) => dose.id && dose.id === row.sourceRecordId)
      )
      .map((row) => ({ row, restore: false }))
  ];
  document.getElementById('recentScansEmpty').hidden = Boolean(rows.length);
  list.replaceChildren(
    ...rows.map(({ row, restore }) => {
      const item = document.createElement('tr');
      const name = row.tradename || row.generic_name || row.name || 'Unknown';
      item.insertCell().textContent = name;
      item.insertCell().textContent = row.lot || 'Unknown';
      const expiryCell = item.insertCell();
      const expiry = recentScanExpiry(row);
      expiryCell.textContent = expiry.text;
      if (expiry.warning) {
        const warning = document.createElement('b');
        warning.className = 'expiry-warning';
        warning.textContent = expiry.warning;
        expiryCell.append(warning);
      }
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = 'Add';
      add.setAttribute('aria-describedby', 'recentScanDestination');
      add.setAttribute(
        'aria-label',
        `Add ${name || 'scan'}, lot ${row.lot} to tray`
      );
      add.addEventListener(
        'click',
        () => void addRecentChartLot(row, currentMode(), restore)
      );
      const { menu, trigger, options } = createRowMenu(
        `${name}, lot ${row.lot || 'Unknown'}`
      );
      appendCopyBarcode(options, trigger, savedBarcode(row));
      item.insertCell().append(add, menu);
      return item;
    })
  );
}

async function addRecentChartLot(row, mode, restore) {
  const dialog = document.getElementById('recentChartLotDialog');
  if (dialog.open) return;
  const inventory = mode === 'inventory';
  const destination = inventory ? 'Inventory' : 'Immunization';
  const expired =
    !inventory && globalThis.VaxLinkExpiryDate.isExpiredVaccine(row);
  const reference = expired ? ' Reference only. Chart entry is blocked.' : '';
  document.getElementById('recentChartLotTitle').textContent =
    `${restore ? 'Restore dose' : 'Add'} to ${destination}?`;
  dialog.querySelector('button[value="add"]').textContent = restore
    ? 'Restore'
    : 'Add';
  document.getElementById('recentChartLotMessage').textContent =
    `${row.tradename || row.generic_name || row.name || 'Unknown'} · Lot ${row.lot || 'Unknown'}${reference}`;
  const confirmed = (await readDialogChoice(dialog)) === 'add';
  if (!confirmed) return;
  try {
    const response = await sendRuntimeMessage({
      action: 'mutateQueue',
      operation: restore ? 'restore_skipped_dose' : 'add_from_history',
      storageKey: inventory ? INVENTORY_BATCH_KEY : MULTIPLE_INJECT_QUEUE_KEY,
      payload: restore
        ? { id: row.id }
        : { id: row.id, confirmed, confirmExpired: expired }
    });
    if (!response?.success)
      throw new Error(response?.error || 'Could not add the recent lot.');
    if (!restore && !response.alreadyInTray)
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
