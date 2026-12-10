function showVaxlinkToast(data) {
  if (!isHandsFreeSupportedPage()) return;
  ensureToastHost();

  if (data._carryScanOrder) {
    clearPreviousDetailLotNotice();
    toastCarrySlot.innerHTML = `<div class="vl-toast info show" role="status" data-vl-notice="scan_order">
      <div class="vl-toast-title">Using scan order</div>
      <div class="vl-toast-detail">These doses have the same Agent and date.</div>
      ${toastCloseButton}
    </div>`;
    bindToastClose(toastCarrySlot);
    return;
  }

  if (data._entryWarning) return showEntryWarningToast(data);
  if (showScanStatusToast(data)) return;
  if (data._fillFeedback) return showAutofillReviewToast(data);
  if (data._fundingChoiceRequired) return showFundingChoiceToast(data);
  showScanReceiptToast(data);
}

const noticeCountdowns = new Map();

function stopNoticeCountdown(slot) {
  const countdown = noticeCountdowns.get(slot);
  if (!countdown) return;
  clearTimeout(countdown.timer);
  noticeCountdowns.delete(slot);
}

function updateNoticeCountdown(slot, countdown) {
  if (noticeCountdowns.get(slot) !== countdown) return;
  const { notice, label, dismiss } = countdown;
  if (!notice.isConnected || slot.firstElementChild !== notice)
    return stopNoticeCountdown(slot);

  clearTimeout(countdown.timer);
  const now = performance.now();
  if (countdown.started !== null)
    countdown.remaining -= now - countdown.started;
  const active = isPanoramaChartActive();
  countdown.started = active ? now : null;
  if (active && countdown.remaining <= 0) {
    stopNoticeCountdown(slot);
    dismiss();
    return;
  }
  const seconds = Math.max(1, Math.ceil(countdown.remaining / 1000));
  label.textContent = active ? `Closes in ${seconds}s` : `Paused · ${seconds}s`;
  if (active)
    countdown.timer = setTimeout(
      () => updateNoticeCountdown(slot, countdown),
      countdown.remaining - (seconds - 1) * 1000
    );
}

function refreshNoticeCountdowns() {
  for (const [slot, countdown] of noticeCountdowns)
    updateNoticeCountdown(slot, countdown);
}

function bindScanNotice(slot, duration, dismiss = () => dismissToast(slot)) {
  stopNoticeCountdown(slot);
  bindToastClose(slot, () => {
    stopNoticeCountdown(slot);
    dismiss();
  });
  const notice = slot.firstElementChild;
  if (!notice || !duration) return;
  const label = document.createElement('span');
  label.className = 'vl-toast-countdown';
  label.setAttribute('role', 'timer');
  label.setAttribute('aria-live', 'off');
  notice.prepend(label);
  const countdown = {
    notice,
    label,
    dismiss,
    remaining: duration * 1000,
    started: null
  };
  noticeCountdowns.set(slot, countdown);
  updateNoticeCountdown(slot, countdown);
}

function showScanNotice(
  html,
  level = 'routine',
  slot = level === 'review'
    ? toastReviewSlot
    : level === 'critical'
      ? toastWarningSlot
      : toastRoutineSlot
) {
  const duration = VaxLinkWorkflow.noticeDuration(
    level || 'routine',
    autofillSettings
  );
  if (duration === 'off') {
    stopNoticeCountdown(slot);
    slot.replaceChildren();
    return false;
  }
  slot.innerHTML = html;
  bindScanNotice(slot, level && duration);
  return true;
}

