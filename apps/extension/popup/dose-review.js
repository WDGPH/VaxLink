import { escapeHtml } from '../popup-ui.js';

export function bindPopupDoseReview(panel, tray) {
  function show(row) {
    const dose = row?.dose_reservations?.find((item) => item?.review);
    if (!dose) return false;
    if (!panel.hidden) return true;
    const name = row.tradename || row.generic_name || row.name || 'Vaccine';
    const description = [name, row.lot && `Lot ${row.lot}`]
      .filter(Boolean)
      .join(' · ');
    panel.innerHTML = `<strong>${escapeHtml(description)}</strong>
      <p>${globalThis.VaxLinkTrayDoses.doseReviewQuestion}</p>
      <p>Check the saved record on the original Panorama chart before answering.</p>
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
      panel.hidden = true;
      panel.replaceChildren();
    };
    close.addEventListener('click', dismiss);
    for (const button of answers) {
      button.addEventListener('click', async (event) => {
        if (!event.isTrusted || button.disabled) return;
        for (const control of [...answers, close]) control.disabled = true;
        try {
          await tray.mutate('review_dose', {
            id: row.id,
            token: dose.token,
            used: button.dataset.used === 'true'
          });
          dismiss();
        } catch (error) {
          panel.querySelector('[data-dose-review-error]').textContent =
            error.message;
          for (const control of [...answers, close]) control.disabled = false;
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

  return (rows) =>
    !panel.hidden ||
    show(
      rows.find((row) => row.dose_reservations?.some((dose) => dose?.review))
    );
}
