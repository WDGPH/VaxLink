import { buildQueueRecord } from '../popup-inventory.js';
import { getExpiryStatus, parseInputData } from '../popup-parser.js';
import { escapeHtml, setButtonBusy } from '../popup-ui.js';
import { writeOutput } from './browser.js';
import { logAnalyticsEvent } from './activity.js';
import { enrichParsedData, parseImmunizationInput } from './scan-data.js';
export function bindTrayTransfer(button, source, destination) {
  button?.addEventListener('click', async () => {
    const rows = source.getSelectedRows();
    if (!rows.length || button.dataset.moving) return;
    button.dataset.moving = 'true';
    try {
      const expired =
        destination === 'Immunization' &&
        rows.some(globalThis.VaxLinkExpiryDate.isExpiredVaccine);
      if (
        expired &&
        !(await confirmExpiredTrayAdd(
          'Expired lots move for reference. VaxLink will block chart entry.'
        ))
      )
        return;
      const count = await source.transfer(
        rows.map(({ id }) => id),
        expired
      );
      writeOutput(`Moved ${count} scans to ${destination}.`, 'success');
    } catch (error) {
      writeOutput(escapeHtml(error.message), 'error');
    } finally {
      delete button.dataset.moving;
    }
  });
}

function confirmExpiredTrayAdd(message) {
  const dialog = document.getElementById('expiredTrayDialog');
  if (dialog.open) return Promise.resolve(false);
  document.getElementById('expiredTrayMessage').textContent = message;
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener(
      'close',
      () => resolve(dialog.returnValue === 'add'),
      { once: true }
    );
    dialog.showModal();
  });
}

