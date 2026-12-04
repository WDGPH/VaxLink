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

function bindResetSettings(finishTrayEntries) {
  const reset = document.getElementById('clearActivityBtn');
  const dialog = document.getElementById('clearActivityDialog');
  if (!reset || !dialog) return;
  const form = dialog.querySelector('form');
  const all = form.elements.namedItem('all');
  const sections = [...form.querySelectorAll('input[name="section"]')];
  const confirm = document.getElementById('confirmClearActivityBtn');
  const status = document.getElementById('clearActivityStatus');
  function syncSelection() {
    const checked = sections.filter((field) => field.checked).length;
    all.checked = checked === sections.length;
    all.indeterminate = checked > 0 && !all.checked;
    confirm.disabled = checked === 0;
  }
  form.addEventListener('change', ({ target }) => {
    if (target === all)
      for (const field of sections) field.checked = all.checked;
    syncSelection();
  });
  reset.addEventListener('click', async () => {
    form.reset();
    syncSelection();
    if ((await readDialogChoice(dialog)) !== 'clear') return;
    const selected = sections
      .filter((field) => field.checked)
      .map((field) => field.value);
    if (!selected.length) return;
    reset.disabled = true;
    status.textContent = 'Resetting…';
    try {
      if (selected.includes('trays')) await finishTrayEntries();
      const result = await sendRuntimeMessage({
        action: 'resetSelectedData',
        confirmed: true,
        sections: selected
      });
      if (!result?.success) throw new Error(result?.error);
      const scannerOnly = selected.length === 1 && selected[0] === 'scanner';
      status.textContent = [
        scannerOnly ? 'Scanner setup cleared.' : 'Selected items reset.',
        result.warning ||
          (selected.includes('scanner') && 'Choose Set up to pair again.')
      ]
        .filter(Boolean)
        .join(' ');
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
