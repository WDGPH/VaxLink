import { sendRuntimeMessage } from './browser.js';
import { downloadTextFile } from './activity.js';

function setupRecentActivityControls(carrySupportPage) {
  const section = document.getElementById('recentActivitySettings');
  if (!section) return;
  const toggle = document.getElementById('recentActivityToggle');
  const status = document.getElementById('recentActivityStatus');
  const notice = document.getElementById('recentActivityNotice');
  const exportButton = document.getElementById('exportRecentActivityBtn');
  const emailButton = document.getElementById('emailRecentActivityBtn');
  const emailLink = document.getElementById('openSupportEmailLink');
  const filename = 'vaxlink-debug-details.json';
  const subject = carrySupportPage
    ? 'VaxLink autofill issue'
    : 'VaxLink troubleshooting details';
  const body = [
    carrySupportPage
      ? 'VaxLink did not fill the expected vaccine details.'
      : 'I need help with VaxLink.',
    '',
    'I downloaded the Debug log from VaxLink Settings.',
    `[Attach ${filename} from Downloads before sending.]`,
    '',
    'Describe what happened here.'
  ].join('\r\n');
  emailLink.href = `mailto:innovation@wdgpublichealth.ca?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
  let snapshot = null;
  let busy = false;
  let requestNumber = 0;

  function render(message) {
    if (!busy) toggle.checked = snapshot?.enabled === true;
    toggle.disabled = busy || !snapshot;
    exportButton.disabled = busy || !snapshot?.enabled;
    emailButton.disabled = exportButton.disabled;
    const retained = snapshot?.retained ?? 0;
    status.textContent = snapshot
      ? `${retained.toLocaleString()} ${retained === 1 ? 'event' : 'events'}`
      : '';
    const overwritten = snapshot?.overwritten ?? 0;
    notice.textContent =
      message ||
      (overwritten
        ? `${overwritten.toLocaleString()} older ${overwritten === 1 ? 'event was' : 'events were'} removed to make room.`
        : carrySupportPage && !retained
          ? snapshot?.enabled
            ? 'Recording is on. Reproduce the issue on a training chart.'
            : 'Turn on troubleshooting before reproducing the issue on a training chart.'
          : carrySupportPage
            ? 'Review the downloaded details, then attach them to the email draft.'
            : '');
  }

  async function request(
    action = 'getRecentActivity',
    payload = {},
    email = false
  ) {
    if (busy) return;
    const number = ++requestNumber;
    if (action !== 'getRecentActivity') {
      busy = true;
      render();
    }
    let message;
    try {
      const result = await sendRuntimeMessage({ action, ...payload });
      if (number !== requestNumber) return;
      if (!result?.success) throw new Error();
      snapshot = result;
      if (action === 'exportRecentActivity') {
        const {
          format,
          build,
          settingsAtExport,
          trayAtExport,
          retained,
          overwritten,
          rows
        } = result;
        if (!retained && !trayAtExport) {
          message = 'There are no troubleshooting details to share.';
          return;
        }
        const log = JSON.stringify(
          {
            format,
            build,
            settingsAtExport,
            trayAtExport,
            retained,
            overwritten,
            rows
          },
          null,
          2
        );
        downloadTextFile(filename, log, 'application/json;charset=utf-8');
        if (email) {
          message = `Attach ${filename} from Downloads after reviewing it.`;
          emailLink.hidden = false;
          emailLink.click();
        }
      }
    } catch (_) {
      message = 'Could not access troubleshooting details. Try again.';
    } finally {
      if (number === requestNumber) {
        busy = false;
        render(message);
      }
    }
  }

  section.hidden = false;
  toggle.addEventListener(
    'change',
    () => void request('setRecentActivity', { enabled: toggle.checked })
  );
  exportButton.addEventListener(
    'click',
    () => void request('exportRecentActivity')
  );
  emailButton.addEventListener(
    'click',
    () => void request('exportRecentActivity', {}, true)
  );
  chrome.storage.onChanged.addListener((changes, area) => {
    if (
      area === 'session' &&
      changes.vaxlink_recent_activity_v1 &&
      !document.getElementById('settingsPanel')?.hidden
    )
      void request();
  });
  return request;
}

export { setupRecentActivityControls };
