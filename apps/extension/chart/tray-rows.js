function renderHudQueueList(rows, visible) {
  if (!hudQueueListEl) return;
  hudQueueListEl.classList.toggle('hidden', !visible || rows.length === 0);
  hudQueueListEl.textContent = '';
  if (!visible) return;

  for (const row of rows) {
    if (!row) continue;
    const item = document.createElement('div');
    item.className = 'vl-hud-item';

    const label = document.createElement('span');
    label.className = 'vl-hud-item-label';
    const name = row.tradename || row.generic_name || row.name || 'Vaccine';
    label.textContent = row.lot ? `${name} · ${row.lot}` : name;
    label.title = label.textContent;
    if (row.expiry_flag === 'expired') {
      label.classList.add('expired');
      label.title += ' — EXPIRED';
    }

    item.appendChild(label);
    const removing = [...gridAssignments.values()].some(
      (entry) =>
        entry.removing &&
        entry.dose.recordId === row.id &&
        entry.lot === row.lot
    );
    if (removing) {
      const status = document.createElement('span');
      status.setAttribute('role', 'status');
      status.setAttribute('data-removing', '');
      status.textContent = 'Removing…';
      item.appendChild(status);
      hudQueueListEl.appendChild(item);
      continue;
    }
    if (row.id && globalThis.VaxLinkMonographProduct.monographProduct(row)) {
      const monograph = document.createElement('button');
      monograph.type = 'button';
      monograph.className = 'vl-hud-monograph';
      monograph.innerHTML = globalThis.VaxLinkMonographProduct.bookIcon;
      monograph.title = 'Product monograph (opens in a background tab)';
      monograph.setAttribute(
        'aria-label',
        `Product monograph for ${name}, opens in a background tab`
      );
      monograph.addEventListener('click', async (event) => {
        if (!event.isTrusted || monograph.disabled) return;
        monograph.disabled = true;
        try {
          const reply = await chrome.runtime.sendMessage({
            action: 'openHudMonograph',
            id: row.id
          });
          if (!reply?.success) throw new Error('Monograph tab unavailable');
        } catch {
          warnPanoramaEntryBlocked('Could not open the product monograph.');
        } finally {
          monograph.disabled = false;
        }
      });
      item.appendChild(monograph);
    }
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'vl-hud-btn';
    use.textContent = 'Use';
    use.setAttribute('aria-label', `Use ${label.textContent}`);
    const reservations = globalThis.VaxLinkTrayDoses.getTrayReservations(row);
    const mayTakeOver = reservations.some((dose) =>
      hudTrayReservationTokens.includes(dose?.token)
    );
    const useIssue = globalThis.VaxLinkTrayDoses.trayDoseUseIssue(
      row,
      mayTakeOver
    );
    use.disabled = !!useIssue;
    if (useIssue) {
      use.title = useIssue;
      label.title += ' — ' + useIssue;
    }
    use.addEventListener('click', (event) => {
      const context = getPanoramaFormContext();
      const trace = event.isTrusted
        ? chartActivity?.begin(
            'multiple',
            context.kind === 'multiple_grid'
              ? 'grid'
              : context.ready
                ? 'detail'
                : 'none'
          )
        : null;
      const record = (result) =>
        chartActivity?.record(trace, 'tray_use', { source: 'hud', result });
      record('selected');
      const currentIssue = globalThis.VaxLinkTrayDoses.trayDoseUseIssue(
        row,
        mayTakeOver && context.kind === 'multiple_detail'
      );
      if (currentIssue) {
        record('blocked');
        warnPanoramaEntryBlocked(currentIssue);
        return;
      }
      const token = getScannerDeliveryContext(context.kind, true);
      void useTrayVaccine(row.id, token)
        .then((result) => {
          if (result.status === 'grid_added') {
            record('grid_added');
            if (!result.scanNoticeShown) showVaxlinkToast({ _gridAdded: true });
          } else if (isAutofillPending(result)) {
            record('pending');
          } else if (isAutofillSuccess(result)) {
            record('applied');
          } else {
            record('blocked');
            if (result.status !== 'unknown_agent')
              warnPanoramaEntryBlocked(
                result.error || 'Check the chart before trying again.'
              );
          }
        })
        .catch((error) => {
          record('error');
          warnPanoramaEntryBlocked(error.message);
        });
    });
    if (!reservations.length || !useIssue) item.appendChild(use);

    if (reservations.length) {
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'vl-hud-btn';
      review.disabled = true;
      review.textContent = 'In progress';
      const allowReview = (dose) => {
        if (!review.disabled) return;
        review.disabled = false;
        review.textContent = 'Recorded?';
        review.setAttribute('aria-label', `Recorded? ${label.textContent}`);
        review.addEventListener('click', () => showDoseReview(row, dose.token));
      };
      const uncertain = reservations.find((dose) => dose?.review);
      if (uncertain) allowReview(uncertain);
      else
        for (const dose of reservations) {
          if (!dose?.token || activeTrayReservations.has(dose.token)) continue;
          // A closed original document cannot change its saved reservation.
          // The worker checks ownership again when staff resolve it.
          chrome.runtime.sendMessage(
            {
              action: 'checkDoseReview',
              payload: { id: row.id, token: dose.token }
            },
            (reply) => {
              if (!chrome.runtime.lastError && reply?.reviewable)
                allowReview(dose);
            }
          );
        }
      item.appendChild(review);
      hudQueueListEl.appendChild(item);
      continue;
    }

    const removeBtn = document.createElement('button');
    removeBtn.className = 'vl-hud-item-remove';
    removeBtn.textContent = '×';
    removeBtn.title = `Remove ${name} from tray`;
    removeBtn.setAttribute('aria-label', removeBtn.title);
    removeBtn.addEventListener('click', () => {
      void removeHudQueueRow(row.id);
    });

    item.appendChild(removeBtn);
    hudQueueListEl.appendChild(item);
  }
}

