import {
  writeOutput,
  sendRuntimeMessage,
  readDialogChoice
} from './browser.js';
import { escapeHtml } from '../popup-ui.js';
import { downloadScanCsv } from '../popup-inventory.js';
import { getExpiryStatus, parseGS1Barcode } from '../popup-parser.js';
import { recentScanExpiry } from './recent-lots.js';

const heldScans = new Map();
const selectedHeldScans = new Set();
let activeWorkflow;
let heldScanRefresh = 0;
let heldScanActionBusy = false;

async function heldScanDisplay(scan) {
  let parsed;
  try {
    parsed = parseGS1Barcode(scan.rawText);
  } catch {
    // A held capture may contain a partial barcode.
  }
  let name = scan.vaccine?.tradename || scan.vaccine?.generic_name;
  // Older expired captures kept the barcode but omitted the resolved product.
  if (!scan.vaccine && scan.reviewState === 'expired' && parsed?.lot) {
    const info = await sendRuntimeMessage({
      action: 'lookupVaccineInfo',
      lot: parsed.lot,
      gtin: parsed.gtin,
      waitForDownload: false
    }).catch(() => null);
    if (info?.nvc_product_status === 'resolved')
      name = info.tradename || info.generic_name;
  }
  return { scan, parsed, name };
}

