import '../shared/workflow.js';
import {
  getLocalStorage,
  readDialogChoice,
  sendRuntimeMessage,
  setLocalStorage,
  writeOutput
} from './browser.js';

const { AUTOFILL_PREFERENCES, AUTOFILL_STORAGE_KEYS, readAutofillPreferences } =
  globalThis.VaxLinkWorkflow;
const toggleIds = {
  singleImmunization: 'singleScanAutofillToggle',
  multipleImmunizationsGrid: 'gridScanAutofillToggle',
  multipleImmunizationsDetails: 'gridDetailAutofillToggle',
  autoResolveFunding: 'autoResolveFundingToggle',
  drainImmunizationTray: 'drainImmunizationTrayToggle',
  administrationDate: 'adminDateAutofillToggle',
  administrationTime: 'adminTimeAutofillToggle',
  routineReason: 'reasonAutofillToggle',
  consentObtained: 'consentAutofillToggle'
};
async function loadAutofillSettings() {
  const stored = await getLocalStorage(AUTOFILL_STORAGE_KEYS).catch(() => ({}));
  const enabled = readAutofillPreferences(stored);
  for (const [name, id] of Object.entries(toggleIds)) {
    const toggle = document.getElementById(id);
    if (toggle) toggle.checked = enabled[name];
  }
}

async function setAutofillSetting(key, enabled) {
  try {
    await setLocalStorage({ [key]: !!enabled });
  } catch (error) {
    writeOutput(
      error.message || 'Could not save autofill preference.',
      'error'
    );
  }
}

function bindAutofillSettings() {
  for (const [name, id] of Object.entries(toggleIds)) {
    const field = document.getElementById(id);
    const [key] = AUTOFILL_PREFERENCES[name];
    field?.addEventListener(
      'change',
      () => void setAutofillSetting(key, field.checked)
    );
  }
}

function bindResetSettings(finishTrayEntries, refresh) {
  const reset = document.getElementById('clearActivityBtn');
  const dialog = document.getElementById('clearActivityDialog');
  const form = dialog.querySelector('form');
  const all = form.elements.namedItem('all');
  const sections = [...form.querySelectorAll('input[name="section"]')];
  const confirm = document.getElementById('confirmClearActivityBtn');
  const status = document.getElementById('clearActivityStatus');
  form.addEventListener('change', ({ target }) => {
    if (target.checked && target === all) {
      for (const field of sections) field.checked = false;
    } else if (target.checked) all.checked = false;
    confirm.disabled = !all.checked && !sections.some((field) => field.checked);
  });
  reset.addEventListener('click', async () => {
    form.reset();
    confirm.disabled = true;
    if ((await readDialogChoice(dialog)) !== 'clear') return;
    const selected = sections
      .filter((field) => field.checked)
      .map((field) => field.value);
    if (!all.checked && !selected.length) return;
    reset.disabled = true;
    status.textContent = 'Resetting…';
    try {
      if (all.checked || selected.includes('trays')) await finishTrayEntries();
      const result = await sendRuntimeMessage(
        all.checked
          ? { action: 'clearLocalActivity', confirmed: true }
          : { action: 'resetSelectedData', confirmed: true, sections: selected }
      );
      if (!result?.success) throw new Error(result?.error);
      if (all.checked) await refresh();
      const message = all.checked
        ? 'Data and settings reset.'
        : 'Selected items reset.';
      status.textContent = result.warning
        ? `${message} ${result.warning}`
        : message;
    } catch (error) {
      status.textContent =
        error.message || 'Reset could not finish. Try again.';
    } finally {
      reset.disabled = false;
      reset.focus();
    }
  });
}

export { bindAutofillSettings, loadAutofillSettings, bindResetSettings };
