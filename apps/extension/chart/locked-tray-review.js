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

// Compare the visible Client ID only inside this document. Never include it
// in the worker's lock session, a tray row, a message or a debug event.
function lockedClientField() {
  const groups = [
    ...document.querySelectorAll(
      '[id="uiContextHeaderCCId:uiContextHeaderList"] .phsdsm-ui-labeledgroup'
    )
  ].filter(
    (group) =>
      group
        .querySelector('.phsdsm-ui-labeledgroup-labelarea')
        ?.textContent.trim() === 'Client ID:'
  );
  if (groups.length !== 1) return;
  const fields = groups[0].querySelectorAll(
    '.phsdsm-ui-labeledgroup-contentarea'
  );
  const field = fields[0];
  if (
    fields.length === 1 &&
    isVisible(field) &&
    getComputedStyle(field).visibility === 'visible' &&
    /^[0-9]+$/.test(field.innerText.trim())
  )
    return field;
}

let clientAtLock;

function forgetClientAtLock() {
  if (!clientAtLock) return;
  clientAtLock.observer.disconnect();
  clearTimeout(clientAtLock.timer);
  clientAtLock = undefined;
}

function watchLockedClient() {
  const field = lockedClientField();
  if (!field) return;
  const id = field.innerText.trim();
  let changed = false;
  const observer = new MutationObserver(() => {
    changed = true;
  });
  observer.observe(field, {
    childList: true,
    characterData: true,
    subtree: true
  });
  return {
    observer,
    current() {
      changed ||=
        observer.takeRecords().length > 0 ||
        !field.isConnected ||
        lockedClientField() !== field ||
        field.innerText.trim() !== id;
      return !changed;
    }
  };
}

function rememberClientAtLock(chart) {
  forgetClientAtLock();
  const client = chart && watchLockedClient();
  if (!client) return;
  const targets =
    chart.kind === 'multiple_grid' ? availableGridResumeTargets() : [];
  clientAtLock = { chart, targets, ...client };
}

function trackClientLockSession(locked, session) {
  const saved = clientAtLock;
  if (!saved) return;
  if (
    !session?.id ||
    session.resumeTarget?.anchor !== saved.chart.anchor ||
    (saved.sessionId && saved.sessionId !== session.id)
  )
    return forgetClientAtLock();
  if (locked) saved.sessionId = session.id;
  else if (scannerLockedForResume) {
    // Allow the existing Chrome focus retries, never a later visit to the form.
    saved.until = Date.parse(session.unlockedAt) + 12000;
    saved.timer = setTimeout(forgetClientAtLock, 12000);
  }
}

function startVerifiedUnlock(offer, chart, generation) {
  const saved = clientAtLock;
  if (!saved?.until || !offer?.success || offer.retrySessionId) return false;
  clientAtLock = undefined;
  clearTimeout(saved.timer);
  const { targets, observer, current } = saved;
  const scans = offer.review;
  const grid = chart.kind === 'multiple_grid';
  if (
    !offer.autoSessionId ||
    offer.autoSessionId !== saved.sessionId ||
    !scans?.length ||
    Date.now() > saved.until ||
    chart !== saved.chart ||
    generation !== panoramaContextGeneration ||
    scannerLockedForResume ||
    !isPanoramaChartActive() ||
    getLockedScanChart() !== chart ||
    !current() ||
    (!panoramaAutofillOwner?.cancelled && panoramaAutofillOwner?.trayDose) ||
    (grid
      ? targets.length < scans.length ||
        !isLockedResumeGridTargetCurrent(targets[0])
      : scans.length !== 1)
  ) {
    observer.disconnect();
    return false;
  }
  clearWaitingGridOffer();
  const ids = scans.map((scan) => scan.id);
  void resumeLockedScans(
    { sessionId: 'recent-tray', count: ids.length, captureId: ids[0] },
    chart,
    targets[0],
    {
      review: true,
      autoSessionId: offer.autoSessionId,
      startBy: saved.until,
      clientCurrent: current,
      targets,
      ids,
      reviewCurrent: current,
      observer
    }
  );
  return true;
}