function showScanStatusToast(data) {
  if (data._fillProgress) {
    const message =
      data._fillProgress === 'checking_details'
        ? 'Checking vaccine details…'
        : 'Looking for the lot in Panorama…';
    showScanNotice(
      `<div class="vl-toast info show" role="status" data-vl-fill-progress data-vl-notice="fill_progress">
        <div class="vl-toast-title">${message}</div>
        ${toastCloseButton}
      </div>`,
      null
    );
    return true;
  }

  if (data._barcodeFeedback) {
    const { title, detail } = globalThis.VaxLinkScanData.barcodeHelp(
      data._barcodeFeedback,
      data._barcodeReason
    );
    showScanNotice(
      `<div class="vl-toast info show" role="status" data-vl-notice="barcode_feedback">
        <div class="vl-toast-title">${title}</div>
        <div class="vl-toast-detail">${detail}</div>
        ${toastCloseButton}
      </div>`,
      'review'
    );
    return true;
  }

  if (data._gridAdded) {
    showScanNotice(
      `<div class="vl-toast info show" role="status" data-grid-added data-vl-notice="grid_added">
        <div class="vl-toast-title">Added to the grid</div>
        ${expiryExtensionMarkup(globalThis.VaxLinkScanData.expiryExtensionNotice(data))}
        <div class="vl-toast-detail">Select Enter Details to continue.</div>
        ${toastCloseButton}
      </div>`
    );
    return true;
  }
  if (data._commandMode) {
    const modeLabels = {
      immunization: 'Immunization',
      inventory: 'Inventory'
    };
    const sourceDetail =
      data._commandSource === 'hud'
        ? 'Switched from VaxLink HUD'
        : 'Switched via scanner command';
    showScanNotice(
      `<div class="vl-toast info show" data-vl-notice="mode_changed">
      <div class="vl-toast-title">Mode: ${modeLabels[data._commandMode] || data._commandMode}</div>
      <div class="vl-toast-detail">${sourceDetail}</div>
        ${toastCloseButton}
    </div>`
    );
    return true;
  }
  return false;
}

function showScanReceiptToast(data) {
  const label = data.tradename || data.generic_name || data.name || 'Vaccine';
  const lot = data.lot || '';
  const gridDetail = data._vaxlinkOwner?.gridDetail;
  const { date: expiry, flag: currentFlag } =
    VaxLinkExpiryDate.getVaccineExpiryStatus(data);
  const flag =
    (data.expiry_flag === 'expired' && 'expired') ||
    (expiry && currentFlag) ||
    data.expiry_flag ||
    currentFlag;
  const showExpiring =
    flag === 'expiring_soon' && gridDetail?.scanNotice !== 'expiring';
  const isExpired = flag === 'expired';
  const extension =
    (!gridDetail || isExpired) &&
    (data._expiryExtensionNotice ||
      globalThis.VaxLinkScanData.expiryExtensionNotice(data));
  const expiredBarcodeWithExtension =
    isExpired &&
    extension &&
    VaxLinkExpiryDate.getExpiryStatus(data.barcode_expiry).flag === 'expired';

  const expiryDate = VaxLinkExpiryDate.formatExpiryDate(expiry);
  let expiryText = '';
  if (expiredBarcodeWithExtension) {
    expiryText = `Barcode expiry ${VaxLinkExpiryDate.formatExpiryDate(data.barcode_expiry)}`;
  } else if (!expiryDate) {
    expiryText = 'Expiry · Unknown';
  } else if (flag !== 'expiring_soon' || showExpiring) {
    const flagLabels = {
      valid: 'Valid',
      expiring_soon: 'Expiring soon',
      expired: 'Expired'
    };
    const evidence =
      !extension && globalThis.VaxLinkScanData.conflictingExpiryDates(data);
    expiryText = `${flagLabels[flag] || 'Unknown'} (${evidence || `exp ${expiryDate}`})`;
  }
  const detail = [lot ? `Lot ${lot}` : '', expiryText]
    .filter(Boolean)
    .join(' \u2014 ');

  if (data._duplicateIgnored) {
    showScanNotice(
      `<div class="vl-toast duplicate show" data-vl-notice="duplicate_scan">
      <div class="vl-toast-title">Duplicate scan ignored</div>
      <div class="vl-toast-detail">${escapeToastHtml(label)} is already in the tray</div>
      ${detail ? `<div class="vl-toast-detail">${escapeToastHtml(detail)}</div>` : ''}
      ${toastCloseButton}
    </div>`
    );
    return;
  }

  const cssClass =
    flag === 'expired' ? 'expired' : showExpiring ? 'expiring' : 'valid';
  if (gridDetail && !data.lookup_error && !showExpiring && !isExpired) return;
  const blockedDetail = data.reference_only
    ? 'Saved for reference only.'
    : expiredBarcodeWithExtension
      ? 'The barcode expiry has passed. Autofill stopped. Verify the applicable expiry before using this lot.'
      : extension
        ? 'Autofill stopped. Check the recorded expiry before using this lot.'
        : 'Autofill stopped. Use an in-date vaccine.';
  const expiredTitle = expiredBarcodeWithExtension
    ? 'Expired barcode date'
    : extension
      ? 'Chart entry blocked'
      : 'Expired vaccine';
  const queuedNote = data._queuedCount
    ? `<div class="vl-toast-detail">Added to tray (${Number(data._queuedCount)} saved)</div>`
    : '';

  const notice = isExpired
    ? 'expired'
    : showExpiring
      ? 'expiring'
      : 'scan_feedback';
  const toastHtml = `<div class="vl-toast ${cssClass}${isExpired ? ' persistent' : ''} show" data-vl-notice="${notice}">
    <div class="vl-toast-title">${isExpired ? expiredTitle : escapeToastHtml(label)}</div>
    ${data._chartUseBlocked ? `<div class="vl-toast-detail">${blockedDetail}</div>` : ''}
    ${isExpired ? `<div class="vl-toast-detail">${escapeToastHtml(label)}</div>` : ''}
    ${detail ? `<div class="vl-toast-detail">${escapeToastHtml(detail)}</div>` : ''}
    ${expiryExtensionMarkup(extension)}
    ${queuedNote}
    ${isPanoramaSingleFill(data) && data._vaxlinkOwner.detailOutcome === 'verified' ? '<div class="vl-toast-detail">Autofill complete. Review and save in Panorama.</div>' : ''}
    ${data.lookup_error && data.lookup_error_category !== 'not_found' ? `<div class="vl-toast-detail">${escapeToastHtml(data.lookup_error)}. Vaccine details are incomplete; verify the chart.</div>` : ''}
    ${toastCloseButton}
  </div>`;

  const severity = isExpired
    ? 'critical'
    : showExpiring || data.lookup_error
      ? 'review'
      : 'routine';
  const shown = showScanNotice(toastHtml, severity);
  if (shown && (isExpired || showExpiring))
    logAnalyticsEvent('expiry_notice_shown', {
      workflow: data._vaxlinkQueueContext?.workflow || activeWorkflowMode
    });
  if (isExpired && !data._scannerResultSound) playAudioCue('expiry_warning');
}

