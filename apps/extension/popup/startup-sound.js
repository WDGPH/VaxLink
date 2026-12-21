import '../shared/workflow.js';
import { getLocalStorage, setLocalStorage } from './browser.js';

const { STARTUP_SOUND_KEY: ENABLED } = globalThis.VaxLinkWorkflow;
const PLAYED = 'vaxlink_startup_sound_played_v1';

export async function bindStartupSound() {
  const toggle = document.getElementById('startupSoundToggle');
  const preview = document.getElementById('startupSoundPreview');
  const error = document.getElementById('startupSoundError');
  if (!toggle || !preview || !error) return;
  const sound = new Audio();
  sound.preload = 'none';
  sound.src = 'assets/daybreak.wav';

  function showError(message) {
    error.textContent = message;
    error.hidden = !message;
  }

  preview.addEventListener('click', async () => {
    showError('');
    sound.currentTime = 0;
    try {
      await sound.play();
    } catch {
      showError('Could not play Daybreak.');
    }
  });

  try {
    const stored = await getLocalStorage(ENABLED);
    toggle.checked = stored[ENABLED] === true;
  } catch {
    showError('Could not load the startup sound setting.');
    return;
  }

  toggle.disabled = false;
  toggle.addEventListener('change', async () => {
    toggle.disabled = true;
    showError('');
    if (!toggle.checked) sound.pause();
    try {
      await setLocalStorage({ [ENABLED]: toggle.checked });
    } catch {
      toggle.checked = !toggle.checked;
      showError('Could not save the startup sound setting.');
    } finally {
      toggle.disabled = false;
    }
  });

  if (!toggle.checked) return;
  try {
    const session = await chrome.storage.session.get(PLAYED);
    if (session[PLAYED] || !toggle.checked) return;
    await sound.play();
    await chrome.storage.session.set({ [PLAYED]: true });
  } catch {
    // A blocked playback attempt can be retried on the next popup open.
  }
}
