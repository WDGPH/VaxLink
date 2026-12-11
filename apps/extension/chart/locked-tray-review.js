const lockedTrayReviewStyles = `
  .vl-toast-action:disabled { opacity: .6; cursor: default; }
  .vl-scan-review-list {
    display: grid;
    gap: 6px;
    max-height: min(260px, 35vh);
    overflow-y: auto;
    margin-top: 10px;
  }
  .vl-scan-review-list label { display: flex; align-items: baseline; gap: 6px; }
`;

function offerLockedTrayReview(scans, chart, generation, capacity) {
  if (!scans?.length || !capacity) return clearWaitingGridOffer();
  const sameChart = () =>
    !resumeRunning &&
    !scannerLockedForResume &&
    isPanoramaChartActive() &&
    getLockedScanChart() === chart &&
    panoramaContextGeneration === generation &&
    !(!panoramaAutofillOwner?.cancelled && panoramaAutofillOwner?.trayDose);
  if (!sameChart()) return clearWaitingGridOffer();
  const signature = JSON.stringify(scans);
  if (
    lockedTrayReview?.signature === signature &&
    lockedTrayReview.generation === generation &&
    lockedTrayReview.capacity === capacity
  )
    return;
  clearWaitingGridOffer();
  const review = { signature, generation, capacity };
  lockedTrayReview = review;
  const expiresAt = Math.min(...scans.map((scan) => scan.expiresAt));
  if (Number.isFinite(expiresAt)) {
    review.expiry = setTimeout(
      () => {
        clearWaitingGridOffer();
        updateLockedScanResume(true);
      },
      Math.max(0, expiresAt - Date.now())
    );
  }
  const targets =
    chart.kind === 'multiple_grid' ? availableGridResumeTargets() : [];
  const current = () =>
    lockedTrayReview === review &&
    sameChart() &&
    (!targets.length || isLockedResumeGridTargetCurrent(targets[0]));
  let invalidated = false;
  let singleOwner;
  const writtenRows = new Set();
  // Panorama can switch records at the same address and reuse the controls.
  // After a Single write starts, let its form redraw but check outside changes.
  const pageChanged = (changes) =>
    changes.some(
      ({ target }) =>
        target !== toastHost &&
        target !== hudHost &&
        !(singleOwner?.writeAttempted && chart.form.contains(target)) &&
        ![...writtenRows].some((row) => row.contains(target))
    );
  showLockedTrayReview(scans, capacity, {
    open() {
      if (!current()) return false;
      toastResumeInterruptedSlot?.replaceChildren();
      invalidated = false;
      review.observer = new MutationObserver((changes) => {
        if (!pageChanged(changes)) return;
        invalidated = true;
        if (singleOwner)
          isPanoramaAutofillCurrent({ _vaxlinkOwner: singleOwner });
      });
      review.observer.observe(document.body, {
        attributes: true,
        childList: true,
        characterData: true,
        subtree: true
      });
      return true;
    },
    confirm(ids) {
      const observer = review.observer;
      const reviewCurrent = () => {
        if (!observer) return false;
        invalidated ||= pageChanged(observer.takeRecords());
        return !invalidated;
      };
      const stale = !reviewCurrent() || !current();
      review.observer = undefined;
      clearWaitingGridOffer();
      if (stale || !ids.length || ids.length > capacity) {
        observer?.disconnect();
        showLockedScanResumeInterruption();
        updateLockedScanResume(true);
        return;
      }
      void resumeLockedScans(
        { sessionId: 'recent-tray', count: ids.length, captureId: ids[0] },
        chart,
        targets[0],
        {
          review: true,
          targets,
          ids,
          reviewCurrent,
          observer,
          writtenRows,
          observeSingleOwner(owner) {
            singleOwner = owner;
          }
        }
      );
    },
    cancel() {
      review.observer?.disconnect();
      review.observer = undefined;
    }
  });
}

function showLockedTrayReview(scans, capacity, { open, confirm, cancel }) {
  ensureToastHost();
  const slot = toastWaitingGridSlot;
  slot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="locked_tray_review">
    <div role="status">Check which doses belong to the client on screen.</div>
    <div class="vl-toast-actions">
      <button type="button" class="vl-toast-action" data-review-locked-tray>Review scans taken while locked</button>
    </div>
  </div>`;
  const trigger = slot.querySelector('[data-review-locked-tray]');
  trigger.onclick = (event) => {
    if (!event.isTrusted || !open()) return;
    const limit = Math.min(capacity, scans.length);
    slot.firstElementChild.innerHTML = `<div class="vl-toast-title">Review scans taken while locked</div>
      <div>Confirm the client on the open chart. Select up to ${limit} ${limit === 1 ? 'dose' : 'doses'} for this client.</div>
      <div class="vl-scan-review-list" role="group" aria-label="Doses scanned while locked"></div>
      <div class="vl-toast-actions">
        <button type="button" class="vl-toast-action" data-confirm-locked-tray disabled>Fill selected doses</button>
        <button type="button" class="vl-toast-action secondary" data-cancel-locked-tray>Cancel</button>
      </div>`;
    const list = slot.querySelector('.vl-scan-review-list');
    const submit = slot.querySelector('[data-confirm-locked-tray]');
    const choices = scans.map(({ id, label, lot }, index) => {
      const choice = document.createElement('label');
      const checkbox = document.createElement('input');
      checkbox.type = 'checkbox';
      checkbox.dataset.reviewDose = String(index);
      const details = document.createElement('span');
      details.textContent = `${label} · Lot ${lot}`;
      choice.append(checkbox, details);
      list.appendChild(choice);
      return { id, checkbox };
    });
    const selection = () => choices.filter(({ checkbox }) => checkbox.checked);
    list.onchange = () => {
      const count = selection().length;
      submit.disabled = count === 0;
      for (const { checkbox } of choices)
        checkbox.disabled = !checkbox.checked && count >= capacity;
    };
    submit.onclick = (event) => {
      if (event.isTrusted) confirm(selection().map(({ id }) => id));
    };
    slot.querySelector('[data-cancel-locked-tray]').onclick = (event) => {
      if (!event.isTrusted) return;
      cancel();
      showLockedTrayReview(scans, capacity, { open, confirm, cancel });
    };
    choices[0]?.checkbox.focus();
  };
}
