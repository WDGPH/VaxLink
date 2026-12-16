const detailDeleteButton =
  '<button class="vl-toast-action" type="button" data-delete-detail>Delete</button>';

function getLotReviewMarkup(data) {
  return data._lotNeedsReview
    ? '<div class="vl-toast-detail">Check the Agent and Lot in Vaccine Details.</div>'
    : '';
}

let duplicateLotNoticeObserver;
let duplicateLotNoticeForm;
const duplicateLotChoiceEvents = ['input', 'change', 'click', 'keydown'];

function clearDuplicateLotSelectionWarning() {
  duplicateLotNoticeObserver?.disconnect();
  duplicateLotNoticeObserver = null;
  duplicateLotNoticeForm?.removeEventListener?.(
    'reset',
    clearDuplicateLotSelectionWarning
  );
  if (duplicateLotNoticeForm) {
    for (const type of duplicateLotChoiceEvents)
      document.removeEventListener?.(
        type,
        clearDuplicateLotOnManualChoice,
        true
      );
  }
  duplicateLotNoticeForm = null;
  toastDuplicateLotSlot?.replaceChildren();
}

function clearDuplicateLotOnManualChoice(event) {
  if (!event.isTrusted) return;
  const widget = getPanoramaLotWidget(duplicateLotNoticeForm);
  if (!widget) return;
  const { target, type } = event;
  if (type === 'input' || type === 'change') {
    if (target === widget.select || getPanoramaFundingRadios().includes(target))
      clearDuplicateLotSelectionWarning();
    return;
  }
  if (!widget.panel || !isVisible(widget.panel)) return;
  const item = target?.closest?.('.ui-selectonemenu-item, [role="option"]');
  if (
    (type === 'click' &&
      item &&
      widget.panel.contains(item) &&
      isPanoramaPanelLotEnabled(item)) ||
    (type === 'keydown' &&
      ['Enter', ' '].includes(event.key) &&
      (widget.root?.contains(target) || widget.panel.contains(target)))
  )
    clearDuplicateLotSelectionWarning();
}

// Keep Panorama's original label intact for selection and verification.
function displayPanoramaLotLabel(label) {
  const { expiryText } = readPanoramaLotLabel(label);
  const match = /^(\d{4})(?: ([a-z]{3}) |\/(\d{1,2})\/)(\d{1,2})\b/i.exec(
    expiryText
  );
  if (!match) return label;
  const [, year, name, number, day] = match;
  const month =
    number ||
    String(
      'jan feb mar apr may jun jul aug sep oct nov dec'
        .split(' ')
        .indexOf(name.toLowerCase()) + 1
    );
  const date = VaxLinkExpiryDate.formatExpiryDate(
    `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`
  );
  return date
    ? label.slice(0, -expiryText.length) +
        date +
        expiryText.slice(match[0].length)
    : label;
}

