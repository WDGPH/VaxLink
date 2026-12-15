import { escapeHtml } from '../popup-ui.js';

export function bindPopupDoseReview(panel, tray) {
  let active;

  function focusReview() {
    const close = panel.querySelector('[data-close-dose-review]:enabled');
    (close || panel).focus();
  }

  function show(row) {
    const dose = row?.dose_reservations?.find((item) => item?.review);
    if (!dose) return false;
    if (
      active?.saving ||
      (active?.id === row.id && active.token === dose.token)
    ) {
      focusReview();
      return true;
    }
    const review = { id: row.id, token: dose.token, saving: false };
    active = review;
    const name = row.tradename || row.generic_name || row.name || 'Vaccine';
    const description = [name, row.lot && `Lot ${row.lot}`]
      .filter(Boolean)
      .join(' · ');
    panel.innerHTML = `<strong>${escapeHtml(description)}</strong>
      <p>${globalThis.VaxLinkTrayDoses.doseReviewQuestion}</p>
      <div class="queue-entry-actions">
        <button type="button" data-used="true">Yes, remove one from tray</button>
        <button type="button" data-used="false">No, keep in tray</button>
        <button type="button" data-close-dose-review>Close</button>
      </div>
      <div data-dose-review-error role="status"></div>`;
    panel.hidden = false;
    const answers = [...panel.querySelectorAll('[data-used]')];
    const close = panel.querySelector('[data-close-dose-review]');
    const dismiss = () => {
      active = undefined;
      panel.hidden = true;
      panel.replaceChildren();
      const trigger = [
        ...tray.listEl.querySelectorAll('[data-dose-review-id]')
      ].find((button) => button.dataset.doseReviewId === review.id);
      (
        trigger ||
        tray.clearButton?.closest('details')?.querySelector('summary')
      )?.focus();
    };
    close.addEventListener('click', dismiss);
    for (const button of answers) {
      button.addEventListener('click', async (event) => {
        if (!event.isTrusted || button.disabled || active !== review) return;
        review.saving = true;
        const status = panel.querySelector('[data-dose-review-error]');
        status.textContent = 'Saving this dose review…';
        for (const control of [...answers, close]) control.disabled = true;
        try {
          await tray.mutate('review_dose', {
            id: row.id,
            token: dose.token,
            used: button.dataset.used === 'true'
          });
          dismiss();
        } catch (error) {
          status.textContent = error.message;
          review.saving = false;
          for (const control of [...answers, close]) control.disabled = false;
          button.focus();
        }
      });
    }
    close.focus();
    return true;
  }

  tray.listEl.addEventListener('click', (event) => {
    const trigger = event.target.closest('[data-dose-review-id]');
    if (trigger && event.isTrusted)
      show(tray.getById(trigger.dataset.doseReviewId));
  });

  panel.tabIndex = -1;
  const reviewDose = (rows) =>
    (active && show(rows.find((row) => row.id === active.id))) ||
    show(
      rows.find((row) => row.dose_reservations?.some((dose) => dose?.review))
    );
  reviewDose.update = (rows) => {
    if (!active || active.saving) return;
    const row = rows.find((row) => row.id === active.id);
    if (row?.dose_reservations?.some((dose) => dose.token === active.token))
      return;
    active = undefined;
    panel.hidden = true;
    panel.replaceChildren();
  };
  return reviewDose;
}
