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
    const use = document.createElement('button');
    use.type = 'button';
    use.className = 'vl-hud-btn';
    use.textContent = 'Use';
    use.setAttribute('aria-label', `Use ${label.textContent}`);
    use.disabled = globalThis.VaxLinkExpiryDate.blocksChartUse(row);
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
      const token = getScannerDeliveryContext(context.kind, true);
      void useTrayVaccine(row.id, token)
        .then((result) => {
          if (result.status === 'grid_added') {
            record('grid_added');
            showVaxlinkToast({ _gridAdded: true });
          } else if (isAutofillPending(result)) {
            record('pending');
          } else if (isAutofillSuccess(result)) {
            record('applied');
          } else {
            record('blocked');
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
    if (!globalThis.VaxLinkTrayDoses.trayDoseNeedsReview(row))
      item.appendChild(use);

    const reservations = row.dose_reservations || [];
    if (reservations.length) {
      const review = document.createElement('button');
      review.type = 'button';
      review.className = 'vl-hud-btn';
      review.disabled = true;
      review.textContent = 'In progress';
      const allowReview = (dose) => {
        if (!review.disabled) return;
        review.disabled = false;
        review.textContent = 'Check original chart';
        review.setAttribute(
          'aria-label',
          `Check original chart for ${label.textContent}`
        );
        review.addEventListener('click', () => showDoseReview(row, dose.token));
      };
      const uncertain = reservations.find((dose) => dose.review);
      if (uncertain) allowReview(uncertain);
      else
        for (const dose of reservations) {
          if (activeTrayReservations.has(dose.token)) continue;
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
      appendHudCatalogueNotice(item, row);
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
    appendHudCatalogueNotice(item, row);
    hudQueueListEl.appendChild(item);
  }
}

function appendHudCatalogueNotice(item, row) {
  const report = globalThis.VaxLinkNvcLotReport;
  if (!report.showCatalogueMiss(row)) return;
  const notice = document.createElement('div');
  notice.className = 'vl-hud-catalogue';
  const draft = report.makeDraft(row);
  notice.innerHTML = `<p>Lot missing from the National Vaccine Catalogue</p>
    ${draft ? `<a href="${escapeToastHtml(draft)}">Draft catalogue report</a>` : ''}
    <button class="vl-hud-btn" type="button">Dismiss</button>`;
  const button = notice.querySelector('button');
  button.setAttribute(
    'aria-label',
    `Dismiss catalogue notice for lot ${row.lot}`
  );
  button.onclick = (event) => {
    void dismissChartCatalogueNotice(row.id, event.currentTarget);
  };
  item.appendChild(notice);
}

function showDoseReview(row, token) {
  ensureToastHost();
  const product = row.tradename || row.generic_name || row.name || 'Vaccine';
  const description = [product, row.lot].filter(Boolean).join(' · ');
  toastWarningSlot.innerHTML = `<div class="vl-toast expired persistent show" role="alert" data-vl-notice="dose_review">
    <div class="vl-toast-title">${escapeToastHtml(description)}</div>
    <div class="vl-toast-detail">Check whether the original immunization record includes this vaccine and lot. If it does, remove one dose from the tray.</div>
    <div class="vl-toast-actions">
      <button class="vl-toast-action" data-used="true" type="button">Remove one from tray</button>
      <button class="vl-toast-action" data-used="false" type="button">Keep in tray</button>
      <button class="vl-toast-action secondary" data-dose-review-dismiss type="button">Not now</button>
    </div>
  </div>`;
  toastWarningSlot.querySelectorAll('[data-used]').forEach((button) => {
    button.addEventListener('click', async () => {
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
        dismissToast(toastWarningSlot);
      } catch (error) {
        showVaxlinkToast({ _entryWarning: error.message });
      }
    });
  });
  toastWarningSlot
    .querySelector('[data-dose-review-dismiss]')
    .addEventListener('click', () => dismissToast(toastWarningSlot));
}

async function removeHudQueueRow(id) {
  if (!id) return;
  await mutateQueueViaBackground(MULTIPLE_INJECT_QUEUE_KEY, 'remove', { id });
  updateHudState();
}

async function clearHudQueue() {
  await mutateQueueViaBackground(MULTIPLE_INJECT_QUEUE_KEY, 'clear');
  updateHudState();
}
