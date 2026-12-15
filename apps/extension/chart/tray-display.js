// ---------------------------------------------------------------------------
// In-page floating HUD for multiple-inject queue
// ---------------------------------------------------------------------------

let hudHost = null;
let hudShadow = null;
let hudCountEl = null;
let hudContainer = null;
let hudQueueWrap = null;
let hudQueueListEl = null;
let hudClear;
let hudTrayReservationTokens = [];
let hudMiniEl = null;
let hudUserHidden = false;
let hudCurrentLeft = null;
let hudCurrentTop = null;
let hudIsDragging = false;
let hudDragOffsetX = 0;
let hudDragOffsetY = 0;
let hudMiniPointerDown = false;
let hudMiniDidDrag = false;
let hudMiniDragOffsetX = 0;
let hudMiniDragOffsetY = 0;
let hudMiniDownX = 0;
let hudMiniDownY = 0;

function initHud() {
  if (hudInitialized) return;
  if (!isHandsFreeSupportedPage()) return;
  hudInitialized = true;
  updateInventoryModeNotice();

  hudHost = document.createElement('div');
  hudHost.id = 'vaxlink-hud-host';
  hudShadow = hudHost.attachShadow({ mode: 'closed' });

  const style = document.createElement('style');
  style.textContent = `
    :host { all: initial; }
    .vl-hud {
      position: relative;
      position: fixed;
      bottom: 16px;
      right: 16px;
      z-index: 2147483647;
      font-family: "Avenir Next", "Segoe UI", "Helvetica Neue", sans-serif;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      gap: 10px;
      background: #102d41;
      color: #f4fbff;
      padding: 12px;
      border-radius: 20px;
      border: 1px solid rgba(173, 216, 230, .16);
      box-shadow: 0 16px 34px rgba(3, 20, 30, .34);
      font-size: 13px;
      cursor: default;
      user-select: none;
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      transition: opacity .2s, transform .2s;
      min-width: 188px;
    }
    .vl-hud.hidden { display: none; }
    .vl-hud-head {
      display: flex;
      align-items: center;
      gap: 7px;
    }
    .vl-hud-dot {
      width: 8px;
      height: 8px;
      border-radius: 999px;
      background: #0f8b8d;
      box-shadow: 0 0 0 4px rgba(15, 139, 141, .12);
      flex: 0 0 auto;
    }
    .vl-hud-queue {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .vl-hud-queue.hidden { display: none; }
    .vl-hud-count {
      background: rgba(207, 250, 254, .14);
      color: #dffaff;
      border-radius: 999px;
      padding: 4px 10px;
      font-weight: 700;
      min-width: 20px;
      text-align: center;
      box-shadow: inset 0 0 0 1px rgba(207, 250, 254, .08);
    }
    .vl-hud-list {
      display: flex;
      flex-direction: column;
      gap: 4px;
      max-height: 180px;
      overflow-y: auto;
    }
    .vl-hud-list.hidden { display: none; }
    .vl-hud-item {
      display: flex;
      align-items: center;
      gap: 8px;
      background: rgba(207, 250, 254, .08);
      border-radius: 8px;
      padding: 4px 8px;
      font-size: 11.5px;
      color: #dffaff;
    }
    .vl-hud-item-label {
      margin-right: auto;
      min-width: 0;
      max-width: 220px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vl-hud-item-label.expired { color: #fca5a5; font-weight: 700; }
    .vl-hud-monograph {
      order: -1;
      display: grid;
      place-items: center;
      flex: 0 0 24px;
      width: 24px;
      height: 24px;
      padding: 0;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: #dffaff;
      cursor: pointer;
    }
    .vl-hud-monograph:hover { background: rgba(232, 249, 253, .12); }
    .vl-hud-monograph:focus-visible { outline: 2px solid #9fe9ed; }
    .vl-hud-monograph:disabled { cursor: wait; opacity: .5; }
    .vl-hud-item-remove {
      background: transparent;
      border: none;
      color: rgba(232, 249, 253, .6);
      font-size: 15px;
      line-height: 1;
      cursor: pointer;
      padding: 0 4px;
      border-radius: 6px;
      flex-shrink: 0;
    }
    .vl-hud-item-remove:hover { background: rgba(248, 113, 113, .25); color: #fff; }
    .vl-hud-btn {
      background: #ecfeff;
      color: #0f4357;
      border: none;
      border-radius: 16px;
      padding: 6px 12px;
      font-size: 12px;
      font-weight: 700;
      cursor: pointer;
      white-space: nowrap;
      letter-spacing: .01em;
      transition: transform .16s ease, box-shadow .16s ease, background .16s ease, color .16s ease;
    }
    .vl-hud-btn:hover {
      background: #fff;
      transform: translateY(-1px);
      box-shadow: 0 8px 18px rgba(9, 40, 53, .18);
    }
    .vl-hud-btn:disabled { opacity: .5; cursor: default; }
    .vl-hud-btn:active { transform: translateY(0); }
    .vl-hud-clear-btn {
      background: transparent;
      color: #f4fbff;
      box-shadow: inset 0 0 0 1px rgba(232, 249, 253, .5);
    }
    .vl-hud-clear-btn:is(:hover, [data-confirming-clear]):not(:disabled) {
      background: #fdecea;
      color: #852520;
    }
    .vl-hud-clear-btn:focus-visible { outline: 2px solid #9fe9ed; outline-offset: 2px; }
    .vl-hud-label {
      font-size: 11px;
      letter-spacing: .03em;
      text-transform: uppercase;
      color: rgba(232, 249, 253, .82);
    }
    .vl-hud-head {
      cursor: grab;
    }
    .vl-hud-head.dragging {
      cursor: grabbing;
    }
    .vl-hud-hide-btn {
      margin-left: auto;
      background: transparent;
      color: rgba(232, 249, 253, .55);
      font-size: 18px;
      line-height: 1;
      padding: 0 5px;
      border-radius: 8px;
      font-weight: 300;
      min-width: unset;
      flex-shrink: 0;
    }
    .vl-hud-hide-btn:hover {
      background: rgba(232, 249, 253, .12);
      color: #f4fbff;
      transform: none;
      box-shadow: none;
    }
    .vl-hud-mini {
      position: fixed;
      bottom: 16px;
      right: 16px;
      z-index: 2147483647;
      width: 36px;
      height: 36px;
      border-radius: 999px;
      background: #102d41;
      border: 1px solid rgba(173, 216, 230, .2);
      box-shadow: 0 8px 18px rgba(3, 20, 30, .3);
      cursor: grab;
      display: none;
      align-items: center;
      justify-content: center;
      backdrop-filter: blur(14px);
      -webkit-backdrop-filter: blur(14px);
      transition: transform .16s ease, box-shadow .16s ease;
    }
    .vl-hud-mini.visible { display: flex; }
    .vl-hud-mini:hover {
      transform: scale(1.1);
      box-shadow: 0 10px 24px rgba(3, 20, 30, .44);
    }
    .vl-hud-mini-dot {
      width: 10px;
      height: 10px;
      border-radius: 999px;
      background: #0f8b8d;
      box-shadow: 0 0 0 4px rgba(15, 139, 141, .18);
    }
  `;
  hudShadow.appendChild(style);

  hudContainer = document.createElement('div');
  hudContainer.className = 'vl-hud hidden';

  const head = document.createElement('div');
  head.className = 'vl-hud-head';

  const dot = document.createElement('span');
  dot.className = 'vl-hud-dot';

  const label = document.createElement('span');
  label.className = 'vl-hud-label';
  label.textContent = 'VaxLink';

  const hideBtn = document.createElement('button');
  hideBtn.className = 'vl-hud-btn vl-hud-hide-btn';
  hideBtn.title = 'Hide VaxLink HUD';
  hideBtn.setAttribute('aria-label', 'Hide VaxLink HUD');
  hideBtn.textContent = '−';
  hideBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    setHudHidden(true);
  });

  head.appendChild(dot);
  head.appendChild(label);
  head.appendChild(hideBtn);
  hudContainer.appendChild(head);

  hudQueueWrap = document.createElement('div');
  hudQueueWrap.className = 'vl-hud-queue hidden';

  hudCountEl = document.createElement('span');
  hudCountEl.className = 'vl-hud-count';
  hudCountEl.textContent = '0';

  const hudClearBtn = document.createElement('button');
  hudClearBtn.type = 'button';
  hudClearBtn.className = 'vl-hud-btn vl-hud-clear-btn';
  hudClear = globalThis.VaxLinkTrayClear.bindTrayClear(hudClearBtn, {
    label: 'Immunization',
    clear: clearHudQueue,
    feedback: showHudClearFeedback,
    reviewReserved: reviewReservedHudDose,
    observe: (result) => {
      const trace = chartActivity?.begin('multiple', 'none');
      if (trace)
        chartActivity.record(trace, 'tray_clear', { source: 'hud', result });
    }
  });

  hudQueueWrap.appendChild(hudCountEl);
  hudQueueWrap.appendChild(hudClearBtn);
  hudContainer.appendChild(hudQueueWrap);

  hudQueueListEl = document.createElement('div');
  hudQueueListEl.className = 'vl-hud-list hidden';
  hudContainer.appendChild(hudQueueListEl);
  hudShadow.appendChild(hudContainer);

  hudMiniEl = document.createElement('button');
  hudMiniEl.className = 'vl-hud-mini';
  hudMiniEl.title = 'Show VaxLink HUD';
  hudMiniEl.setAttribute('aria-label', 'Show VaxLink HUD');
  const miniDot = document.createElement('span');
  miniDot.className = 'vl-hud-mini-dot';
  hudMiniEl.appendChild(miniDot);
  // Mini: mousedown starts potential drag; mouseup without movement restores HUD
  hudMiniEl.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    hudMiniPointerDown = true;
    hudMiniDidDrag = false;
    const rect = hudMiniEl.getBoundingClientRect();
    hudMiniDragOffsetX = e.clientX - rect.left;
    hudMiniDragOffsetY = e.clientY - rect.top;
    hudMiniDownX = e.clientX;
    hudMiniDownY = e.clientY;
    hudMiniEl.style.cursor = 'grabbing';
    e.preventDefault();
  });
  hudShadow.appendChild(hudMiniEl);

  document.body.appendChild(hudHost);

  // Drag-to-move: drag the head to reposition the HUD
  head.addEventListener('mousedown', (e) => {
    if (e.button !== 0) return;
    hudIsDragging = true;
    const rect = hudContainer.getBoundingClientRect();
    hudDragOffsetX = e.clientX - rect.left;
    hudDragOffsetY = e.clientY - rect.top;
    head.classList.add('dragging');
    e.preventDefault();
  });

  document.addEventListener('mousemove', (e) => {
    if (hudIsDragging) {
      let newLeft = e.clientX - hudDragOffsetX;
      let newTop = e.clientY - hudDragOffsetY;
      newLeft = Math.max(
        0,
        Math.min(window.innerWidth - hudContainer.offsetWidth, newLeft)
      );
      newTop = Math.max(
        0,
        Math.min(window.innerHeight - hudContainer.offsetHeight, newTop)
      );
      applyHudPosition({ left: newLeft, top: newTop });
    } else if (hudMiniPointerDown) {
      const dx = e.clientX - hudMiniDownX;
      const dy = e.clientY - hudMiniDownY;
      if (!hudMiniDidDrag && Math.abs(dx) + Math.abs(dy) > 4) {
        hudMiniDidDrag = true;
      }
      if (hudMiniDidDrag) {
        let newLeft = e.clientX - hudMiniDragOffsetX;
        let newTop = e.clientY - hudMiniDragOffsetY;
        newLeft = Math.max(0, Math.min(window.innerWidth - 36, newLeft));
        newTop = Math.max(0, Math.min(window.innerHeight - 36, newTop));
        hudCurrentLeft = newLeft;
        hudCurrentTop = newTop;
        applyMiniPosition();
      }
    }
  });

  document.addEventListener('mouseup', () => {
    if (hudIsDragging) {
      hudIsDragging = false;
      head.classList.remove('dragging');
      if (hudCurrentLeft !== null && hudCurrentTop !== null) {
        chrome.storage.local.set({
          [HUD_POSITION_KEY]: { left: hudCurrentLeft, top: hudCurrentTop }
        });
      }
    } else if (hudMiniPointerDown) {
      hudMiniPointerDown = false;
      hudMiniEl.style.cursor = '';
      if (hudMiniDidDrag) {
        chrome.storage.local.set({
          [HUD_POSITION_KEY]: { left: hudCurrentLeft, top: hudCurrentTop }
        });
      } else {
        setHudHidden(false);
      }
    }
  });

  window.addEventListener('focus', updateHudState);
  watchForLockedScanResume();
  // Restore saved position and hidden state
  readChartStorage([HUD_POSITION_KEY, HUD_HIDDEN_KEY], (stored) => {
    if (stored && stored[HUD_POSITION_KEY]) {
      applyHudPosition(stored[HUD_POSITION_KEY]);
    }
    if (stored && stored[HUD_HIDDEN_KEY]) {
      hudUserHidden = true;
      hudContainer.classList.add('hidden');
      hudMiniEl.classList.add('visible');
      applyMiniPosition();
    }
    updateHudState();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const showDefaultHud =
      HUD_HIDDEN_KEY in changes &&
      changes[HUD_HIDDEN_KEY].newValue === undefined;
    if (showDefaultHud) hudUserHidden = false;
    if (HUD_POSITION_KEY in changes) {
      const position = changes[HUD_POSITION_KEY].newValue;
      if (position) {
        applyHudPosition(position);
      } else {
        hudIsDragging = hudMiniPointerDown = false;
        head.classList.remove('dragging');
        hudMiniEl.style.cursor = '';
        hudCurrentLeft = hudCurrentTop = null;
        for (const property of ['left', 'top', 'right', 'bottom'])
          hudContainer.style.removeProperty(property);
      }
      applyMiniPosition();
    }
    updateChartCatalogueNotice(changes);
    if (MULTIPLE_INJECT_QUEUE_KEY in changes)
      syncHudDoseReview(changes[MULTIPLE_INJECT_QUEUE_KEY].newValue ?? []);
    if (SCANNER_LOCK_SESSION_KEY in changes) {
      const session = changes[SCANNER_LOCK_SESSION_KEY].newValue;
      updateResumeLockState(session?.state === 'locked', session);
    }
    if (
      showDefaultHud ||
      MULTIPLE_INJECT_QUEUE_KEY in changes ||
      SCANNER_LOCK_SESSION_KEY in changes ||
      SINGLE_SCAN_AUTOFILL_KEY in changes ||
      GRID_SCAN_AUTOFILL_KEY in changes ||
      GRID_DETAIL_AUTOFILL_KEY in changes ||
      WORKFLOW_MODE_KEY in changes
    ) {
      updateHudState(changes[MULTIPLE_INJECT_QUEUE_KEY]?.newValue);
    }
  });
}

