import { buildQueueRecord } from '../popup-inventory.js';
import { getExpiryStatus, parseInputData } from '../popup-parser.js';
import { escapeHtml, setButtonBusy } from '../popup-ui.js';
import { unidentifiedProductNotice } from './notices.js';
import { readDialogChoice, writeOutput } from './browser.js';
import { logAnalyticsEvent, recordPopupEvent } from './activity.js';
import { canReplaceBarcodeEntries, readBarcodeBatch } from './barcode-batch.js';
import { hasSavedBarcode, wasBarcodeCopied } from './row-menu.js';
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
  let pasteChoice = Promise.resolve();
  const pendingSaves = new Set();
  bindEntry(
    'Queue',
    'addQueueBtn',
    'Immunization',
    'multiple',
    multipleInjectManager
  );
  bindEntry(
    'Inventory',
    'addBatchBtn',
    'Inventory',
    'inventory',
    inventoryManager
  );
  return () => Promise.allSettled([...pendingSaves]);

  function showQueueSaveFailure(message) {
    queueSaveNoticeVersion += 1;
    // Keep save failures visible while the preview and selected mode change.
    document.getElementById('queueSaveNoticeText').textContent = message;
    document.getElementById('queueSaveNotice').hidden = false;
  }

  function bindEntry(entryName, addId, trayName, workflow, manager) {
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
      else toggle.focus();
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
        writeOutput('Paste at least one barcode first.', 'error');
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
      // Edits to an in-flight batch could leave confirmed entries in the draft.
      input.readOnly = true;
      setButtonBusy(add, true, 'Adding...');
      // Hiding the entry cannot cancel a save that has already started.
      toggle.disabled = cancel.disabled = true;
      try {
        const result = await saveBatch(
          draft,
          clearSaveFailure,
          Date.now(),
          workflow,
          manager,
          trayName
        );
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
        input.readOnly = false;
        setButtonBusy(add, false);
        toggle.disabled = cancel.disabled = false;
        if (closeEntry) setOpen(false);
      }
    }

    if (!input || !panel || !toggle || !cancel || !add) return;
    toggle.addEventListener('click', () => setOpen(panel.hidden));
    cancel.addEventListener('click', () => setOpen(false));
    add.addEventListener('click', submit);
    input.addEventListener('paste', async (event) => {
      const text = event.clipboardData?.getData('text/plain');
      if (input.readOnly || !text?.includes(',')) return;
      const copied = wasBarcodeCopied(text);
      if (!copied && !hasSavedBarcode(text)) return;
      const entries = readBarcodeBatch(text);
      if (entries.length === 1 && entries[0].barcode === text) return;
      const draft = input.value;
      const { selectionStart: start, selectionEnd: end } = input;
      if (!canReplaceBarcodeEntries(draft, start, end)) {
        event.preventDefault();
        writeOutput(
          'Start a new entry with a comma or new line, or select the complete entry to replace it.',
          'error'
        );
        input.focus();
        return;
      }
      const dialog = document.getElementById('barcodePasteDialog');
      if (!copied && !dialog) return;
      event.preventDefault();
      if (dialog?.open) return;
      let choice = 'one';
      if (!copied) {
        // The previous dialog can be hidden while its close event is pending.
        await pasteChoice;
        if (dialog.open || input.readOnly || input.value !== draft) return;
        pasteChoice = readDialogChoice(dialog);
        choice = await pasteChoice;
      }
      if (input.readOnly || input.value !== draft || panel.hidden) return;
      if (choice === 'one') {
        input.setRangeText(
          `"${text.replaceAll('"', '""')}"`,
          start,
          end,
          'end'
        );
      } else if (choice === 'list') {
        input.setRangeText(text, start, end, 'end');
      }
    });
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
        event.preventDefault();
        submit();
      }
    });
    // Enable entry after its handlers are ready; scanner status loads first.
    toggle.disabled = false;
  }

  async function saveBatch(
    draft,
    clearSaveFailure,
    startedAt,
    workflow,
    manager,
    trayName
  ) {
    const entries = readBarcodeBatch(draft);
    const chartDose = workflow === 'multiple';
    const records = [];
    const confirmedExpiredIds = [];
    const failedEntries = [];
    const errors = [];
    const usage = {
      workflow,
      source: chartDose ? 'popup_manual_entry' : 'popup_batch',
      startedAt
    };

    for (const [
      index,
      { entry, barcode, incompleteQuote }
    ] of entries.entries()) {
      const fail = (message) => {
        failedEntries.push(entry);
        errors.push(`Barcode ${index + 1}: ${message}`);
      };
      if (incompleteQuote) {
        recordPopupEvent('barcode', { result: 'malformed' }, usage);
        fail('Check the double quotes around this barcode.');
        continue;
      }
      let baseData;
      if (chartDose) {
        baseData = parseImmunizationInput(
          barcode,
          workflow,
          usage.source,
          fail
        );
        if (!baseData) continue;
      } else {
        try {
          baseData = parseInputData(barcode);
        } catch (error) {
          recordPopupEvent('barcode', { result: 'malformed' }, usage);
          fail(error.message);
          continue;
        }
        if (baseData.packagingComponent && !String(baseData.lot || '').trim()) {
          recordPopupEvent('barcode', { result: 'missing_lot' }, usage);
          const { title, detail } = globalThis.VaxLinkScanData.barcodeHelp(
            'missing_lot',
            'packaging_component'
          );
          fail(`${title}. ${detail}`);
          continue;
        }
      }
      const enriched = await enrichParsedData(baseData, workflow, {
        startedAt,
        rawBarcode: barcode
      });
      const record = buildQueueRecord(enriched, barcode, { chartDose });
      if (chartDose && globalThis.VaxLinkExpiryDate.isExpiredVaccine(record)) {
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
        ) {
          fail('Expired lot was skipped.');
          continue;
        }
        confirmedExpiredIds.push(record.id);
      }
      records.push(record);
    }

    const added = records.length;
    if (added) {
      await manager.addMany(
        records,
        startedAt,
        chartDose ? confirmedExpiredIds : undefined
      );
      if (!errors.length) clearSaveFailure();
      const lastRecord = records.at(-1);
      logAnalyticsEvent('queue_saved', {
        workflow,
        queue: workflow,
        source: chartDose ? 'popup_manual_entry' : 'popup_manual_batch',
        startedAt,
        count: added,
        queueSizeAfter: manager.count,
        vaccineLabel: globalThis.vaxlinkVaccineLabel(lastRecord),
        manufacturer: lastRecord.manufacturer || '',
        expiryFlag: lastRecord.expiry_flag
      });
    }
    if (errors.length)
      showQueueSaveFailure(`${trayName} batch. ${errors.join(' ')}`);

    const unidentified = records.filter(
      (row) => row.nvc_product_status === 'unidentified'
    ).length;
    const reference = confirmedExpiredIds.length;
    const label =
      records[0]?.tradename ||
      records[0]?.generic_name ||
      records[0]?.lot ||
      'Unknown vaccine';
    const message = added
      ? chartDose && added === 1
        ? reference
          ? `Saved for reference only: ${escapeHtml(label)}`
          : `Added to Immunization tray: ${escapeHtml(label)}`
        : `Added ${added} ${added === 1 ? 'scan' : 'scans'} to ${trayName}.`
      : errors.map(escapeHtml).join('<br>') || 'No scans were added.';
    return {
      pendingDraft: failedEntries.join('\n'),
      message: [
        message,
        added > 1 && reference && `${reference} saved for reference only.`,
        unidentified && unidentifiedProductNotice(unidentified, added)
      ]
        .filter(Boolean)
        .join(' '),
      type: !added
        ? 'error'
        : errors.length || reference || unidentified
          ? 'warning'
          : 'success'
    };
  }
}