function showDuplicateLotSelectionWarning(data) {
  const owner = data._vaxlinkOwner;
  const selection = owner?.duplicateLotSelection;
  if (
    !selection?.label ||
    !(selection.count > 1) ||
    owner.duplicateLotWarningShown ||
    !sameDoseRecoveryEntry(owner)
  )
    return;
  clearDuplicateLotSelectionWarning();
  ensureToastHost();
  owner.duplicateLotWarningShown = true;
  const action = selection.alreadySelected
    ? 'Panorama already had a matching entry selected.'
    : 'VaxLink selected the first matching entry.';
  toastDuplicateLotSlot.innerHTML = `<div class="vl-toast duplicate-lot persistent show" role="alert" data-vl-notice="duplicate_lot">
    <div class="vl-toast-title">Lot listed more than once</div>
    <div class="vl-toast-detail">${action}</div>
    <div class="vl-toast-detail">${escapeToastHtml(displayPanoramaLotLabel(selection.label))}</div>
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastDuplicateLotSlot, clearDuplicateLotSelectionWarning);
  duplicateLotNoticeForm = owner.form;
  duplicateLotNoticeForm.addEventListener?.(
    'reset',
    clearDuplicateLotSelectionWarning
  );
  for (const type of duplicateLotChoiceEvents)
    document.addEventListener(type, clearDuplicateLotOnManualChoice, true);
  if (typeof MutationObserver === 'function' && document.body) {
    duplicateLotNoticeObserver = new MutationObserver(() => {
      if (
        !sameDoseRecoveryEntry(owner) ||
        (!isPrimeFacesAjaxBusy() &&
          readAgreedNativeLot(getPanoramaLotWidget(owner.form)) &&
          !isConfirmedDuplicateLotSelection(owner))
      )
        clearDuplicateLotSelectionWarning();
    });
    duplicateLotNoticeObserver.observe(document.body, {
      childList: true,
      subtree: true
    });
  }
}

function attachDetailDelete(slot, action) {
  if (!action) return;
  slot
    .querySelector('[data-delete-detail]')
    ?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      if (!event.isTrusted || !slot.contains(button) || button.disabled) return;
      button.disabled = true;
      const correction = slot.querySelector('[data-clear-carry-lot]:enabled');
      if (correction) correction.disabled = true;
      const submitted = await action().catch(() => false);
      if (slot.contains(button))
        button.textContent = submitted ? 'Deleting…' : 'Use Delete in Panorama';
      if (!submitted && correction && slot.contains(correction))
        correction.disabled = false;
    });
}

function bindToastClose(container, onClose = () => dismissToast(container)) {
  const button = container.querySelector?.('[data-vl-toast-close]');
  if (!button) return;
  button.onclick = (event) => {
    if (button === container.querySelector('[data-vl-toast-close]'))
      return onClose(event);
  };
}

function dismissToast(slot) {
  const el = slot && slot.querySelector('.vl-toast');
  if (!el) return;
  el.inert = true;
  el.classList.remove('show');
  setTimeout(() => {
    if (slot.querySelector('.vl-toast') === el) el.remove();
  }, 300);
}

function clearPreviousDetailLotNotice() {
  detailLotNoticeObserver?.disconnect();
  detailLotNoticeObserver = null;
  if (toastCarrySlot?.querySelector('[data-vl-lot-miss]'))
    toastCarrySlot.replaceChildren();
}

function showDetailLotNotice(
  render,
  { owner, row, clearLot, retryLot, deleteDetail, deleteAllowed } = {}
) {
  clearPreviousDetailLotNotice();
  render({ clearLot, retryLot, deleteDetail });
  if (!document.body || typeof MutationObserver !== 'function') return;
  const detail = readDetailLotNoticeContext();
  if (!detail) return;
  const entry = row?.entry;
  let bound = detail.controls;
  detailLotNoticeObserver = new MutationObserver(() => {
    if (!sameDetailLotNoticePosition(detail)) {
      clearPreviousDetailLotNotice();
      return;
    }
    if (!(owner || row)) return;
    const current = readDetailLotNoticeControls(detail.form);
    // Rebind only when Panorama replaces equivalent controls on this detail.
    if (
      current.value !== detail.controls.value ||
      current.lot !== detail.controls.lot ||
      (row && row.entry !== entry) ||
      !sameDetailLotNoticeContext(detail, owner)
    ) {
      if (bound) {
        bound = null;
        render({});
      }
      return;
    }
    if (bound && sameDetailLotNoticeControls(current, bound)) return;
    const selection = clearLot && getClearableGridLot(detail.form);
    bound = current;
    render({
      clearLot: selection && (() => clearLot(selection)),
      retryLot: allowsGridDetailLotRetry(selection, entry?.lot),
      deleteDetail:
        (owner || deleteAllowed) &&
        createDetailLotDelete({ owner, row }, { ...detail, controls: current })
    });
  });
  detailLotNoticeObserver.observe(document.body, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ['disabled']
  });
}

function escapeToastHtml(text) {
  const d = document.createElement('span');
  d.textContent = text;
  return d.innerHTML;
}