function applyHudPosition({ left, top }) {
  hudCurrentLeft = left;
  hudCurrentTop = top;
  hudContainer.style.bottom = 'auto';
  hudContainer.style.right = 'auto';
  hudContainer.style.left = left + 'px';
  hudContainer.style.top = top + 'px';
}

function applyMiniPosition() {
  if (!hudMiniEl) return;
  if (hudCurrentLeft !== null && hudCurrentTop !== null) {
    hudMiniEl.style.removeProperty('bottom');
    hudMiniEl.style.removeProperty('right');
    hudMiniEl.style.left = hudCurrentLeft + 'px';
    hudMiniEl.style.top = hudCurrentTop + 'px';
  } else {
    hudMiniEl.style.removeProperty('left');
    hudMiniEl.style.removeProperty('top');
    hudMiniEl.style.bottom = '16px';
    hudMiniEl.style.right = '16px';
  }
}

function setHudHidden(hidden) {
  hudUserHidden = hidden;
  if (hidden) hudClear?.dismiss();
  if (hudContainer) hudContainer.classList.toggle('hidden', hidden);
  if (hudMiniEl) {
    hudMiniEl.classList.toggle('visible', hidden);
    if (hidden) applyMiniPosition();
  }
  chrome.storage.local.set({ [HUD_HIDDEN_KEY]: hidden });
  recordHudRender();
}