function syncHudDoseReview(rows) {
  const notice = toastDoseReviewSlot?.firstElementChild;
  if (
    notice &&
    !rows.some((row) =>
      row?.dose_reservations?.some((dose) => dose.token === notice.doseToken)
    )
  )
    notice.remove();
}

function reviewReservedHudDose(rows) {
  if (toastDoseReviewSlot?.querySelector('[data-vl-notice="dose_review"]'))
    return true;
  const row = rows.find((row) =>
    row.dose_reservations?.some((dose) => dose.review)
  );
  if (!row) return false;
  showDoseReview(row, row.dose_reservations.find((dose) => dose.review).token);
  return true;
}

function showDoseReview(row, token) {
  ensureToastHost();
  const product = row.tradename || row.generic_name || row.name || 'Vaccine';
  const description = [product, row.lot && `Lot ${row.lot}`]
    .filter(Boolean)
    .join(' · ');
  toastDoseReviewSlot.innerHTML = `<div class="vl-toast expired persistent show" role="alert" data-vl-notice="dose_review">
    <div class="vl-toast-title">${escapeToastHtml(description)}</div>
    <div class="vl-toast-detail">${globalThis.VaxLinkTrayDoses.doseReviewQuestion}</div>
    <div class="vl-toast-actions">
      <button class="vl-toast-action" data-used="true" type="button">Yes, remove one from tray</button>
      <button class="vl-toast-action" data-used="false" type="button">No, keep in tray</button>
    </div>
    <div data-dose-review-error role="status"></div>
    ${toastCloseButton}
  </div>`;
  bindToastClose(toastDoseReviewSlot);
  const notice = toastDoseReviewSlot.firstElementChild;
  notice.doseToken = token;
  const answers = [...notice.querySelectorAll('[data-used]')];
  for (const button of answers) {
    button.addEventListener('click', async (event) => {
      if (!event.isTrusted || button.disabled) return;
      for (const answer of answers) answer.disabled = true;
      try {
        await mutateQueueViaBackground(
          MULTIPLE_INJECT_QUEUE_KEY,
          'review_dose',
          {
            id: row.id,
            token,
            used: button.dataset.used === 'true'
          }
        );
        if (notice.isConnected) dismissToast(toastDoseReviewSlot);
      } catch (error) {
        notice.querySelector('[data-dose-review-error]').textContent =
          error.message;
        for (const answer of answers) answer.disabled = false;
      }
    });
  }
}

async function removeHudQueueRow(id) {
  if (!id) return;
  await mutateQueueViaBackground(MULTIPLE_INJECT_QUEUE_KEY, 'remove', { id });
  updateHudState();
}

async function clearHudQueue(expectedRows) {
  const { clearedCount } = await mutateQueueViaBackground(
    MULTIPLE_INJECT_QUEUE_KEY,
    'clear',
    { expectedRows }
  );
  updateHudState();
  return clearedCount;
}

function showHudClearFeedback(message, tone) {
  if (tone === 'error') return showVaxlinkToast({ _entryWarning: message });
  ensureToastHost();
  showScanNotice(`<div class="vl-toast info show" role="status">
    <div class="vl-toast-title">${escapeToastHtml(message)}</div>
    ${toastCloseButton}
  </div>`);
}
