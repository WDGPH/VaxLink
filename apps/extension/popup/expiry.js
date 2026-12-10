import '../shared/expiry-date.js';

export function popupExpiry(vaccine, today) {
  const { getVaccineExpiryStatus, formatExpiryDate } =
    globalThis.VaxLinkExpiryDate;
  const { date, flag } = getVaccineExpiryStatus(vaccine, today);
  const text = formatExpiryDate(date) || 'Unknown';
  // A saved expiry flag still blocks use even when the remaining dates are
  // missing or in the future. Describe the flag separately from the date.
  if (vaccine?.expiry_flag === 'expired' && flag !== 'expired') {
    return {
      text,
      tone: 'expired',
      warning: 'Marked expired',
      trayText:
        text === 'Unknown'
          ? 'Marked expired · Unknown date'
          : `Marked expired · Recorded expiry ${text}`
    };
  }
  if (flag === 'expired') {
    const warning =
      date === vaccine.barcode_expiry ? 'Past barcode expiry' : 'Expired';
    return { text, tone: flag, warning, trayText: warning + ' ' + text };
  }
  return {
    text,
    tone: flag,
    warning: '',
    trayText: text === 'Unknown' ? 'Expiry · Unknown' : 'Expires ' + text
  };
}
