const detailDeleteButton =
  '<button class="vl-toast-action" type="button" data-delete-detail>Delete</button>';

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