function showGridScanNotice(data, rowNumber) {
  const { flag, daysRemaining, date } =
    VaxLinkExpiryDate.getVaccineExpiryStatus(data);
  const extension = globalThis.VaxLinkScanData.expiryExtensionNotice(data);
  if (flag !== 'expiring_soon') {
    if (!extension) return '';
    showVaxlinkToast({ ...data, _gridAdded: true });
    return 'expiry_update';
  }
  const title =
    daysRemaining === 0
      ? 'Expires today'
      : `Expires in ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'}`;
  const detail = [
    data.tradename || data.generic_name || data.name,
    data.lot && `Lot ${data.lot}`,
    `Row ${rowNumber}`,
    `Expiry ${VaxLinkExpiryDate.formatExpiryDate(date)}`
  ]
    .filter(Boolean)
    .join(' \u00b7 ');
  ensureToastHost();
  const shown = showScanNotice(
    `<div class="vl-toast expiring show" role="status" data-vl-notice="expiring">
    <div class="vl-toast-title">${title}</div>
    <div class="vl-toast-detail">${escapeToastHtml(detail)}</div>
    ${expiryExtensionMarkup(extension)}
    ${toastCloseButton}
  </div>`,
    'review'
  );
  if (shown) logAnalyticsEvent('expiry_notice_shown', { workflow: 'multiple' });
  return 'expiring';
}

function expiryExtensionMarkup(notice) {
  return notice
    ? `<div class="vl-toast-detail">${escapeToastHtml(notice)}</div>`
    : '';
}

function showAgentMappingRequest(data, rawBarcode, locationMessage) {
  if (data.nvc_product_status !== 'resolved') return '';
  const draft = globalThis.VaxLinkNvcLotReport.makeAgentMappingDraft(
    data,
    globalThis.VaxLinkGS1Parser.readBarcodeInput(rawBarcode)
  );
  if (!draft) return '';
  const title = `No Panorama Agent mapping for ${data.tradename || data.generic_name}`;
  ensureToastHost();
  toastWarningSlot.innerHTML = `<div class="vl-toast info persistent show" role="alert" data-vl-notice="entry_warning">
    <div class="vl-toast-title">${escapeToastHtml(title)}</div>
    <div class="vl-toast-detail">${escapeToastHtml(locationMessage)} Ask VaxLink support to add the mapping.</div>
    <a class="vl-toast-action vl-toast-report" href="${escapeToastHtml(draft)}">Email VaxLink support</a>
    ${toastCloseButton}
  </div>`;
  bindScanNotice(
    toastWarningSlot,
    VaxLinkWorkflow.noticeDuration('critical', autofillSettings)
  );
  return title;
}

