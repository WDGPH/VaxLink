// ---------------------------------------------------------------------------
// In-page toast notifications
// ---------------------------------------------------------------------------

const toastCloseButton =
  '<button class="vl-toast-close" type="button" data-vl-toast-close aria-label="Dismiss notification">×</button>';

let toastHost = null;
let toastRoot = null;
// Keep persistent warnings visible while routine feedback comes and goes.
let toastWarningSlot = null;
let toastCaptureWarningSlot = null;
let captureWarningRead = 0;
let toastRepeatedAgentSlot = null;
let toastCarrySlot = null;
let toastRoutineSlot = null;
let toastReviewSlot = null;
let toastTrayReceiptSlot = null;
let toastFundingSlot = null;
let toastSkippedDoseSlot = null;
let toastInventorySlot = null;
let inventoryModeNoticeChart;
let toastPanoramaTabSlot = null;
let toastCatalogueSlot = null;
let toastDoseRecoverySlot = null;
let toastDuplicateLotSlot = null;
let toastResumeInterruptedSlot = null;
let toastWaitingGridSlot = null;
let detailLotNoticeObserver = null;

function observeToastActivity(root) {
  if (!chartActivity || typeof MutationObserver !== 'function') return;
  const noticeType = globalThis.VaxLinkRecentActivity.noticeType;
  const visible = new Map();
  const observer = new MutationObserver(() => {
    const changes = [];
    // A render can replace the node without changing the visible notice type.
    for (const slot of root.children) {
      const previous = visible.get(slot) ?? null;
      const element = slot.firstElementChild;
      const type = element?.getAttribute('data-vl-notice');
      const notice =
        !slot.hidden &&
        !element?.hidden &&
        element?.classList.contains('show') &&
        noticeType(type)
          ? type
          : null;
      if (notice === previous) continue;
      visible.set(slot, notice);
      changes.push({ notice, previous });
    }
    if (!changes.length || !chartActivity.isRecording()) return;
    const inventory = activeWorkflowMode === 'inventory';
    let stage = 'none';
    if (!inventory) {
      if (getPanoramaMultiStepIndicatorKey({ visibleOnly: true }))
        stage = 'detail';
      else if (isPanoramaMultipleImmunizationGridPage({ visibleOnly: true }))
        stage = 'grid';
    }
    const mode = inventory
      ? 'inventory'
      : stage === 'none'
        ? 'single'
        : 'multiple';
    const trace = chartActivity.begin(mode, stage);
    for (const change of changes)
      chartActivity.record(trace, 'notice_change', change);
  });
  observer.observe(root, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['class', 'hidden', 'data-vl-notice']
  });
}

