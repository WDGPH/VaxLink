import '../shared/workflow.js';
import { getLocalStorage, setLocalStorage, writeOutput } from './browser.js';

const {
  AUTO_RESOLVE_FUNDING_KEY,
  AUTOFILL_PREFERENCES,
  AUTOFILL_STORAGE_KEYS,
  HUD_POSITION_KEY,
  readAutofillPreferences
} = globalThis.VaxLinkWorkflow;
const toggleIds = {
  singleImmunization: 'singleScanAutofillToggle',
  multipleImmunizationsGrid: 'gridScanAutofillToggle',
  multipleImmunizationsDetails: 'gridDetailAutofillToggle',
  autoResolveFunding: 'autoResolveFundingToggle',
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
  const resetHud = document.getElementById('resetHudPositionBtn');
  resetHud?.addEventListener('click', async () => {
    const status = document.getElementById('resetHudPositionStatus');
    try {
      await globalThis.withVaxLinkStorage(() =>
        chrome.storage.local.remove(HUD_POSITION_KEY)
      );
      status.textContent = 'HUD position reset.';
    } catch {
      status.textContent = 'Could not reset the HUD position. Try again.';
    }
  });

  for (const [name, id] of Object.entries(toggleIds)) {
    const field = document.getElementById(id);
    const [key] = AUTOFILL_PREFERENCES[name];
    field?.addEventListener(
      'change',
      () => void setAutofillSetting(key, field.checked)
    );
  }
}

export { bindAutofillSettings, loadAutofillSettings, AUTO_RESOLVE_FUNDING_KEY };
