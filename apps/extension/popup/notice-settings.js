import '../shared/workflow.js';
import { getLocalStorage, setLocalStorage } from './browser.js';

const { NOTICE_LEVELS, NOTICE_SECONDS, NOTICE_STORAGE_KEYS, noticeDuration } =
  globalThis.VaxLinkWorkflow;

function renderDuration(field, stored) {
  const level = field.dataset.noticeLevel;
  const selected = noticeDuration(level, stored);
  const durations = [...NOTICE_SECONDS];
  if (selected > 0 && !durations.includes(selected))
    durations.splice(-1, 0, selected);
  if (level !== 'critical') durations.unshift('off');
  field.replaceChildren();
  for (const duration of durations) {
    const label =
      duration === 'off'
        ? 'Off (0 seconds)'
        : duration === 0
          ? 'Until dismissed'
          : `${duration} seconds`;
    field.add(new Option(label, String(duration)));
    if (duration === NOTICE_LEVELS[level].seconds)
      field.title = `Default: ${label}`;
  }
  field.value = String(selected);
}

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
    const { key } = NOTICE_LEVELS[level];
    renderDuration(field, stored);
    field.disabled = false;
    field.addEventListener('change', async () => {
      const seconds = field.value === 'off' ? 'off' : Number(field.value);
      field.disabled = true;
      try {
        await setLocalStorage({ [key]: seconds });
        stored[key] = seconds;
        showError('');
      } catch {
        renderDuration(field, stored);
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
      renderDuration(field, stored);
    }
  });
}
