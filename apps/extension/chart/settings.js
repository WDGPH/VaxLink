function isHandsFreeSupportedPage() {
  return window.top === window.self && isPanoramaRecordImmsPage();
}

function isPanoramaRecordImmsPage() {
  return isSupportedChartUrl(window.location.href);
}

const contentManifestAtLoad = chrome.runtime.getManifest();
const contentBuildAtLoad = Object.freeze({
  version: contentManifestAtLoad.version,
  versionName: contentManifestAtLoad.version_name || null,
  name: contentManifestAtLoad.name,
  fingerprint: globalThis.VAXLINK_BUILD_ID || null
});
let panoramaSettingsInitialized = false;
const chartActivity = isHandsFreeSupportedPage()
  ? globalThis.VaxLinkRecentActivity.createChartRecorder()
  : null;
const recordChartEvent = globalThis.VaxLinkActivityEvents.createRecorder(
  (metric, usage) => logAnalyticsEvent(metric, usage),
  (event, fields, trace) => chartActivity?.record(trace, event, fields)
);

const {
  WORKFLOW_MODE_KEY,
  HUD_POSITION_KEY,
  HUD_HIDDEN_KEY,
  AUDIO_FEEDBACK_KEY,
  SINGLE_SCAN_AUTOFILL_KEY,
  GRID_SCAN_AUTOFILL_KEY,
  GRID_DETAIL_AUTOFILL_KEY,
  AUTO_RESOLVE_FUNDING_KEY,
  IMMUNIZATION_NOTES_TEXT_KEY,
  AUTOFILL_STORAGE_KEYS,
  readAutofillPreferences,
  normalizeWorkflowMode
} = globalThis.VaxLinkWorkflow;
const MULTIPLE_INJECT_QUEUE_KEY = 'multiple_inject_queue_v1';
const SCANNER_LOCK_SESSION_KEY = 'vaxlink_scanner_lock_session_v1';
const CHART_INSTALLATIONS_ATTRIBUTE = 'data-vaxlink-installations';
const PANORAMA_TRAINING_HOST = 'trpanoramadhir.prod.ehealthontario.ca';
const MULTIPLE_INSTALLATIONS_WARNING =
  'Two copies of VaxLink are open on this chart. Disable the extra copy in browser extensions, then refresh the chart after checking unsaved work.';
let registeredChart = null;
let activeWorkflowMode = 'immunization';
let adminDateAutofillEnabled = true;
let adminTimeAutofillEnabled = true;
let reasonAutofillEnabled = true;
let consentAutofillEnabled = true;
let immunizationNotes = '';
let autofillSettings = {};
let audioFeedbackEnabled = true;
let hudInitialized = false;
let lastHandledScanValue = '';
let lastHandledScanAt = 0;
let audioContextRef = null;
let scannerDeliveryContext = null;
let panoramaContextGeneration = 0;
let lastHandledScanOwner = null;

function applyAutofillSettings(stored) {
  autofillSettings = stored || {};
  const preferences = readAutofillPreferences(stored);
  ({
    administrationDate: adminDateAutofillEnabled,
    administrationTime: adminTimeAutofillEnabled,
    routineReason: reasonAutofillEnabled,
    consentObtained: consentAutofillEnabled
  } = preferences);
  const notes = stored?.[IMMUNIZATION_NOTES_TEXT_KEY];
  immunizationNotes =
    preferences.immunizationNotes && typeof notes === 'string' && notes.trim()
      ? notes.replace(/\r\n?/g, '\n')
      : '';
}

function normalizeAudioFeedbackSetting(stored) {
  return !(stored && stored[AUDIO_FEEDBACK_KEY] === false);
}

function getAudioContext() {
  if (audioContextRef) return audioContextRef;
  const AudioContextCtor =
    globalThis.AudioContext || globalThis.webkitAudioContext;
  if (!AudioContextCtor) return null;
  audioContextRef = new AudioContextCtor();
  return audioContextRef;
}

function playAudioCue(kind) {
  if (!audioFeedbackEnabled) return;
  const ctx = getAudioContext();
  if (!ctx) return;
  if (ctx.state === 'suspended') {
    void ctx.resume().catch(() => undefined);
  }

  const playTone = (
    frequency,
    durationMs,
    type = 'sine',
    gainValue = 0.06,
    delayMs = 0
  ) => {
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, ctx.currentTime + delayMs / 1000);
    gain.gain.exponentialRampToValueAtTime(
      gainValue,
      ctx.currentTime + delayMs / 1000 + 0.01
    );
    gain.gain.exponentialRampToValueAtTime(
      0.0001,
      ctx.currentTime + delayMs / 1000 + durationMs / 1000
    );
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(ctx.currentTime + delayMs / 1000);
    oscillator.stop(
      ctx.currentTime + delayMs / 1000 + durationMs / 1000 + 0.02
    );
  };

  if (kind === 'success') {
    playTone(880, 90, 'sine', 0.045, 0);
    playTone(1175, 120, 'sine', 0.05, 95);
    return;
  }
  if (kind === 'error') {
    playTone(220, 220, 'square', 0.055, 0);
    return;
  }
  if (kind === 'duplicate') {
    playTone(440, 90, 'square', 0.05, 0);
    playTone(330, 110, 'square', 0.05, 120);
    return;
  }
  if (kind === 'expiry_warning') {
    playTone(980, 110, 'square', 0.06, 0);
    playTone(980, 110, 'square', 0.06, 170);
  }
}

function logAnalyticsEvent(eventType, payload = {}) {
  try {
    chrome.runtime.sendMessage(
      { action: 'logAnalyticsEvent', eventType, payload },
      () => {
        void chrome.runtime.lastError;
      }
    );
  } catch (_) {
    // Ignore analytics failures on client pages.
  }
}