function offerLockedTrayReview(scans, chart, generation, capacity) {
  if (
    !scans?.length ||
    !capacity ||
    toastResumeInterruptedSlot?.firstElementChild
  )
    return clearWaitingGridOffer();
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
  const keepInTray = (selected = []) => {
    const ids = scans
      .map((scan) => scan.id)
      .filter((id) => !selected.includes(id));
    if (!ids.length) return;
    void chrome.runtime
      .sendMessage({
        action: 'keepLockedScansInTray',
        kind: chart.kind,
        anchor: chart.anchor,
        ids
      })
      .then(
        (reply) => {
          if (!reply?.success) updateLockedScanResume(true);
        },
        () => updateLockedScanResume(true)
      );
  };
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
      ({ target, attributeName }) =>
        // Panorama's EQCSS rewrites these layout markers on every click.
        !/^data-eqcss-\d+-\d+(?:-(?:parent|prev|next))?$/.test(attributeName) &&
        target !== toastHost &&
        target !== hudHost &&
        !(singleOwner?.writeAttempted && chart.form.contains(target)) &&
        ![...writtenRows].some((row) => row.contains(target))
    );
  showLockedTrayReview(scans, capacity, {
    interrupted: chart.reviewInterrupted,
    open() {
      chart.reviewInterrupted = false;
      if (!current()) return false;
      toastResumeInterruptedSlot?.replaceChildren();
      invalidated = false;
      // With a verified header, keep checking it through Panorama's consent
      // and dropdown redraws outside the grid row. Otherwise watch the page.
      const client = watchLockedClient();
      if (client) {
        review.clientCurrent = client.current;
        review.observer = client.observer;
        return true;
      }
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
        if (review.clientCurrent) return review.clientCurrent();
        invalidated ||= pageChanged(observer.takeRecords());
        return !invalidated;
      };
      const stale = !reviewCurrent() || !current();
      review.observer = undefined;
      clearWaitingGridOffer();
      if (stale || !ids.length || ids.length > capacity) {
        observer?.disconnect();
        recordChartEvent(
          'locked_resume_declined',
          { reason: 'chart_changed' },
          { workflow: 'immunization' },
          chartActivity?.begin(
            chart.kind === 'multiple_grid' ? 'multiple' : 'single',
            chart.kind === 'multiple_grid' ? 'grid' : 'detail'
          )
        );
        chart.reviewInterrupted = true;
        updateLockedScanResume(true);
        return;
      }
      keepInTray(ids);
      void resumeLockedScans(
        { sessionId: 'recent-tray', count: ids.length, captureId: ids[0] },
        chart,
        targets[0],
        {
          review: true,
          clientCurrent: review.clientCurrent,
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
      if (lockedTrayReview !== review) return;
      chart.reviewInterrupted = false;
      clearWaitingGridOffer();
      keepInTray();
    }
  });
}

function showLockedTrayReview(
  scans,
  capacity,
  { open, confirm, cancel, interrupted }
) {
  ensureToastHost();
  const slot = toastWaitingGridSlot;
  slot.innerHTML = `<div class="vl-toast info persistent show" data-vl-notice="${interrupted ? 'locked_resume_interrupted' : 'locked_tray_review'}">
    <div role="status">${interrupted ? 'The chart changed. Confirm the client again.' : 'Confirm the client before filling.'}</div>
    ${toastCloseButton}
    <div class="vl-toast-actions">
      <button type="button" class="vl-toast-action" data-review-locked-tray>Review scans taken while locked</button>
    </div>
  </div>`;
  bindToastClose(slot, (event) => {
    if (event.isTrusted) cancel();
  });
  const trigger = slot.querySelector('[data-review-locked-tray]');
  trigger.onclick = (event) => {
    if (!event.isTrusted || !open()) return;
    const limit = Math.min(capacity, scans.length);
    slot.firstElementChild.dataset.vlNotice = 'locked_tray_review';
    slot.firstElementChild.innerHTML = `<div class="vl-toast-title">Review scans taken while locked</div>
      <div>Confirm the client, then select up to ${limit} ${limit === 1 ? 'dose' : 'doses'}.</div>
      <div class="vl-scan-review-list" role="group" aria-label="Doses scanned while locked"></div>
      <div class="vl-toast-actions">
        <button type="button" class="vl-toast-action" data-confirm-locked-tray disabled>Fill selected doses</button>
        <button type="button" class="vl-toast-action secondary" data-cancel-locked-tray>Keep in tray</button>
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
    };
    choices[0]?.checkbox.focus();
  };
}