async function renderHeldScannerScans() {
  const list = document.getElementById('heldScannerScans');
  if (!list) return;
  const refresh = ++heldScanRefresh;
  try {
    const result = await sendRuntimeMessage({ action: 'getHeldScannerScans' });
    if (refresh !== heldScanRefresh || !result?.success) return;
    const rows = await Promise.all(result.scans.map(heldScanDisplay));
    if (refresh !== heldScanRefresh) return;
    list.hidden = !result.scans.length;
    list.replaceChildren();
    heldScans.clear();
    const legacyOccurrences = new Map();
    for (const { scan, parsed, name } of rows) {
      let key = scan.captureId;
      if (!key) {
        const snapshot = JSON.stringify(scan);
        const occurrence = (legacyOccurrences.get(snapshot) || 0) + 1;
        legacyOccurrences.set(snapshot, occurrence);
        key = `${occurrence}:${snapshot}`;
      }
      heldScans.set(key, scan);
      const row = document.createElement('tr');
      const lot = parsed?.lot || scan.vaccine?.lot;
      const title =
        [name, lot && `Lot ${lot}`].filter(Boolean).join(' · ') ||
        'Scanner capture';
      const captured = new Date(scan.capturedAt);
      const time =
        scan.capturedAt && Number.isFinite(captured.getTime())
          ? `Received ${captured.toLocaleString(undefined, {
              dateStyle: 'short',
              timeStyle: 'medium'
            })}`
          : 'Time unknown';
      const { productUseIssue, expiryExtensionNotice } =
        globalThis.VaxLinkScanData;
      const vaccine = scan.vaccine && { ...scan.vaccine, lot: parsed?.lot };
      const issue = productUseIssue(vaccine);
      const extensionNotice = expiryExtensionNotice(vaccine);
      const reason =
        {
          unknown_agent:
            vaccine?.nvc_product_status === 'unidentified'
              ? 'Product unknown'
              : 'Agent unknown',
          product_review: 'Verify vaccine and lot',
          stale_chart: 'Chart needs refresh',
          inactive_chart: 'Chart unavailable',
          panorama_missing: 'Open the intended Panorama chart',
          panorama_multiple: 'Several Panorama tabs were open',
          panorama_access: 'Check VaxLink’s access to Panorama',
          panorama_changed: 'The Panorama tab changed',
          lock_unavailable: 'Lock check unavailable',
          lock_unknown: 'Lock state unknown',
          expired: extensionNotice
            ? getExpiryStatus(parsed?.expiry).flag === 'expired'
              ? 'Barcode expiry date has passed'
              : 'Recorded expiry date has passed'
            : 'Expired vaccine',
          missing_lot: parsed?.packagingComponent
            ? 'Packaging barcode has no lot number'
            : 'No lot number',
          parse_error: 'Unrecognized barcode',
          check_chart: 'Delivery unconfirmed',
          checking_chart: 'Awaiting verification'
        }[scan.reviewState] ||
        (scan.lock_session_id ? 'Captured while locked' : '');
      const expiry = recentScanExpiry({
        ...scan.vaccine,
        expiry: scan.expiryAtCapture || scan.vaccine?.expiry,
        barcode_expiry: parsed?.expiry || scan.vaccine?.barcode_expiry
      });
      const missingExpiry =
        scan.reviewState === 'expired' && expiry.text === 'Unknown';
      const attention = document.createElement('strong');
      attention.id = `heldScanReason-${list.rows.length}`;
      attention.textContent = [
        missingExpiry
          ? 'Flagged as expired when scanned. Expiry date unavailable.'
          : reason || (issue ? 'Verify vaccine and lot' : 'Needs review'),
        scan.reviewState !== 'expired' && expiry.warning
      ]
        .filter(Boolean)
        .join(' · ');
      row.title = `${attention.textContent} · ${time}`;
      row.setAttribute('aria-describedby', attention.id);
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.hidden = result.scans.length < 2;
      checkbox.checked = selectedHeldScans.has(key);
      checkbox.setAttribute('aria-label', `Select ${title}, ${time}`);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) selectedHeldScans.add(key);
        else selectedHeldScans.delete(key);
        updateHeldScannerControls();
      });
      const barcode = document.createElement('input');
      barcode.readOnly = true;
      barcode.hidden = true;
      barcode.value = scan.rawText || '';
      barcode.setAttribute('aria-label', 'Full held barcode');
      const menu = document.createElement('div');
      menu.className = 'tray-menu';
      const trigger = document.createElement('button');
      trigger.type = 'button';
      trigger.className = 'held-menu-trigger';
      trigger.textContent = '⋯';
      trigger.setAttribute('aria-label', `Actions for ${title}, ${time}`);
      trigger.setAttribute('aria-describedby', attention.id);
      const options = document.createElement('div');
      options.className = 'tray-menu-options';
      options.popover = 'auto';
      trigger.popoverTargetElement = options;
      const show = document.createElement('button');
      show.textContent = 'Show full barcode';
      function showBarcode() {
        barcode.hidden = false;
        show.textContent = 'Hide full barcode';
        barcode.focus();
        barcode.select();
      }
      show.addEventListener('click', () => {
        if (barcode.hidden) return showBarcode();
        barcode.hidden = true;
        show.textContent = 'Show full barcode';
        show.focus();
      });
      const discard = document.createElement('button');
      discard.textContent = 'Discard scan';
      discard.addEventListener('click', () => {
        options.hidePopover();
        trigger.focus();
        void runHeldScannerAction('clear', [scan]);
      });
      const download = document.createElement('button');
      download.textContent = 'Export CSV';
      download.addEventListener('click', () => {
        options.hidePopover();
        trigger.focus();
        void runHeldScannerAction('export', [scan]);
      });
      options.append(attention);
      menu.append(trigger, options);
      const add = document.createElement('button');
      add.type = 'button';
      add.textContent = 'Add';
      add.setAttribute(
        'aria-describedby',
        `${attention.id} recentScanDestination`
      );
      add.setAttribute('aria-label', `Add ${title} to tray`);
      add.addEventListener(
        'click',
        () => void runHeldScannerAction('move', [scan], true)
      );
      const label = row.insertCell();
      const indicator = document.createElement('span');
      indicator.className = 'review-indicator';
      indicator.setAttribute('aria-hidden', 'true');
      indicator.textContent = '!';
      label.append(checkbox, indicator, name || 'Unknown');
      row.insertCell().textContent = lot || 'Unknown';
      row.insertCell().textContent = expiry.text;
      row.insertCell().append(add, menu);
      appendHeldCatalogueNotice(options, scan, parsed);
      if (scan.reviewState === 'unknown_agent') {
        const draft = globalThis.VaxLinkNvcLotReport.makeAgentMappingDraft(
          { ...scan.vaccine, lot: parsed?.lot, barcode_expiry: parsed?.expiry },
          parsed && { ...parsed, barcode_input: true }
        );
        if (draft) {
          const notice = document.createElement('div');
          notice.className = 'inventory-lot-report';
          const link = document.createElement('a');
          link.href = draft;
          link.textContent = 'Ask VaxLink support to add the Agent mapping';
          notice.append(link);
          options.append(notice);
        }
      }
      options.append(show, barcode, download, discard);
      list.append(row);
    }
    const count = result.scans.length;
    document.getElementById('pendingBulkActions').hidden = count < 2;
    document.getElementById('recentScanAttention').textContent = count
      ? `${count} ${count === 1 ? 'needs' : 'need'} review`
      : '';
    for (const key of selectedHeldScans)
      if (!heldScans.has(key)) selectedHeldScans.delete(key);
    updateHeldScannerControls();
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  }
}

