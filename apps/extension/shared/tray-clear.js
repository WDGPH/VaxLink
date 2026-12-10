(() => {
  const {
    clearReservedMessage,
    clearChangedMessage,
    trayHasReservations,
    trayClearRow,
    matchesTrayRows
  } = globalThis.VaxLinkTrayDoses;

  function bindTrayClear(
    button,
    { menu, label, clear, feedback, observe, reviewReserved }
  ) {
    let rows = [];
    let confirmation = null;
    let timer;
    let busy = false;

    function render() {
      if (menu) button.toggleAttribute('data-confirming-clear', !!confirmation);
      button.textContent = confirmation ? 'Confirm clear' : 'Clear tray';
      button.setAttribute(
        'aria-label',
        confirmation ? `Confirm clear ${label} tray` : `Clear ${label} tray`
      );
      button.disabled = busy || rows.length === 0;
      button.title = trayHasReservations(rows)
        ? clearReservedMessage
        : confirmation
          ? `Remove the ${rows.length === 1 ? 'scan' : `${rows.length} scans`} from the ${label} tray`
          : `Clear the ${label} tray`;
    }

    function resetConfirmation(result) {
      if (!confirmation) return;
      clearTimeout(timer);
      confirmation = null;
      render();
      if (result) observe(result);
    }

    const dismiss = () => resetConfirmation('closed');
    menu?.addEventListener('toggle', () => {
      if (!menu.open) dismiss();
    });

    button.addEventListener('click', async () => {
      if (busy || rows.length === 0) return;
      if (trayHasReservations(rows)) {
        observe('blocked_reserved');
        if (!reviewReserved?.(rows)) feedback(clearReservedMessage, 'error');
        return;
      }
      if (!confirmation) {
        confirmation = rows.map(trayClearRow);
        observe('confirm_requested');
        render();
        timer = setTimeout(() => resetConfirmation('expired'), 5000);
        return;
      }
      const confirmed = confirmation;
      busy = true;
      resetConfirmation();
      try {
        const count = await clear(confirmed);
        const message = count
          ? `${label} tray cleared.`
          : `${label} tray is already empty.`;
        feedback(
          count && label === 'Immunization'
            ? `${message} Review any entries already in Panorama.`
            : message
        );
      } catch (error) {
        feedback(error.message, 'error');
      } finally {
        busy = false;
        render();
      }
    });

    function update(nextRows) {
      rows = nextRows;
      if (confirmation && !matchesTrayRows(rows, confirmation)) {
        resetConfirmation('changed');
        feedback(clearChangedMessage, 'error');
      } else if (confirmation && trayHasReservations(rows)) {
        resetConfirmation('blocked_reserved');
        feedback(clearReservedMessage, 'error');
      } else render();
    }
    return { update, dismiss };
  }

  globalThis.VaxLinkTrayClear = Object.freeze({ bindTrayClear });
})();