export function bindTrayEntry(
  multipleInjectManager,
  inventoryManager,
  currentMode
) {
  const inventoryBarcodeInput = document.getElementById(
    'inventoryBarcodeInput'
  );
  const inventoryEntryPanel = document.getElementById('inventoryEntryPanel');
  const inventoryEntryToggleBtn = document.getElementById(
    'inventoryEntryToggleBtn'
  );
  const cancelInventoryEntryBtn = document.getElementById(
    'cancelInventoryEntryBtn'
  );
  const queueBarcodeInput = document.getElementById('queueBarcodeInput');
  const queueEntryPanel = document.getElementById('queueEntryPanel');
  const queueEntryToggleBtn = document.getElementById('queueEntryToggleBtn');
  const cancelQueueEntryBtn = document.getElementById('cancelQueueEntryBtn');
  const addQueueBtn = document.getElementById('addQueueBtn');
  const addBatchBtn = document.getElementById('addBatchBtn');
  let inventoryAddInFlight = false;
  let multipleAddInFlight = false;
  let queueSaveNoticeVersion = 0;
  queueEntryToggleBtn?.addEventListener('click', () => {
    setQueueEntryOpen(queueEntryPanel.hidden);
  });
  cancelQueueEntryBtn?.addEventListener('click', () => {
    setQueueEntryOpen(false);
  });

  if (addQueueBtn && queueBarcodeInput) {
    addQueueBtn.addEventListener('click', () => addManualScanToMultipleQueue());
    queueBarcodeInput.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        addManualScanToMultipleQueue();
      }
    });
  }

  // Enable entry after its handlers are ready; scanner status loads first.
  if (queueEntryToggleBtn) queueEntryToggleBtn.disabled = false;

  inventoryEntryToggleBtn?.addEventListener('click', () => {
    setInventoryEntryOpen(inventoryEntryPanel.hidden);
  });
  cancelInventoryEntryBtn?.addEventListener('click', () => {
    setInventoryEntryOpen(false);
  });
  if (addBatchBtn) {
    addBatchBtn.addEventListener('click', () => addPendingScansToInventory());
  }
  if (inventoryEntryToggleBtn) inventoryEntryToggleBtn.disabled = false;

  function showQueueSaveFailure(message) {
    queueSaveNoticeVersion += 1;
    // Keep save failures visible while the preview and selected mode change.
    document.getElementById('queueSaveNoticeText').textContent = message;
    document.getElementById('queueSaveNotice').hidden = false;
  }

  function clearQueueSaveFailure(version) {
    // A save already in flight must not hide a failure reported after it started.
    if (version === queueSaveNoticeVersion) {
      document.getElementById('queueSaveNotice').hidden = true;
    }
  }

  function setTrayEntryOpen(panel, toggle, input, open) {
    if (!panel || !toggle) return;
    panel.hidden = !open;
    toggle.textContent = open ? 'Close barcode entry' : 'Add to tray';
    toggle.setAttribute('aria-expanded', String(open));
    if (open) input?.focus();
    else {
      const menuTrigger = toggle.closest?.('details')?.querySelector('summary');
      (menuTrigger || toggle).focus();
    }
  }

  function setInventoryEntryOpen(open) {
    setTrayEntryOpen(
      inventoryEntryPanel,
      inventoryEntryToggleBtn,
      inventoryBarcodeInput,
      open
    );
  }

  function setQueueEntryOpen(open) {
    setTrayEntryOpen(
      queueEntryPanel,
      queueEntryToggleBtn,
      queueBarcodeInput,
      open
    );
  }

  async function addManualScanToMultipleQueue() {
    if (multipleAddInFlight) return;
    const modeSnapshot = currentMode();
    const inputSnapshot = queueBarcodeInput?.value || '';
    const rawBarcode = inputSnapshot.trim();
    if (!rawBarcode) {
      writeOutput('Paste a barcode into the Barcode field first.', 'error');
      return;
    }

    const noticeVersion = queueSaveNoticeVersion;
    let closeEntry = false;
    multipleAddInFlight = true;
    setButtonBusy(addQueueBtn, true, 'Adding...');
    // Hiding the entry cannot cancel a save that has already started.
    if (queueEntryToggleBtn) queueEntryToggleBtn.disabled = true;
    if (cancelQueueEntryBtn) cancelQueueEntryBtn.disabled = true;
    try {
      const baseData = parseImmunizationInput(
        rawBarcode,
        'multiple',
        'popup_manual_entry'
      );
      if (!baseData) return;
      if (!baseData.scanned_at) {
        baseData.scanned_at = new Date().toISOString();
      }
      const enriched = await enrichParsedData(baseData, 'multiple');
      const record = buildQueueRecord(enriched, rawBarcode, {
        chartDose: true
      });
      const expired = globalThis.VaxLinkExpiryDate.isExpiredVaccine(record);
      if (
        expired &&
        !(await confirmExpiredTrayAdd(
          `Lot ${record.lot} has expired. You can save it for reference. VaxLink will block chart entry.`
        ))
      )
        return;
      await multipleInjectManager.add(record, { confirmExpired: expired });
      clearQueueSaveFailure(noticeVersion);
      logAnalyticsEvent('queue_saved', {
        workflow: 'multiple',
        queue: 'multiple',
        source: 'popup_manual_entry',
        count: 1,
        queueSizeAfter: multipleInjectManager.count,
        vaccineLabel: globalThis.vaxlinkVaccineLabel(enriched),
        manufacturer: enriched.manufacturer || '',
        expiryFlag:
          enriched.expiry_flag ||
          getExpiryStatus(enriched.inventory_expiry || enriched.expiry).flag
      });
      const currentInput = queueBarcodeInput.value === inputSnapshot;
      if (currentInput) queueBarcodeInput.value = '';
      const label =
        enriched.tradename ||
        enriched.generic_name ||
        enriched.lot ||
        'Unknown vaccine';
      if (currentMode() === modeSnapshot && currentInput) {
        closeEntry = true;
        writeOutput(
          expired
            ? `Saved for reference only: ${escapeHtml(label)}`
            : `✓ Added to Multiple Immunizations tray: ${escapeHtml(label)}`,
          expired ? 'warning' : 'success'
        );
      }
    } catch (error) {
      showQueueSaveFailure(
        `Multiple Immunizations save not confirmed: ${error.message}. Check the tray before retrying.`
      );
    } finally {
      multipleAddInFlight = false;
      setButtonBusy(addQueueBtn, false);
      if (queueEntryToggleBtn) queueEntryToggleBtn.disabled = false;
      if (cancelQueueEntryBtn) cancelQueueEntryBtn.disabled = false;
      if (closeEntry) setQueueEntryOpen(false);
    }
  }

  async function addPendingScansToInventory() {
    if (inventoryAddInFlight) return;
    const modeSnapshot = currentMode();
    const inputSnapshot = inventoryBarcodeInput?.value || '';
    const lines = inputSnapshot
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (!lines.length) {
      writeOutput('Paste a barcode into the Barcode field first.', 'error');
      return;
    }

    const noticeVersion = queueSaveNoticeVersion;
    let closeEntry = false;
    inventoryAddInFlight = true;
    setButtonBusy(addBatchBtn, true, 'Adding...');
    // Keep entry visible until the save finishes; closing it cannot cancel a save.
    if (inventoryEntryToggleBtn) inventoryEntryToggleBtn.disabled = true;
    if (cancelInventoryEntryBtn) cancelInventoryEntryBtn.disabled = true;
    const records = [];
    let addedCount = 0;
    let lastRecord = null;
    const errors = [];
    const failedLines = [];

    try {
      for (let index = 0; index < lines.length; index += 1) {
        const rawBarcode = lines[index];
        try {
          const baseData = parseInputData(rawBarcode);
          const enriched = await enrichParsedData(baseData, 'inventory');
          records.push(buildQueueRecord(enriched, rawBarcode));
          lastRecord = enriched;
          addedCount += 1;
        } catch (error) {
          errors.push(`Line ${index + 1}: ${error.message}`);
          failedLines.push(rawBarcode);
        }
      }

      if (records.length) {
        await inventoryManager.addMany(records);
        if (!errors.length) clearQueueSaveFailure(noticeVersion);
        logAnalyticsEvent('queue_saved', {
          workflow: 'inventory',
          queue: 'inventory',
          source: 'popup_manual_batch',
          count: addedCount,
          queueSizeAfter: inventoryManager.count,
          vaccineLabel: globalThis.vaxlinkVaccineLabel(lastRecord),
          manufacturer: lastRecord?.manufacturer || '',
          expiryFlag:
            lastRecord?.expiry_flag ||
            getExpiryStatus(lastRecord?.inventory_expiry).flag
        });
      }
      const currentInput = inventoryBarcodeInput?.value === inputSnapshot;
      if (currentInput) {
        // Only failed lines remain, so retrying does not add confirmed rows twice.
        inventoryBarcodeInput.value = failedLines.join('\n');
        closeEntry = currentMode() === modeSnapshot && !errors.length;
      }

      if (errors.length) {
        showQueueSaveFailure(
          `Inventory batch: ${errors.length} barcode(s) could not be added. ${errors.join('; ')}`
        );
        logAnalyticsEvent('parse_error', {
          workflow: 'inventory',
          source: 'popup_batch',
          count: errors.length
        });
      }

      if (currentMode() !== modeSnapshot || !currentInput) return;
      if (addedCount) {
        const message = errors.length
          ? `Added ${addedCount} scan(s). ${errors.length} line(s) failed.`
          : `Added ${addedCount} scan(s) to inventory.`;
        writeOutput(message, errors.length ? 'warning' : 'success');
      } else {
        writeOutput(errors.join('<br>') || 'No scans were added.', 'error');
      }
    } catch (error) {
      showQueueSaveFailure(
        `Inventory save not confirmed: ${error.message}. Check the tray before retrying.`
      );
    } finally {
      inventoryAddInFlight = false;
      setButtonBusy(addBatchBtn, false);
      if (inventoryEntryToggleBtn) inventoryEntryToggleBtn.disabled = false;
      if (cancelInventoryEntryBtn) cancelInventoryEntryBtn.disabled = false;
      if (closeEntry) setInventoryEntryOpen(false);
    }
  }
}