function warnAboutUnconfirmedSingleScan(data) {
  if (!isPanoramaSingleFill(data) || !isPanoramaAutofillCurrent(data)) return;
  showVaxlinkToast({
    _entryWarning:
      'VaxLink could not confirm this scan. Review the open form in Panorama and check Recent Scans before scanning again.'
  });
}

function showEntryWarningToast(data) {
  const slot = data._carrySupport ? toastCarrySlot : toastWarningSlot;
  const render = ({ clearLot, retryLot, deleteDetail } = {}) => {
    slot.innerHTML = `<div class="vl-toast ${data._carrySupport ? 'info' : 'expired'} persistent show" role="alert" data-vl-notice="${data._detailLotProblem ? 'detail_lot' : data._carrySupport ? 'carry_warning' : 'entry_warning'}"${data._detailLotProblem ? ' data-vl-lot-miss' : ''}>
      <div class="vl-toast-detail">${escapeToastHtml(data._entryWarning)}</div>
      ${
        clearLot || deleteDetail || data._carrySupport
          ? `<div class="vl-toast-actions">
        ${clearLot ? `<button class="vl-toast-action" type="button" data-clear-carry-lot>${retryLot ? 'Clear Lot and retry' : 'Clear Lot'}</button>` : ''}
        ${deleteDetail ? detailDeleteButton : ''}
        ${data._carrySupport ? '<button class="vl-toast-action" type="button" data-carry-support>Report an autofill issue</button>' : ''}
      </div>`
          : ''
      }
      ${toastCloseButton}
    </div>`;
    attachDetailDelete(slot, deleteDetail);
    if (data._detailLotProblem)
      bindToastClose(slot, clearPreviousDetailLotNotice);
    else if (data._carrySupport) bindToastClose(slot, clearCarryProblem);
    else
      bindScanNotice(
        slot,
        VaxLinkWorkflow.noticeDuration('critical', autofillSettings)
      );
    slot
      .querySelector('[data-clear-carry-lot]')
      ?.addEventListener('click', async (event) => {
        const button = event.currentTarget;
        if (!event.isTrusted || !slot.contains(button) || button.disabled)
          return;
        button.disabled = true;
        const deletion = slot.querySelector('[data-delete-detail]:enabled');
        if (deletion) deletion.disabled = true;
        try {
          const cleared = await clearLot();
          if (cleared || !slot.contains(button)) return;
        } catch (_) {
          if (!slot.contains(button)) return;
        }
        button.textContent = 'Check the Lot in Panorama';
        if (deletion && slot.contains(deletion)) deletion.disabled = false;
      });
    slot
      .querySelector('[data-carry-support]')
      ?.addEventListener('click', async (event) => {
        if (!event.isTrusted) return;
        const button = event.currentTarget;
        button.disabled = true;
        try {
          const reply = await chrome.runtime.sendMessage({
            action: 'openCarrySupport'
          });
          if (!reply?.success) throw new Error('Could not open support');
          button.textContent = 'Autofill help opened in a new tab';
        } catch (_) {
          button.textContent = 'Open Troubleshooting in VaxLink Settings';
          button.disabled = false;
        }
      });
  };
  if (data._detailLotProblem) {
    showDetailLotNotice(render, data._detailLotActions);
  } else {
    if (data._carrySupport) clearPreviousDetailLotNotice();
    render();
  }
}

