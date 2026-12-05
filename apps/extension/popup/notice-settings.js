import '../shared/workflow.js';
import { getLocalStorage, setLocalStorage } from './browser.js';

const { NOTICE_LEVELS, NOTICE_SECONDS, NOTICE_STORAGE_KEYS, noticeSeconds } =
  globalThis.VaxLinkWorkflow;

export async function bindNoticeSettings() {
  const fields = document.querySelectorAll('select[data-notice-level]');
  const error = document.getElementById('noticeSettingsError');
  const showError = (message) => {
    error.textContent = message;
    error.hidden = !message;
  };
  let stored;
  try {
    stored = await getLocalStorage(NOTICE_STORAGE_KEYS);
  } catch {
    showError(
      'Could not load notification settings. Reopen VaxLink to try again.'
    );
    return;
  }
  for (const field of fields) {
    const level = field.dataset.noticeLevel;
    const { key, seconds: defaultSeconds } = NOTICE_LEVELS[level];
    for (const seconds of NOTICE_SECONDS) {
      const label = seconds ? `${seconds} seconds` : 'Until dismissed';
      field.add(
        new Option(
          label + (seconds === defaultSeconds ? ' (default)' : ''),
          String(seconds)
        )
      );
    }
    field.value = String(noticeSeconds(level, stored));
    field.disabled = false;
    field.addEventListener('change', async () => {
      const seconds = Number(field.value);
      field.disabled = true;
      try {
        await setLocalStorage({ [key]: seconds });
        stored[key] = seconds;
        showError('');
      } catch {
        field.value = String(noticeSeconds(level, stored));
        showError('Could not save the notification duration. Try again.');
      } finally {
        field.disabled = false;
      }
    });
  }
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    for (const field of fields) {
      const level = field.dataset.noticeLevel;
      const { key } = NOTICE_LEVELS[level];
      if (!(key in changes)) continue;
      stored[key] = changes[key].newValue;
      field.value = String(noticeSeconds(level, stored));
    }
  });
}
