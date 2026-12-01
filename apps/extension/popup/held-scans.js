import {
  writeOutput,
  sendRuntimeMessage,
  readDialogChoice
} from './browser.js';
import { escapeHtml } from '../popup-ui.js';
import { downloadScanCsv } from '../popup-inventory.js';
import { getExpiryStatus, parseGS1Barcode } from '../popup-parser.js';

const heldScans = new Map();
const selectedHeldScans = new Set();
let heldScanRefresh = 0;
let heldScanActionBusy = false;
async function renderHeldScannerScans() {
  const host = document.getElementById('heldScannerScans');
  const list = document.getElementById('heldScannerScanList');
  if (!host || !list) return;
  const refresh = ++heldScanRefresh;
  try {
    const result = await sendRuntimeMessage({ action: 'getHeldScannerScans' });
    if (refresh !== heldScanRefresh || !result?.success) return;
    host.hidden = !result.scans.length;
    let hasCatalogueMiss = false;
    list.replaceChildren();
    heldScans.clear();
    const legacyOccurrences = new Map();
    for (const scan of result.scans) {
      let key = scan.captureId;
      if (!key) {
        const snapshot = JSON.stringify(scan);
        const occurrence = (legacyOccurrences.get(snapshot) || 0) + 1;
        legacyOccurrences.set(snapshot, occurrence);
        key = `${occurrence}:${snapshot}`;
      }
      heldScans.set(key, scan);
      const row = document.createElement('li');
      const label = document.createElement('div');
      const title = document.createElement('strong');
      let parsed;
      try {
        parsed = parseGS1Barcode(scan.rawText);
      } catch {
        // A held capture may contain a partial barcode.
      }
      title.textContent = parsed?.lot ? `Lot ${parsed.lot}` : 'Scanner capture';
      if (scan.vaccine?.tradename && parsed?.lot)
        title.textContent = `${scan.vaccine.tradename} · Lot ${parsed.lot}`;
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
          unknown_agent: 'Agent unknown',
          product_review: 'Verify the vaccine and lot on the package',
          stale_chart: 'Chart needs refresh',
          inactive_chart: 'Chart unavailable',
          lock_unavailable: 'Lock check unavailable',
          lock_unknown: 'Lock state unknown',
          expired: extensionNotice
            ? getExpiryStatus(parsed?.expiry).flag === 'expired'
              ? 'Barcode expiry date has passed'
              : 'Recorded expiry date has passed'
            : 'Expired vaccine',
          missing_lot: 'No lot number',
          parse_error: 'Unrecognized barcode',
          check_chart: 'Delivery unconfirmed',
          checking_chart: 'Awaiting verification'
        }[scan.reviewState] ||
        (scan.lock_session_id ? 'Captured while locked' : '');
      label.append(title, [time, issue || reason].filter(Boolean).join(' · '));
      if (extensionNotice) {
        const notice = document.createElement('div');
        notice.textContent = extensionNotice;
        label.append(notice);
      }

      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.checked = selectedHeldScans.has(key);
      checkbox.setAttribute(
        'aria-label',
        `Select ${title.textContent}, ${time}`
      );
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
      const menu = document.createElement('details');
      menu.className = 'tray-menu';
      const summary = document.createElement('summary');
      summary.textContent = '⋯';
      summary.setAttribute(
        'aria-label',
        `Actions for ${title.textContent}, ${time}`
      );
      const options = document.createElement('div');
      options.className = 'tray-menu-options';
      const show = document.createElement('button');
      show.textContent = 'Show full barcode';
      function showBarcode() {
        barcode.hidden = false;
        show.textContent = 'Hide full barcode';
        menu.open = false;
        barcode.focus();
        barcode.select();
      }
      show.addEventListener('click', () => {
        if (barcode.hidden) return showBarcode();
        barcode.hidden = true;
        show.textContent = 'Show full barcode';
        menu.open = false;
        summary.focus();
      });
      menu.addEventListener('keydown', (event) => {
        if (event.key === 'Escape') {
          menu.open = false;
          summary.focus();
        }
      });
      const discard = document.createElement('button');
      discard.textContent = 'Discard scan';
      discard.addEventListener('click', () => {
        menu.open = false;
        summary.focus();
        void runHeldScannerAction('clear', [scan]);
      });
      options.append(show, discard);
      menu.append(summary, options);
      row.append(checkbox, label, menu, barcode);
      hasCatalogueMiss =
        appendHeldCatalogueNotice(row, scan, parsed) || hasCatalogueMiss;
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
          link.textContent = 'Draft email to VaxLink support';
          notice.append(link);
          row.append(notice);
        }
      }
      list.append(row);
    }
    document.getElementById('heldScannerScanCount').textContent =
      `Scans to review (${result.scans.length})${hasCatalogueMiss ? ' · Catalogue lot missing' : ''}`;
    for (const key of selectedHeldScans)
      if (!heldScans.has(key)) selectedHeldScans.delete(key);
    updateHeldScannerControls();
  } catch (error) {
    writeOutput(escapeHtml(error.message), 'error');
  }
}