function showAutofillReviewToast(data, row) {
  const single = isPanoramaSingleFill(data);
  const { trayDose: dose, writeAttempted } = data._vaxlinkOwner || {};
  const panoramaMiss =
    data._fillFeedback === 'lot_not_matched' ||
    data._fillFeedback === 'funding_exhausted';
  const trainingMiss =
    panoramaMiss && location.hostname === PANORAMA_TRAINING_HOST;
  const catalogueMatched =
    panoramaMiss && globalThis.VaxLinkNvcLotReport.hasCatalogueMatch(data);
  const reportMarkup = catalogueMatched
    ? getLotReportMarkup(data, { trainingMiss, catalogueMatched })
    : '';
  const lotReviewMarkup = getLotReviewMarkup(data);
  let title = 'Autofill needs review';
  let detail = 'Check the Agent and Lot in Panorama.';
  if (panoramaMiss) {
    title = trainingMiss
      ? 'Lot not found in Panorama training'
      : 'Lot not found in Panorama';
    detail = trainingMiss
      ? 'The training lot list may be incomplete.'
      : 'Check the lot and funding in Panorama.';
    if (data._fillFeedback === 'funding_exhausted' && !trainingMiss)
      title = 'Lot not found in either funding category';
  } else if (data._fillFeedback === 'lot_listed') {
    detail = PANORAMA_LISTED_LOT_INSTRUCTION;
  } else if (data._fillFeedback === 'deadline_details') {
    detail = data._reviewFields?.length
      ? `Check the ${new Intl.ListFormat('en').format(data._reviewFields.map((field) => PANORAMA_DETAIL_FIELD_LABELS[field]))} in Panorama.`
      : 'Review the autofilled fields in Panorama.';
  } else if (single && data._productFieldMissing)
    detail = `Check the ${data.lot ? 'Lot' : 'Trade Name'} in Panorama.`;
  const trayReview =
    data._doseNeedsReview || (single && dose?.reserved && writeAttempted);
  const multipleDetailMiss =
    panoramaMiss && (row || data._vaxlinkOwner?.kind === 'multiple_detail');
  const catalogueStatus =
    catalogueMatched && trainingMiss
      ? 'This lot is listed in the vaccine catalogue.'
      : '';
  const markup = (deleteDetail) =>
    `<div class="vl-toast info ${multipleDetailMiss ? 'persistent ' : ''}show" role="status" data-vl-notice="${multipleDetailMiss ? 'detail_lot' : 'autofill_review'}"${multipleDetailMiss ? ' data-vl-lot-miss' : ''}>
        <div class="vl-toast-title">${escapeToastHtml(title)}</div>
        <div class="vl-toast-detail">${escapeToastHtml(detail)}</div>
        ${!data._vaxlinkOwner?.gridDetail ? expiryExtensionMarkup(globalThis.VaxLinkScanData.expiryExtensionNotice(data)) : ''}
        ${multipleDetailMiss && !deleteDetail ? '<div class="vl-toast-detail">To skip this dose and continue, choose Delete in Panorama.</div>' : ''}
        ${data._doseKept ? '<div class="vl-toast-detail">Dose is still in the Immunization tray.</div>' : ''}
        ${single ? '<div class="vl-toast-detail">Finish the open form, then review and save it in Panorama.</div>' : ''}
        ${single && trayReview ? '<div class="vl-toast-detail">VaxLink could not verify whether this tray dose was used. Before reusing it, choose Check original chart in the Immunization tray.</div>' : trayReview ? '<div class="vl-toast-detail">Before reusing this dose, choose Check original chart in the Immunization tray.</div>' : ''}
        ${panoramaMiss && data._lotCleanup === 'cleared' ? '<div class="vl-toast-detail">VaxLink cleared the Lot. Check Vaccine Details.</div>' : lotReviewMarkup}
        ${catalogueStatus ? `<div class="vl-toast-detail">${escapeToastHtml(catalogueStatus)}</div>` : ''}
        ${deleteDetail ? detailDeleteButton : ''}${reportMarkup}
        ${toastCloseButton}
      </div>`;
  if (multipleDetailMiss) {
    const target = row
      ? { row, deleteAllowed: true }
      : { owner: data._vaxlinkOwner };
    showDetailLotNotice(
      ({ deleteDetail }) => {
        toastCarrySlot.innerHTML = markup(deleteDetail);
        attachDetailDelete(toastCarrySlot, deleteDetail);
        bindToastClose(toastCarrySlot, clearPreviousDetailLotNotice);
      },
      { ...target, deleteDetail: createDetailLotDelete(target) }
    );
  } else {
    showScanNotice(markup(), trayReview ? 'critical' : 'review');
  }
}