let hudTrayRead = 0;
let lastHudRender;

function recordHudRender() {
  if (!hudQueueListEl || !hudCountEl || !isPanoramaRecordImmsPage()) return;
  const visible = !hudUserHidden && activeWorkflowMode === 'immunization';
  const fields = {
    rows: Number(hudCountEl.textContent) || 0,
    displayed: visible ? hudQueueListEl.children.length : 0,
    removing: visible
      ? hudQueueListEl.querySelectorAll('[data-removing]').length
      : 0
  };
  const signature = JSON.stringify(fields);
  if (
    lastHudRender?.signature === signature &&
    chartActivity?.isCurrent?.(lastHudRender.trace)
  )
    return;
  const trace = chartActivity?.begin('multiple', 'none');
  if (trace) {
    chartActivity.record(trace, 'hud_render', fields);
    lastHudRender = { signature, trace };
  }
}

function updateHudTrayAvailability(doses) {
  const tokens = doses.map(({ token }) => token);
  if (
    tokens.length === hudTrayReservationTokens.length &&
    tokens.every((token, index) => token === hudTrayReservationTokens[index])
  )
    return;
  hudTrayReservationTokens = tokens;
  // The open popup can re-read availability when Details changes on this tab.
  void chrome.runtime
    .sendMessage({ action: 'trayAvailabilityChanged' })
    ?.catch(() => {});
  if (hudInitialized) updateHudState();
}