function ensureToastHost() {
  if (toastHost && document.body.contains(toastHost)) return toastRoot;
  toastHost = document.createElement('div');
  toastHost.id = 'vaxlink-toast-host';
  const shadow = toastHost.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .vl-toast-stack {
      position: fixed;
      top: 12px;
      right: 12px;
      z-index: 2147483647;
      display: flex;
      flex-direction: column;
      width: min(392px, calc(100vw - 24px));
      gap: 8px;
      pointer-events: none;
    }
    .vl-toast {
      position: relative;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 13px;
      line-height: 1.4;
      padding: 10px 40px 10px 16px;
      border-radius: 8px;
      color: #fff;
      box-sizing: border-box;
      width: 100%;
      overflow-wrap: anywhere;
      box-shadow: 0 4px 14px rgba(0,0,0,.25);
      opacity: 0;
      transform: translateY(-8px);
      transition: opacity .2s, transform .2s;
      pointer-events: none;
    }
    .vl-toast-stack > :empty { display: none; }
    .vl-toast.show {
      opacity: 1;
      transform: translateY(0);
    }
    .vl-toast.valid   { background: #047857; }
    .vl-toast.expiring, .vl-toast.duplicate-lot { background: #b45309; }
    .vl-toast.expired  { background: #b91c1c; }
    .vl-toast.info     { background: #0e6575; }
    .vl-toast.duplicate { background: #52525b; }
    .vl-toast.persistent { pointer-events: auto; }
    .vl-toast-close {
      position: absolute;
      top: 6px;
      right: 6px;
      display: grid;
      place-items: center;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 5px;
      background: transparent;
      color: #fff;
      font: inherit;
      font-size: 20px;
      line-height: 1;
      cursor: pointer;
      pointer-events: none;
    }
    .vl-toast.show .vl-toast-close { pointer-events: auto; }
    .vl-toast-countdown {
      float: right;
      margin: 0 -3px 2px 12px;
      font-size: 12px;
      line-height: 17px;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }
    .vl-toast-undo .vl-toast-countdown {
      order: 1;
      margin: 0;
      opacity: .9;
    }
    .vl-toast-close:hover:not(:disabled) { background: rgba(0,0,0,.25); }
    .vl-toast-close:focus-visible { outline: 2px solid #fff; outline-offset: -2px; }
    .vl-toast-close:disabled { opacity: .65; cursor: default; }
    .vl-toast-title { font-weight: 600; margin-bottom: 2px; }
    .vl-toast-detail { opacity: .9; font-size: 12px; }
    .vl-toast-undo {
      display: grid;
      grid-template-columns: auto 1fr;
      align-items: center;
      gap: 6px 12px;
    }
    .vl-toast-undo .vl-toast-detail { grid-column: 1 / -1; }
    .vl-toast-undo .vl-toast-action {
      justify-self: start;
      white-space: nowrap;
    }
    .vl-repeated-lot { margin-top: 8px; }
    .vl-repeated-lot .vl-toast-actions { margin-top: 4px; }
    .vl-toast-actions {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
      margin-top: 10px;
    }
    .vl-toast-action {
      padding: 5px 10px;
      border: 1px solid rgba(255,255,255,.65);
      border-radius: 6px;
      background: rgba(255,255,255,.14);
      color: #fff;
      font: inherit;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .vl-toast-action:hover { background: rgba(255,255,255,.22); }
    ${lockedTrayReviewStyles}
    .vl-toast-report { pointer-events: auto; display: inline-block; margin-top: 6px; color: #fff; }
    .vl-toast-action.secondary {
      background: rgba(0,0,0,.22);
      border-color: rgba(255,255,255,.35);
    }
  `;
  shadow.appendChild(style);
  toastRoot = document.createElement('div');
  toastRoot.className = 'vl-toast-stack';
  const appendSlot = () => toastRoot.appendChild(document.createElement('div'));
  toastInventorySlot = appendSlot();
  toastWarningSlot = appendSlot();
  toastCaptureWarningSlot = appendSlot();
  toastPanoramaTabSlot = appendSlot();
  toastResumeInterruptedSlot = appendSlot();
  toastWaitingGridSlot = appendSlot();
  toastRepeatedAgentSlot = appendSlot();
  toastSkippedDoseSlot = appendSlot();
  toastCarrySlot = appendSlot();
  toastCatalogueSlot = appendSlot();
  toastDoseRecoverySlot = appendSlot();
  toastDuplicateLotSlot = appendSlot();
  toastFundingSlot = appendSlot();
  toastReviewSlot = appendSlot();
  toastTrayReceiptSlot = appendSlot();
  toastRoutineSlot = appendSlot();
  shadow.appendChild(toastRoot);
  document.body.appendChild(toastHost);
  observeToastActivity(toastRoot);
  return toastRoot;
}

function watchScannerCaptureWarning() {
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && 'vaxlink_scanner_capture_error_v1' in changes)
      void refreshScannerCaptureWarning();
  });
  for (const type of ['focus', 'blur', 'pageshow', 'pagehide'])
    window.addEventListener(type, () => void refreshScannerCaptureWarning());
  document.addEventListener(
    'visibilitychange',
    () => void refreshScannerCaptureWarning()
  );
  window.navigation?.addEventListener(
    'currententrychange',
    () => void refreshScannerCaptureWarning()
  );
  void refreshScannerCaptureWarning();
}

function canShowScannerCaptureWarning() {
  return document.body && isHandsFreeSupportedPage() && isPanoramaChartActive();
}

async function refreshScannerCaptureWarning() {
  const read = ++captureWarningRead;
  if (!canShowScannerCaptureWarning()) {
    toastCaptureWarningSlot?.replaceChildren();
    return;
  }
  let reply;
  try {
    reply = await chrome.runtime.sendMessage({
      action: 'getScannerCaptureWarning'
    });
  } catch (_) {
    return;
  }
  if (
    read !== captureWarningRead ||
    !reply?.success ||
    !canShowScannerCaptureWarning()
  )
    return;
  if (!reply.warningId) {
    toastCaptureWarningSlot?.replaceChildren();
    return;
  }
  const warningId = reply.warningId;
  ensureToastHost();
  if (
    toastCaptureWarningSlot.firstElementChild?.dataset.warningId === warningId
  )
    return;
  toastCaptureWarningSlot.innerHTML = `<div class="vl-toast expired persistent show" role="alert" data-vl-notice="capture_unconfirmed" data-warning-id="${escapeToastHtml(warningId)}">
    <div class="vl-toast-title">Scan unconfirmed</div>
    <div class="vl-toast-detail">Check the chart and Recent Scans before scanning again.</div>
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastCaptureWarningSlot, async ({ currentTarget: button }) => {
    if (!canShowScannerCaptureWarning() || button.disabled) return;
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage({
        action: 'acknowledgeScannerCaptureError',
        warningId
      });
      if (!result?.success)
        throw new Error('Could not acknowledge the warning');
      await refreshScannerCaptureWarning();
    } catch (_) {
      button.setAttribute('aria-label', 'Retry dismissal');
      button.title = 'Retry dismissal';
    } finally {
      button.disabled = false;
    }
  });
}

function showWaitingGridScans({ count, total }, resume) {
  ensureToastHost();
  const slot = toastWaitingGridSlot;
  const waiting = total === 1 ? '1 scan is' : `${total} scans are`;
  const action =
    count < total
      ? `Resume ${count} of ${total}`
      : `Resume ${count} ${count === 1 ? 'scan' : 'scans'}`;
  slot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="grid_resume_waiting">
    <div role="status">${waiting} waiting for this grid. Confirm the client on the open chart before resuming.</div>
    <div class="vl-toast-actions">
      ${count ? `<button type="button" class="vl-toast-action" data-resume-grid>${action}</button>` : ''}
      <button type="button" class="vl-toast-action secondary" data-review-grid-tray>Review tray</button>
    </div>
  </div>`;
  const button = slot.querySelector('[data-resume-grid]');
  if (button)
    button.onclick = (event) => {
      if (event.isTrusted) resume();
    };
  const review = slot.querySelector('[data-review-grid-tray]');
  if (review)
    review.onclick = (event) => {
      if (event.isTrusted && isPanoramaChartActive()) setHudHidden(false);
    };
}

function showLockedScanResumeInterruption(row) {
  ensureToastHost();
  toastResumeInterruptedSlot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="locked_resume_interrupted">
    <div role="status">${row ? `Check the Agent and Date on row ${row}. Check the Immunization tray before continuing.` : 'Check this chart and the Immunization tray before continuing.'}</div>
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastResumeInterruptedSlot, () =>
    toastResumeInterruptedSlot.replaceChildren()
  );
}

const CHART_HELD_SCAN_KEY = 'vaxlink_pending_scan_inbox_v1';
let chartCatalogueNotice;
let chartCatalogueObserver;

function clearChartCatalogueNotice() {
  chartCatalogueObserver?.disconnect();
  chartCatalogueObserver = null;
  chartCatalogueNotice = null;
  toastCatalogueSlot?.replaceChildren();
}

function clearStaleChartCatalogueNotice() {
  if (!chartCatalogueNotice) return;
  const { context, explicit } = chartCatalogueNotice;
  if (
    !matchesScannerDeliveryContext(context) ||
    (!explicit && !isPanoramaChartActive())
  )
    clearChartCatalogueNotice();
}

function updateChartCatalogueNotice(changes) {
  if (!chartCatalogueNotice) return;
  const { storageKey, id } = chartCatalogueNotice;
  const change = changes[storageKey];
  if (!change) return;
  const held = storageKey === CHART_HELD_SCAN_KEY;
  const row = (change.newValue || []).find(
    (candidate) => (held ? candidate?.captureId : candidate?.id) === id
  );
  if (row && !row.catalogue_notice_dismissed) return;
  clearChartCatalogueNotice();
}

function showChartCatalogueNotice(
  data,
  id,
  { held = false, explicitOwner, barcode } = {}
) {
  const report = globalThis.VaxLinkNvcLotReport;
  if (!barcode && data?.nvc_product_status === 'unidentified')
    barcode = globalThis.VaxLinkGS1Parser.readBarcodeInput(data.raw_barcode);
  const productDraft = report.makeProductSupportDraft(data, barcode);
  if (!productDraft && !report.showCatalogueMiss(data)) return false;
  ensureToastHost();
  clearChartCatalogueNotice();
  chartCatalogueNotice = {
    id,
    storageKey: held ? CHART_HELD_SCAN_KEY : MULTIPLE_INJECT_QUEUE_KEY,
    context: explicitOwner || scannerDeliveryContext,
    explicit: !!explicitOwner
  };
  const guidance = globalThis.VaxLinkExpiryDate.blocksChartUse(data)
    ? 'Saved for reference only.'
    : !productDraft && getPanoramaAgentCandidates(data).length
      ? 'Verify the vaccine and check the Agent in Panorama.'
      : 'Verify the vaccine on the package and enter it manually in Panorama.';
  const title = productDraft
    ? 'VaxLink could not identify this product'
    : report.catalogueMissLabel(data);
  const lot = data.lot ? `Lot ${escapeToastHtml(data.lot)}. ` : '';
  const link = productDraft
    ? `<a class="vl-toast-action vl-toast-report" href="${escapeToastHtml(productDraft)}">Contact VaxLink support</a>`
    : getLotReportMarkup(data);
  toastCatalogueSlot.innerHTML = `<div class="vl-toast info persistent show" role="status" data-vl-notice="${productDraft ? 'product_support' : 'catalogue_miss'}">
    <div class="vl-toast-title">${title}</div>
    <div class="vl-toast-detail">${lot}${guidance}</div>
    ${link}
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastCatalogueSlot, (event) =>
    dismissChartCatalogueNotice(id, event.currentTarget, held)
  );
  if (typeof MutationObserver === 'function') {
    chartCatalogueObserver = new MutationObserver(
      clearStaleChartCatalogueNotice
    );
    chartCatalogueObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'hidden', 'style']
    });
  }
  return true;
}

async function dismissChartCatalogueNotice(id, button, held = false) {
  button.disabled = true;
  try {
    if (held) {
      const reply = await chrome.runtime.sendMessage({
        action: 'dismissHeldCatalogueNotice',
        id
      });
      if (!reply?.success) throw new Error('Notice dismissal failed');
    } else {
      await mutateQueueViaBackground(
        MULTIPLE_INJECT_QUEUE_KEY,
        'dismiss_catalogue_notice',
        { id }
      );
    }
    const storageKey = held ? CHART_HELD_SCAN_KEY : MULTIPLE_INJECT_QUEUE_KEY;
    if (
      chartCatalogueNotice?.id === id &&
      chartCatalogueNotice.storageKey === storageKey
    )
      clearChartCatalogueNotice();
  } catch (_) {
    button.setAttribute('aria-label', 'Retry dismissal');
    button.title = 'Retry dismissal';
  } finally {
    button.disabled = false;
  }
}

function updateInventoryModeNotice() {
  const chart =
    activeWorkflowMode === 'inventory' &&
    document.body &&
    isHandsFreeSupportedPage()
      ? location.pathname + location.search
      : undefined;
  if (chart === inventoryModeNoticeChart) return;
  inventoryModeNoticeChart = chart;
  if (!chart) {
    toastInventorySlot?.replaceChildren();
    return;
  }
  ensureToastHost();
  toastInventorySlot.innerHTML = `<div class="vl-toast info show" role="status" data-vl-notice="inventory_mode">
    <div class="vl-toast-title">Inventory mode</div>
    <div class="vl-toast-detail">Scans go to Inventory. Select Immunization in VaxLink to fill a chart.</div>
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastInventorySlot, () =>
    toastInventorySlot.replaceChildren()
  );
}

async function handleUnusedSkippedDose(
  record,
  canRemove,
  releaseToken,
  overviewCurrent,
  { quiet = false, scannerRoute, archiveSource, gridRow } = {}
) {
  const url = location.href;
  const form = getPanoramaAutofillForm();
  const currentChart = () =>
    isPanoramaChartActive() &&
    activeWorkflowMode === 'immunization' &&
    location.href === url &&
    (overviewCurrent
      ? overviewCurrent()
      : form?.isConnected && form === getPanoramaAutofillForm());
  if (!isHandsFreeSupportedPage() || !currentChart()) return;
  if (!quiet) ensureToastHost();
  const slot = toastSkippedDoseSlot;
  const notice = quiet ? null : document.createElement('div');
  if (notice) slot.replaceChildren(notice);
  const currentNotice = () =>
    notice && notice === slot.firstElementChild && currentChart();
  const show = (type, title, detail = '', undo = false) => {
    if (!currentNotice()) return;
    const level = type === 'tray_unconfirmed' ? 'critical' : 'review';
    const duration = VaxLinkWorkflow.noticeDuration(level, autofillSettings);
    if (duration === 'off') {
      stopNoticeCountdown(slot);
      notice.remove();
      return;
    }
    notice.className = `vl-toast info persistent show${undo ? ' vl-toast-undo' : ''}`;
    notice.setAttribute('role', 'status');
    notice.setAttribute('data-vl-notice', type);
    notice.innerHTML = undo
      ? `<span class="vl-toast-detail">${title}${detail ? ` · ${detail}` : ''}</span>
        <button class="vl-toast-action" type="button" data-vl-undo-removal aria-label="Undo previous tray removal">Undo</button>
        ${toastCloseButton}`
      : `<div class="vl-toast-title">${title}</div>
      ${detail ? `<div class="vl-toast-detail">${detail}</div>` : ''}
      ${toastCloseButton}
      `;
    bindScanNotice(slot, duration, () => notice.remove());
  };
  const { id, lot, dose_tracking: tracking } = record;
  if (
    !canRemove ||
    !releaseToken ||
    tracking !== 'single_use' ||
    typeof lot !== 'string' ||
    !lot.trim()
  ) {
    show(
      'scan_kept',
      'Dose kept in the Immunization tray',
      'Review the tray if you need to adjust the count.'
    );
    return;
  }
  if (
    scannerRoute &&
    !(await ensureSkippedDoseWorkerSupport(scannerRoute, currentNotice))
  )
    return false;

  const showUnconfirmed = () =>
    show(
      'tray_unconfirmed',
      'Tray change unconfirmed',
      'Check the Immunization tray and Recent Scans.'
    );
  try {
    await mutateQueueViaBackground(
      MULTIPLE_INJECT_QUEUE_KEY,
      'remove_skipped_dose',
      { id, expectedSingleUseLot: lot, releaseToken },
      archiveSource
    );
    if (!quiet)
      show(
        'scan_removed',
        gridRow
          ? `Previous removal · Row ${gridRow}`
          : 'Unused scan removed from tray',
        `Lot ${escapeToastHtml(lot)}`,
        true
      );
    notice
      ?.querySelector('[data-vl-undo-removal]')
      ?.addEventListener('click', async (event) => {
        if (
          !event.isTrusted ||
          event.currentTarget.disabled ||
          !currentNotice()
        )
          return;
        event.currentTarget.disabled = true;
        try {
          await mutateQueueViaBackground(
            MULTIPLE_INJECT_QUEUE_KEY,
            'restore_skipped_dose',
            { id }
          );
          if (notice === slot.firstElementChild) {
            stopNoticeCountdown(slot);
            notice.remove();
          }
        } catch (_) {
          showUnconfirmed();
        }
      });
    return true;
  } catch (_) {
    showUnconfirmed();
  }
}
