import { buildQueueRecord } from '../popup-inventory.js';
import { getExpiryStatus, parseInputData } from '../popup-parser.js';
import { escapeHtml, setButtonBusy } from '../popup-ui.js';
import { unidentifiedProductNotice } from './notices.js';
import { readDialogChoice, writeOutput } from './browser.js';
import { logAnalyticsEvent, recordPopupEvent } from './activity.js';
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

async function confirmExpiredTrayAdd(message, title = 'Add expired lot?') {
  const dialog = document.getElementById('expiredTrayDialog');
  if (dialog.open) return false;
  document.getElementById('expiredTrayTitle').textContent = title;
  document.getElementById('expiredTrayMessage').textContent = message;
  return (await readDialogChoice(dialog)) === 'add';
}

export function bindTrayEntry(
  multipleInjectManager,
  inventoryManager,
  currentMode
) {
  let queueSaveNoticeVersion = 0;
  const pendingSaves = new Set();
  bindEntry('Queue', 'addQueueBtn', 'Immunization', saveMultipleScan);
  bindEntry('Inventory', 'addBatchBtn', 'Inventory', saveInventoryBatch);
  return () => Promise.allSettled([...pendingSaves]);

  function showQueueSaveFailure(message) {
    queueSaveNoticeVersion += 1;
    // Keep save failures visible while the preview and selected mode change.
    document.getElementById('queueSaveNoticeText').textContent = message;
    document.getElementById('queueSaveNotice').hidden = false;
  }

  function bindEntry(entryName, addId, trayName, save) {
    const prefix = entryName.toLowerCase();
    const input = document.getElementById(`${prefix}BarcodeInput`);
    const panel = document.getElementById(`${prefix}EntryPanel`);
    const toggle = document.getElementById(`${prefix}EntryToggleBtn`);
    const cancel = document.getElementById(`cancel${entryName}EntryBtn`);
    const add = document.getElementById(addId);
    let saving = false;

    function setOpen(open) {
      panel.hidden = !open;
      toggle.setAttribute('aria-expanded', String(open));
      if (open) input.focus();
      else
        (
          toggle.closest?.('details')?.querySelector('summary') || toggle
        ).focus();
    }

    function submit() {
      const work = saveDraft();
      pendingSaves.add(work);
      return work.finally(() => pendingSaves.delete(work));
    }

    async function saveDraft() {
      if (saving) return;
      const mode = currentMode();
      const draft = input.value;
      if (!draft.trim()) {
        writeOutput('Paste a barcode into the Barcode field first.', 'error');
        return;
      }
      const noticeVersion = queueSaveNoticeVersion;
      const clearSaveFailure = () => {
        // A save cannot hide a failure reported after it started.
        if (noticeVersion === queueSaveNoticeVersion)
          document.getElementById('queueSaveNotice').hidden = true;
      };
      let closeEntry;
      saving = true;
      setButtonBusy(add, true, 'Adding...');
      // Hiding the entry cannot cancel a save that has already started.
      toggle.disabled = cancel.disabled = true;
      try {
        const result = await save(draft, clearSaveFailure, Date.now());
        if (!result || input.value !== draft) return;
        input.value = result.pendingDraft;
        if (currentMode() !== mode) return;
        closeEntry = !result.pendingDraft;
        writeOutput(result.message, result.type);
      } catch (error) {
        showQueueSaveFailure(
          `${trayName} save not confirmed: ${error.message}. Check the tray before retrying.`
        );
      } finally {
        saving = false;
        setButtonBusy(add, false);
        toggle.disabled = cancel.disabled = false;
        if (closeEntry) setOpen(false);
      }
    }

    if (!input || !panel || !toggle || !cancel || !add) return;
    toggle.addEventListener('click', () => setOpen(panel.hidden));
    cancel.addEventListener('click', () => setOpen(false));
    add.addEventListener('click', submit);
    if (prefix === 'queue') {
      input.addEventListener('keydown', (event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          submit();
        }
      });
    }
    // Enable entry after its handlers are ready; scanner status loads first.
    toggle.disabled = false;
  }

  async function saveMultipleScan(draft, clearSaveFailure, startedAt) {
    const rawBarcode = draft.trim();
    const baseData = parseImmunizationInput(
      rawBarcode,
      'multiple',
      'popup_manual_entry'
    );
    if (!baseData) return;
    if (!baseData.scanned_at) {
      baseData.scanned_at = new Date().toISOString();
    }
    const enriched = await enrichParsedData(baseData, 'multiple', {
      startedAt
    });
    const record = buildQueueRecord(enriched, rawBarcode, {
      chartDose: true
    });
    const expired = globalThis.VaxLinkExpiryDate.isExpiredVaccine(record);
    if (expired) {
      const notice = globalThis.VaxLinkScanData.expiryExtensionNotice(record);
      const expirySource =
        getExpiryStatus(record.barcode_expiry).flag === 'expired'
          ? 'barcode'
          : 'recorded';
      const expiryMessage = notice
        ? `The ${expirySource} expiry date has passed. ${notice}`
        : `Lot ${record.lot} has expired.`;
      if (
        !(await confirmExpiredTrayAdd(
          `${expiryMessage} You can save it for reference. VaxLink will block chart entry.`,
          notice ? 'Add lot for reference?' : undefined
        ))
      )
        return;
    }
    await multipleInjectManager.add(record, {
      confirmExpired: expired,
      startedAt
    });
    clearSaveFailure();
    logAnalyticsEvent('queue_saved', {
      workflow: 'multiple',
      queue: 'multiple',
      source: 'popup_manual_entry',
      startedAt,
      count: 1,
      queueSizeAfter: multipleInjectManager.count,
      vaccineLabel: globalThis.vaxlinkVaccineLabel(enriched),
      manufacturer: enriched.manufacturer || '',
      expiryFlag:
        enriched.expiry_flag ||
        getExpiryStatus(enriched.inventory_expiry || enriched.expiry).flag
    });
    const label =
      enriched.tradename ||
      enriched.generic_name ||
      enriched.lot ||
      'Unknown vaccine';
    const message = expired
      ? `Saved for reference only: ${escapeHtml(label)}`
      : `✓ Added to Immunization tray: ${escapeHtml(label)}`;
    const unidentified = record.nvc_product_status === 'unidentified';
    return {
      pendingDraft: '',
      message: unidentified
        ? `${message}. ${unidentifiedProductNotice()}`
        : message,
      type: expired || unidentified ? 'warning' : 'success'
    };
  }

  async function saveInventoryBatch(draft, clearSaveFailure, startedAt) {
    const lines = draft
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    const records = [];
    let lastRecord = null;
    const errors = [];
    const failedLines = [];
    let malformedCount = 0;

    for (let index = 0; index < lines.length; index += 1) {
      const rawBarcode = lines[index];
      try {
        const baseData = parseInputData(rawBarcode);
        if (baseData.packagingComponent && !String(baseData.lot || '').trim()) {
          const usage = {
            workflow: 'inventory',
            source: 'popup_batch',
            startedAt
          };
          recordPopupEvent('barcode', { result: 'missing_lot' }, usage);
          const { title, detail } = globalThis.VaxLinkScanData.barcodeHelp(
            'missing_lot',
            'packaging_component'
          );
          errors.push(`Line ${index + 1}: ${title}. ${detail}`);
          failedLines.push(rawBarcode);
          continue;
        }
        const enriched = await enrichParsedData(baseData, 'inventory', {
          startedAt,
          rawBarcode
        });
        records.push(buildQueueRecord(enriched, rawBarcode));
        lastRecord = enriched;
      } catch (error) {
        malformedCount += 1;
        errors.push(`Line ${index + 1}: ${error.message}`);
        failedLines.push(rawBarcode);
      }
    }

    const addedCount = records.length;
    if (records.length) {
      await inventoryManager.addMany(records, startedAt);
      if (!errors.length) clearSaveFailure();
      logAnalyticsEvent('queue_saved', {
        workflow: 'inventory',
        queue: 'inventory',
        source: 'popup_manual_batch',
        startedAt,
        count: addedCount,
        queueSizeAfter: inventoryManager.count,
        vaccineLabel: globalThis.vaxlinkVaccineLabel(lastRecord),
        manufacturer: lastRecord?.manufacturer || '',
        expiryFlag:
          lastRecord?.expiry_flag ||
          getExpiryStatus(lastRecord?.inventory_expiry).flag
      });
    }
    if (errors.length) {
      showQueueSaveFailure(
        `Inventory batch: ${errors.length} barcode(s) could not be added. ${errors.join('; ')}`
      );
    }
    if (malformedCount) {
      recordPopupEvent(
        'barcode',
        { result: 'malformed' },
        {
          workflow: 'inventory',
          source: 'popup_batch',
          startedAt,
          count: malformedCount
        }
      );
    }

    // Only failed lines remain, so retrying does not add confirmed rows twice.
    const pendingDraft = failedLines.join('\n');
    if (addedCount) {
      const message = errors.length
        ? `Added ${addedCount} scan(s). ${errors.length} line(s) failed.`
        : `Added ${addedCount} scan(s) to inventory.`;
      const unidentified = records.filter(
        (row) => row.nvc_product_status === 'unidentified'
      ).length;
      return {
        pendingDraft,
        message: unidentified
          ? `${message} ${unidentifiedProductNotice(unidentified, addedCount)}`
          : message,
        type: errors.length || unidentified ? 'warning' : 'success'
      };
    }
    return {
      pendingDraft,
      message: errors.join('<br>') || 'No scans were added.',
      type: 'error'
    };
  }
}