function updateHudState(savedRows) {
  updateLockedScanResume(true);
  const read = ++hudTrayRead;
  if (Array.isArray(savedRows)) render(savedRows);
  else
    readChartStorage([MULTIPLE_INJECT_QUEUE_KEY], (stored) => {
      if (read !== hudTrayRead) return;
      const rows = stored?.[MULTIPLE_INJECT_QUEUE_KEY];
      render(Array.isArray(rows) ? rows : []);
    });

  function render(rows) {
    const count = rows.length;
    const shouldShow = isPanoramaRecordImmsPage();
    const showQueueControls =
      activeWorkflowMode === 'immunization' && count > 0;

    if (hudContainer) {
      hudContainer.classList.toggle('hidden', !shouldShow || hudUserHidden);
    }
    if (hudMiniEl) {
      hudMiniEl.classList.toggle('visible', shouldShow && hudUserHidden);
    }
    if (hudQueueWrap) {
      hudQueueWrap.classList.toggle('hidden', !showQueueControls);
    }
    if (hudCountEl) {
      hudCountEl.textContent = String(count);
    }
    if (!shouldShow || activeWorkflowMode !== 'immunization')
      hudClear?.dismiss();
    hudClear?.update(rows);
    renderHudQueueList(rows, showQueueControls);
    recordHudRender();
  }
}