function appendHeldCatalogueNotice(container, scan, parsed) {
  const report = globalThis.VaxLinkNvcLotReport;
  const data = report.heldReportData(scan, parsed);
  const barcode = globalThis.VaxLinkGS1Parser.readBarcodeInput(scan.rawText);
  const productDraft = report.makeProductSupportDraft(data, barcode);
  if (!productDraft && !report.showCatalogueMiss(data)) return;
  const notice = document.createElement('div');
  notice.className = 'inventory-lot-report dismissible-notice';
  const title = document.createElement('span');
  title.textContent = productDraft
    ? 'VaxLink could not identify this product'
    : report.catalogueMissLabel(data);
  notice.append(title);
  const draft = productDraft || report.makeDraft(data);
  if (draft) {
    const link = document.createElement('a');
    link.href = draft;
    link.textContent = productDraft
      ? 'Contact VaxLink support'
      : 'Draft catalogue report';
    notice.append(link);
  }
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.className = 'notice-close';
  dismiss.textContent = '\u00d7';
  dismiss.setAttribute(
    'aria-label',
    parsed?.lot
      ? `Dismiss catalogue notice for lot ${parsed.lot}`
      : 'Dismiss product notice'
  );
  dismiss.addEventListener('click', async () => {
    dismiss.disabled = true;
    try {
      const reply = await sendRuntimeMessage({
        action: 'dismissHeldCatalogueNotice',
        id: scan.captureId
      });
      if (!reply?.success) throw new Error('Notice dismissal failed');
      await renderHeldScannerScans();
    } catch (_) {
      document.getElementById('heldScannerNotice').textContent =
        'Could not dismiss the catalogue notice. Try again.';
      dismiss.disabled = false;
    }
  });
  notice.append(dismiss);
  container.append(notice);
  return true;
}

function updateHeldScannerControls() {
  const selectAll = document.getElementById('selectHeldScans');
  const count = selectedHeldScans.size;
  selectAll.checked = count > 0 && count === heldScans.size;
  selectAll.indeterminate = count > 0 && count < heldScans.size;
  selectAll.disabled = heldScanActionBusy;
  document.getElementById('moveHeldScansBtn').disabled =
    heldScanActionBusy || !count;
  document.getElementById('exportHeldScansBtn').disabled =
    heldScanActionBusy || !count;
  document.getElementById('clearHeldScansBtn').disabled = heldScanActionBusy;
}

function bindHeldScannerActions(currentMode) {
  activeWorkflow = currentMode;
  const selectAll = document.getElementById('selectHeldScans');
  if (!selectAll) return;
  selectAll.addEventListener('change', () => {
    selectedHeldScans.clear();
    if (selectAll.checked)
      for (const key of heldScans.keys()) selectedHeldScans.add(key);
    for (const checkbox of document.querySelectorAll(
      '#heldScannerScans input[type="checkbox"]'
    ))
      checkbox.checked = selectAll.checked;
    updateHeldScannerControls();
  });
  for (const operation of ['move', 'export', 'clear']) {
    document
      .getElementById(`${operation}HeldScansBtn`)
      .addEventListener('click', () => {
        const scans = [...heldScans]
          .filter(
            ([key]) => operation === 'clear' || selectedHeldScans.has(key)
          )
          .map(([, scan]) => scan);
        void runHeldScannerAction(operation, scans, operation !== 'export');
      });
  }
}