function appendHeldCatalogueNotice(row, scan, parsed) {
  const report = globalThis.VaxLinkNvcLotReport;
  const data = report.heldCatalogueMiss(scan, parsed);
  if (!report.showCatalogueMiss(data)) return;
  const notice = document.createElement('div');
  notice.className = 'inventory-lot-report';
  const title = document.createElement('span');
  title.textContent = report.catalogueMissLabel(data);
  notice.append(title);
  const draft = report.makeDraft(data);
  if (draft) {
    const link = document.createElement('a');
    link.href = draft;
    link.textContent = 'Draft catalogue report';
    notice.append(link);
  }
  const dismiss = document.createElement('button');
  dismiss.type = 'button';
  dismiss.textContent = 'Dismiss';
  dismiss.setAttribute(
    'aria-label',
    `Dismiss catalogue notice for lot ${data.lot}`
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
      dismiss.textContent = 'Retry dismissal';
      dismiss.disabled = false;
    }
  });
  notice.append(dismiss);
  row.append(notice);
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

function bindHeldScannerActions() {
  const selectAll = document.getElementById('selectHeldScans');
  if (!selectAll) return;
  selectAll.addEventListener('change', () => {
    selectedHeldScans.clear();
    if (selectAll.checked)
      for (const key of heldScans.keys()) selectedHeldScans.add(key);
    for (const checkbox of document.querySelectorAll(
      '#heldScannerScanList input[type="checkbox"]'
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

function confirmHeldScannerAction(operation, count) {
  const dialog = document.getElementById('heldScannerDialog');
  const clear = operation === 'clear';
  const scans = `${count} ${count === 1 ? 'scan' : 'scans'}`;
  document.getElementById('heldScannerDialogTitle').textContent = clear
    ? `Clear ${scans}?`
    : `Move ${scans} to a tray?`;
  document.getElementById('heldScannerDialogMessage').textContent = clear
    ? 'VaxLink will remove these scans from the review list.'
    : 'Check the original chart first if a scan may have filled it. Expired vaccines moved to Immunization are for reference only.';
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
    const choice = confirm
      ? await confirmHeldScannerAction(operation, scans.length)
      : '';
    if (confirm && (!choice || choice === 'cancel')) return;
    updateHeldScannerControls();
    notice.textContent = '';
    const result = await sendRuntimeMessage({
      action: 'actOnHeldScannerScans',
      operation,
      scans,
      destination: operation === 'move' ? choice : undefined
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
        const tray = choice === 'inventory' ? 'Inventory' : 'Immunization';
        const remaining = scans.length - count;
        message = count ? `Moved ${quantity} to ${tray}. ` : '';
        if (remaining) {
          const identifiers =
            choice === 'inventory'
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
