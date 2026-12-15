(function attachExpiryDate(root) {
  function parseDateToLocal(value) {
    if (!value) return null;
    const raw = String(value).trim();
    if (!raw) return null;
    // Expiry is a calendar date. Keep the written date of an NVC timestamp,
    // rather than shifting it to the previous day in another time zone.
    // Timestamps require seconds and a UTC marker or numeric time-zone offset.
    const iso = raw.match(
      /^(\d{4})-(\d{2})-(\d{2})(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))?$/
    );
    const mdy = raw.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
    if (!iso && !mdy) return null;
    if (iso && raw.includes('T') && Number.isNaN(Date.parse(raw))) return null;
    const year = Number(iso ? iso[1] : mdy[3]);
    const month = Number(iso ? iso[2] : mdy[1]);
    const day = Number(iso ? iso[3] : mdy[2]);
    const date = new Date(year, month - 1, day);
    return date.getFullYear() === year &&
      date.getMonth() === month - 1 &&
      date.getDate() === day
      ? date
      : null;
  }

  function formatExpiryDate(value) {
    const date = parseDateToLocal(value);
    return date ? formatLocalDate(date) : '';
  }

  function formatLocalDate(date) {
    const year = String(date.getFullYear()).padStart(4, '0');
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }

  function daysUntil(expiry, today = new Date()) {
    // Local days can be 23 or 25 hours long. Compare calendar dates in UTC
    // so tomorrow always counts as one day, including clock changes.
    const calendarDay = (date) =>
      Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    return (calendarDay(expiry) - calendarDay(today)) / 86400000;
  }

  function getExpiryStatus(value, today = new Date()) {
    const expiry = parseDateToLocal(value);
    if (!expiry) return { flag: 'unknown', daysRemaining: null };
    const daysRemaining = daysUntil(expiry, today);
    if (daysRemaining < 0) return { flag: 'expired', daysRemaining };
    if (daysRemaining <= 30) return { flag: 'expiring_soon', daysRemaining };
    return { flag: 'valid', daysRemaining };
  }

  function getVaccineExpiryStatus(vaccine, today = new Date()) {
    let earliest = { flag: 'unknown', daysRemaining: null, date: '' };
    for (const value of [
      vaccine?.barcode_expiry,
      vaccine?.expiry,
      vaccine?.inventory_expiry,
      vaccine?.nvc_lot_expiry
    ]) {
      const status = getExpiryStatus(value, today);
      if (
        status.daysRemaining !== null &&
        (earliest.daysRemaining === null ||
          status.daysRemaining < earliest.daysRemaining)
      )
        earliest = { ...status, date: value };
    }
    return earliest;
  }

  function expiredVaccineDate(vaccine, today = new Date()) {
    const { flag, date } = getVaccineExpiryStatus(vaccine, today);
    return flag === 'expired' ? date : '';
  }

  function isExpiredVaccine(vaccine) {
    // Recheck calendar dates even if a saved row was still valid when scanned.
    return vaccine?.expiry_flag === 'expired' || !!expiredVaccineDate(vaccine);
  }

  function blocksChartUse(vaccine) {
    return vaccine?.reference_only === true || isExpiredVaccine(vaccine);
  }

  root.VaxLinkExpiryDate = Object.freeze({
    parseDateToLocal,
    formatLocalDate,
    formatExpiryDate,
    daysUntil,
    getExpiryStatus,
    getVaccineExpiryStatus,
    expiredVaccineDate,
    isExpiredVaccine,
    blocksChartUse
  });
})(globalThis);
