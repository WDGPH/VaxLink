const {
  getTrayRemainingDoses,
  getTrayDoseFields,
  canPinTrayDose,
  defaultChartDose
} = globalThis.VaxLinkTrayDoses;

const DOSE_RESERVATION_OPERATIONS = [
  'reserve_dose',
  'stop_dose',
  'review_dose'
];
const DOSE_IN_USE = 'This dose is already in use in another chart.';
const DOSE_REVIEW =
  'The chart may already contain this scan. Check the original chart before using it again.';

function doseReservations(row) {
  return Array.isArray(row?.dose_reservations) ? row.dose_reservations : [];
}

function withDoseReservations(row, reservations) {
  const updated = { ...row };
  delete updated.unused_dose_release;
  if (reservations.length) updated.dose_reservations = reservations;
  else delete updated.dose_reservations;
  return updated;
}

async function findInactiveDoseDocument(storageKey, payload) {
  if (
    storageKey !== MULTIPLE_INJECT_QUEUE_KEY ||
    typeof payload?.id !== 'string' ||
    typeof payload.token !== 'string'
  )
    return null;
  const stored = await getStorage([storageKey]);
  const rows = Array.isArray(stored[storageKey]) ? stored[storageKey] : [];
  const row = rows.find((row) => row?.id === payload.id);
  const reservation = doseReservations(row).find(
    ({ token }) => token === payload.token
  );
  if (!reservation || reservation.review) return null;

  // Ask the original document outside the queue writer. An inactive or frozen
  // tab cannot delay an unrelated capture.
  const inactive = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve(false), 900);
    chrome.tabs.sendMessage(
      reservation.tabId,
      { action: 'isDoseReservationActive', token: reservation.token },
      { documentId: reservation.documentId },
      (response) => {
        clearTimeout(timer);
        const error = chrome.runtime.lastError;
        // An absent reply does not tell us whether the original chart is done.
        resolve(
          error
            ? /No (?:tab|document) with id/i.test(error.message)
            : response?.active === false
        );
      }
    );
  });
  return inactive ? reservation : null;
}