function confirmHeldScannerAction(operation, selected, destination) {
  const count = selected.length;
  const dialog = document.getElementById('heldScannerDialog');
  const clear = operation === 'clear';
  const scans = `${count} ${count === 1 ? 'scan' : 'scans'}`;
  document.getElementById('heldScannerDialogTitle').textContent = clear
    ? `Clear ${scans}?`
    : `Add ${scans} to ${destination === 'inventory' ? 'Inventory' : 'Immunization'}?`;
  document.getElementById('heldScannerDialogMessage').textContent = clear
    ? 'These pending scans will be removed from Recent Scans.'
    : [
        selected.some((scan) =>
          ['checking_chart', 'check_chart'].includes(scan.reviewState)
        )
          ? 'Check the original chart before using this scan again.'
          : '',
        destination !== 'inventory' &&
        selected.some(
          (scan) =>
            scan.reviewState === 'expired' ||
            globalThis.VaxLinkExpiryDate.isExpiredVaccine(scan.vaccine)
        )
          ? 'Expired lots are for reference only. Chart entry is blocked.'
          : '',
        ...new Set(
          selected
            .flatMap((scan) => [
              globalThis.VaxLinkScanData.productUseIssue(scan.vaccine),
              globalThis.VaxLinkScanData.expiryExtensionNotice(scan.vaccine)
            ])
            .filter(Boolean)
        )
      ]
        .filter(Boolean)
        .join(' ');
  for (const button of dialog.querySelectorAll(
    'button[value]:not([value="cancel"])'
  ))
    button.hidden = clear !== (button.value === 'clear');
  return readDialogChoice(dialog);
}

async function runHeldScannerAction(operation, scans, confirm = false) {
  if (!scans.length || heldScanActionBusy) return;
  const notice = document.getElementById('heldScannerNotice');
  heldScanActionBusy = true;
  try {
    const destination =
      activeWorkflow() === 'inventory' ? 'inventory' : 'multiple';
    const choice = confirm
      ? await confirmHeldScannerAction(operation, scans, destination)
      : '';
    if (confirm && (!choice || choice === 'cancel')) return;
    updateHeldScannerControls();
    notice.textContent = '';
    const result = await sendRuntimeMessage({
      action: 'actOnHeldScannerScans',
      operation,
      scans,
      destination: operation === 'move' ? destination : undefined
    });
    if (!result?.success) throw new Error(result?.error || 'Try again.');
    let message;
    if (operation === 'export') {
      downloadScanCsv(result.records, 'vaxlink-scans-to-review');
      message = `CSV download started for ${scans.length} ${scans.length === 1 ? 'scan' : 'scans'}.`;
    } else {
      const count = result.count;
      const quantity = `${count} ${count === 1 ? 'scan' : 'scans'}`;
      if (operation === 'clear') message = `Cleared ${quantity}.`;
      else {
        const tray = destination === 'inventory' ? 'Inventory' : 'Immunization';
        const remaining = scans.length - count;
        message = count ? `Moved ${quantity} to ${tray}. ` : '';
        if (remaining) {
          const identifiers =
            destination === 'inventory'
              ? 'a readable lot or product GTIN'
              : 'a readable lot';
          message += `${remaining} could not be moved. Scans need ${identifiers} and must finish any chart verification.`;
        }
        message = message.trimEnd();
      }
      await renderHeldScannerScans();
    }
    if (document.getElementById('heldScannerScans').hidden)
      writeOutput(message, 'info');
    else notice.textContent = message;
  } catch (error) {
    notice.textContent = `Could not ${operation} scans. ${error.message}`;
  } finally {
    heldScanActionBusy = false;
    updateHeldScannerControls();
  }
}

export { bindHeldScannerActions, renderHeldScannerScans };
