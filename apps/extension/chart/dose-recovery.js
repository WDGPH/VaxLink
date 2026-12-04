let clearDoseRecoveryNotice;

function doseRecoveryAnchor(form) {
  return (
    form?.querySelector?.('[id$=":immsDetails_Factory:factoryArea"]') ||
    (form?.querySelectorAll && getPanoramaDetailAgentFields(form)[0])
  );
}

function sameDoseRecoveryEntry(owner) {
  return (
    owner &&
    owner === panoramaAutofillOwner &&
    owner.url === location.href &&
    owner.form?.isConnected &&
    activeWorkflowMode === 'immunization' &&
    owner.step === getPanoramaMultiStepIndicatorKey({ visibleOnly: true }) &&
    owner.form === getPanoramaAutofillForm() &&
    (!owner.detailAgent ||
      owner.detailAgent ===
        panoramaAgentIdentity(getPanoramaCurrentAgentSelectionText(owner.form)))
  );
}

function currentDoseRecoveryOwner() {
  const owner = panoramaAutofillOwner;
  return sameDoseRecoveryEntry(owner) &&
    owner.recoveryAnchor &&
    owner.recoveryAnchor === doseRecoveryAnchor(owner.form)
    ? owner
    : null;
}

function reportConfirmedFormReset(owner, stillCurrent) {
  return showDoseRecoveryNotice(owner, 'reset', stillCurrent);
}

function reportHoldingPointLotOutcome(owner, result, stillCurrent) {
  chartActivity?.record(owner.activity, 'holding_point_lot', { result });
  if (result === 'missing')
    return showDoseRecoveryNotice(owner, 'holding_point', stillCurrent);
}

async function showDoseRecoveryNotice(
  owner,
  trigger,
  stillCurrent = () => true
) {
  const multiple = getPanoramaMultiStepIndicatorKey({ visibleOnly: true });
  const trace =
    owner?.activity ||
    chartActivity?.begin(multiple ? 'multiple' : 'single', 'detail');
  const log = (result) =>
    chartActivity?.record(trace, 'dose_recovery', { trigger, result });
  // A Reset can finish while the worker is acknowledging the verified deduction.
  if (owner?.trayFinalization) await owner.trayFinalization.catch(() => {});
  const dose = owner?.trayDose;
  const deducted = dose?.deducted === true;
  if (!deducted) {
    log('no_deduction');
    if (trigger === 'reset') return;
  }
  if (!sameDoseRecoveryEntry(owner) || !stillCurrent()) return;
  const anchor = doseRecoveryAnchor(owner.form);
  if (!anchor) return;
  const current = () =>
    sameDoseRecoveryEntry(owner) &&
    doseRecoveryAnchor(owner.form) === anchor &&
    stillCurrent();
  clearDoseRecoveryNotice?.();
  ensureToastHost();
  const slot = toastDoseRecoverySlot;
  const data = dose?.record || owner.lotRecoveryData;
  const product = [
    data?.tradename || data?.generic_name,
    data?.lot && `lot ${data.lot}`
  ]
    .filter(Boolean)
    .join(', ');
  const title =
    trigger === 'reset'
      ? 'Form reset'
      : 'Lot unavailable at this Holding Point';
  const detail =
    trigger === 'reset'
      ? `VaxLink deducted one dose of ${product} before the reset.`
      : `Panorama’s refreshed list no longer offers ${product} with the same funding. Check the Lot field before continuing.`;
  slot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="dose_recovery" ${trigger === 'holding_point' ? 'data-vl-holding-point-lot-miss' : ''} role="status">
    <div class="vl-toast-title">${title}</div><div class="vl-toast-detail">${escapeToastHtml(detail)}</div>
    ${deducted ? '<div class="vl-toast-actions"><button type="button" class="vl-toast-action" data-restore-dose>Add back to tray</button></div>' : ''}${toastCloseButton}</div>`;
  const observer = new MutationObserver(() => {
    if (!current()) clear();
  });
  const chart = owner.form.ownerDocument;
  // Next or Finish can submit this detail before Panorama replaces its DOM.
  function beforeFormAction(event) {
    if (event.type === 'change') {
      if (
        event.isTrusted ||
        event.target === getPanoramaLotWidget(owner.form)?.select ||
        getPanoramaFundingRadios().includes(event.target)
      )
        clear();
      return;
    }
    if (!event.isTrusted) return;
    const control = event.target.closest?.(
      'button, a, input[type="submit"], input[type="reset"], [role="button"]'
    );
    if (
      control &&
      ['next', 'finish', 'save', 'delete', 'reset', 'cancel', 'close'].includes(
        getPanoramaMultipleAction(control)
      )
    )
      clear();
  }

  function beforeProductChoice(event) {
    if (!event.isTrusted) return;
    const target = event.target;
    const panel = target
      .closest?.('.ui-selectonemenu-item, [role="option"]')
      ?.closest('.ui-selectonemenu-panel');
    // PrimeFaces can submit from a detached option before changing the form.
    if (
      (panel && panel === getPanoramaLotWidget(owner.form)?.panel) ||
      getPanoramaFundingRadios().some(
        (radio) =>
          radio === target || radio.closest('.ui-radiobutton')?.contains(target)
      )
    )
      clear();
  }

  function clear() {
    observer.disconnect();
    chart.removeEventListener('pointerdown', beforeProductChoice, true);
    chart.removeEventListener('click', beforeProductChoice, true);
    owner.form.removeEventListener('click', beforeFormAction, true);
    owner.form.removeEventListener('change', beforeFormAction, true);
    owner.form.removeEventListener('submit', clear, true);
    window.removeEventListener('pagehide', clear);
    if (clearDoseRecoveryNotice !== clear) return;
    slot.replaceChildren();
    clearDoseRecoveryNotice = null;
  }
  clearDoseRecoveryNotice = clear;
  chart.addEventListener('pointerdown', beforeProductChoice, true);
  chart.addEventListener('click', beforeProductChoice, true);
  owner.form.addEventListener('click', beforeFormAction, true);
  owner.form.addEventListener('change', beforeFormAction, true);
  owner.form.addEventListener('submit', clear, true);
  window.addEventListener('pagehide', clear);
  observer.observe(chart.body, {
    childList: true,
    subtree: true
  });
  bindToastClose(slot, () => {
    log('dismissed');
    clear();
  });
  if (!deducted) return;
  log('offered');
  const button = slot.querySelector('[data-restore-dose]');
  button.onclick = async (event) => {
    if (
      !event.isTrusted ||
      button.disabled ||
      clearDoseRecoveryNotice !== clear
    )
      return;
    if (!current() || !isPanoramaChartActive()) {
      clear();
      return;
    }
    button.disabled = true;
    log('requested');
    try {
      const reply = await mutateQueueViaBackground(
        MULTIPLE_INJECT_QUEUE_KEY,
        'restore_verified_dose',
        {
          id: dose.recordId,
          token: dose.token
        }
      );
      log(reply.restored ? 'restored' : 'unavailable');
      if (reply.restored) dose.deducted = false;
      if (clearDoseRecoveryNotice !== clear) return;
      button.parentElement.remove();
      slot.querySelector('.vl-toast-detail').textContent = reply.restored
        ? `One dose of ${product} was added back to the Immunization tray.`
        : 'The tray has changed. Check the dose in the Immunization tray.';
    } catch {
      log('error');
      if (clearDoseRecoveryNotice !== clear) return;
      slot.querySelector('.vl-toast-detail').textContent =
        'Could not confirm the tray update. Check the Immunization tray before trying again.';
      button.disabled = false;
    }
  };
}
