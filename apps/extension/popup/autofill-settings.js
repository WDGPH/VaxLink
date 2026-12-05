import '../shared/workflow.js';
import {
  getLocalStorage,
  readDialogChoice,
  sendRuntimeMessage,
  setLocalStorage,
  writeOutput
} from './browser.js';

const {
  AUTOFILL_PREFERENCES,
  AUTOFILL_STORAGE_KEYS,
  IMMUNIZATION_NOTES_ENABLED_KEY,
  IMMUNIZATION_NOTES_TEXT_KEY,
  readAutofillPreferences
} = globalThis.VaxLinkWorkflow;
const toggleIds = {
  singleImmunization: 'singleScanAutofillToggle',
  multipleImmunizationsGrid: 'gridScanAutofillToggle',
  multipleImmunizationsDetails: 'gridDetailAutofillToggle',
  autoResolveFunding: 'autoResolveFundingToggle',
  drainImmunizationTray: 'drainImmunizationTrayToggle',
  administrationDate: 'adminDateAutofillToggle',
  administrationTime: 'adminTimeAutofillToggle',
  routineReason: 'reasonAutofillToggle',
  consentObtained: 'consentAutofillToggle',
  immunizationNotes: 'immunizationNotesToggle'
};
let savedNotesText = '';

function showError(element, message) {
  element.textContent = message;
  element.hidden = !message;
}

async function loadAutofillSettings() {
  const stored = await getLocalStorage(AUTOFILL_STORAGE_KEYS).catch(() => null);
  const enabled = readAutofillPreferences(stored);
  for (const [name, id] of Object.entries(toggleIds)) {
    const toggle = document.getElementById(id);
    if (toggle) toggle.checked = enabled[name];
  }
  const toggle = document.getElementById(toggleIds.immunizationNotes);
  if (!toggle) return;
  toggle.disabled = !stored;
  const controls = document.getElementById('immunizationNotesControls');
  controls.hidden = !enabled.immunizationNotes;
  const dialog = document.getElementById('immunizationNotesDialog');
  if (controls.hidden && dialog.open) dialog.close();
  const text = stored?.[IMMUNIZATION_NOTES_TEXT_KEY];
  savedNotesText = typeof text === 'string' ? text : '';
  showError(
    document.getElementById('immunizationNotesSettingsError'),
    stored
      ? ''
      : 'Could not load immunization notes settings. Reopen VaxLink to try again.'
  );
}

async function setAutofillSetting(key, enabled) {
  try {
    await setLocalStorage({ [key]: !!enabled });
  } catch (error) {
    if (key === IMMUNIZATION_NOTES_ENABLED_KEY) {
      await loadAutofillSettings();
      showError(
        document.getElementById('immunizationNotesSettingsError'),
        'Could not save the immunization notes setting. Try again.'
      );
      return;
    }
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
  bindImmunizationNotesEditor();
}

function bindImmunizationNotesEditor() {
  const configure = document.getElementById('configureImmunizationNotesBtn');
  if (!configure) return;
  const dialog = document.getElementById('immunizationNotesDialog');
  const text = document.getElementById('immunizationNotesText');
  const saveError = document.getElementById('immunizationNotesSaveError');
  const form = dialog.querySelector('form');
  const save = form.querySelector('button[value="save"]');
  const cancel = form.querySelector('button[value="cancel"]');
  configure.addEventListener('click', () => {
    text.value = savedNotesText;
    showError(saveError, '');
    dialog.showModal();
  });
  dialog.addEventListener('cancel', (event) => {
    if (save.disabled) event.preventDefault();
  });
  form.addEventListener('submit', async (event) => {
    if (event.submitter !== save) return;
    event.preventDefault();
    const note = text.value;
    save.disabled = cancel.disabled = text.readOnly = true;
    showError(saveError, '');
    try {
      await setLocalStorage({ [IMMUNIZATION_NOTES_TEXT_KEY]: note });
      savedNotesText = note;
      dialog.close();
    } catch {
      showError(saveError, 'Could not save the note text. Try again.');
      text.focus();
    } finally {
      save.disabled = cancel.disabled = text.readOnly = false;
    }
  });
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