function showFundingChoiceToast(data) {
  const owner = data._vaxlinkOwner;
  // Reaching the prompt satisfies the deadline for starting this scan.
  // Staff can take time to choose. Recheck the chart before writing.
  owner.startBy = null;
  const workflow = data._vaxlinkQueueContext?.workflow || owner.mode;
  const reason = data._fundingChoiceRequired;
  const options = PANORAMA_FUNDING_CHOICES.filter(
    (choice) => !owner.fundingBucketsChecked.has(choice)
  );
  const title =
    reason === 'other'
      ? 'Try the other funding category'
      : 'Choose vaccine funding';
  const detail =
    reason === 'both'
      ? 'Panorama lists this lot under both funding categories.'
      : reason === 'other'
        ? `VaxLink could not verify this lot as ${getPanoramaFundingLabel(data._fundedRadioChoice)}.`
        : 'Choose the funding category to check in Panorama.';
  const buttons = options
    .map(
      (choice) =>
        `<button class="vl-toast-action" type="button" data-vl-funded-choice="${choice}">${getPanoramaFundingLabel(choice)}</button>`
    )
    .join('');
  toastFundingSlot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="funding">
        <div class="vl-toast-title">${title}</div>
        <div class="vl-toast-detail">${escapeToastHtml(detail)}</div>
        ${!owner.gridDetail ? expiryExtensionMarkup(globalThis.VaxLinkScanData.expiryExtensionNotice(data)) : ''}
        ${getLotReviewMarkup(data)}
        <div class="vl-toast-actions">${buttons}</div>
        ${toastCloseButton}
      </div>`;
  recordChartEvent('funding_prompt', { reason }, { workflow }, owner.activity);
  let answered = false;
  toastFundingSlot
    .querySelectorAll('[data-vl-funded-choice]')
    .forEach((button) => {
      button.addEventListener('click', async () => {
        const funding = button.getAttribute('data-vl-funded-choice');
        if (
          answered ||
          !options.includes(funding) ||
          !isPanoramaAutofillCurrent(data)
        )
          return;
        answered = true;
        toastFundingSlot.innerHTML = '';
        const delivery =
          owner.scannerDelivery ||
          (owner.scannerRoute && { scannerRoute: owner.scannerRoute });
        if (delivery && !(await checkPanoramaScannerRoute(delivery))) {
          chartActivity?.record(owner.activity, 'stop', {
            reason: 'route_unavailable'
          });
          recordDeferredAutofillResult(data, false);
          stopPanoramaFillOwner(owner);
          return;
        }
        if (!isPanoramaAutofillCurrent(data)) return;
        if (blockIneligibleChartUse(data)) {
          recordDeferredAutofillResult(data, false);
          stopPanoramaFillOwner(data._vaxlinkOwner);
          return;
        }
        recordChartEvent(
          'funding_choice',
          { funding },
          { workflow },
          owner.activity
        );
        const { _fundingChoiceRequired, _lotNeedsReview, ...rest } = data;
        const next = { ...rest, _fundedRadioChoice: funding };
        const result = autoFillPanorama(next);
        if (!isAutofillPending(result) && isPanoramaAutofillCurrent(next)) {
          recordDeferredAutofillResult(next, false);
          stopPanoramaFillOwner(next._vaxlinkOwner);
        }
      });
    });
  bindToastClose(toastFundingSlot, () => {
    if (answered) return;
    answered = true;
    dismissToast(toastFundingSlot);
    if (isPanoramaAutofillCurrent(data)) cancelPanoramaAutofill();
  });
}

function getLotReportMarkup(
  data,
  { trainingMiss = false, catalogueMatched = false } = {}
) {
  const reportUrl =
    trainingMiss && catalogueMatched
      ? ''
      : globalThis.VaxLinkNvcLotReport.makeDraft(data, {
          panorama: catalogueMatched,
          training: trainingMiss,
          bothFundingCategories: data._fillFeedback === 'funding_exhausted'
        });
  return reportUrl
    ? `<a class="vl-toast-action vl-toast-report" href="${escapeToastHtml(reportUrl)}">${catalogueMatched ? 'Draft email to Panorama support' : 'Draft catalogue report'}</a>`
    : '';
}

function getLotReviewMarkup(data) {
  return data._lotNeedsReview
    ? '<div class="vl-toast-detail">Check the Agent and Lot in Vaccine Details.</div>'
    : '';
}
