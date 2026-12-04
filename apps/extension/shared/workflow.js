(() => {
  const WORKFLOW_MODE_KEY = 'vaxlink_workflow_mode_v1';
  const HUD_POSITION_KEY = 'vaxlink_hud_position_v1';
  const HUD_HIDDEN_KEY = 'vaxlink_hud_hidden_v1';
  const AUDIO_FEEDBACK_KEY = 'vaxlink_audio_feedback_enabled_v1';
  const SETTINGS_PANEL_OPEN_KEY = 'vaxlink_settings_panel_open_v1';
  const SINGLE_SCAN_AUTOFILL_KEY = 'vaxlink_single_scan_autofill_v1';
  const GRID_SCAN_AUTOFILL_KEY = 'vaxlink_grid_scan_autofill_v1';
  const GRID_DETAIL_AUTOFILL_KEY = 'vaxlink_grid_detail_autofill_v1';
  const AUTO_RESOLVE_FUNDING_KEY = 'vaxlink_auto_resolve_funding_v1';
  const legacyDateTime = 'vaxlink_administered_datetime_autofill_v1';
  const legacyReasonConsent = 'vaxlink_reason_consent_autofill_v1';
  const AUTOFILL_PREFERENCES = {
    singleImmunization: [SINGLE_SCAN_AUTOFILL_KEY],
    multipleImmunizationsGrid: [GRID_SCAN_AUTOFILL_KEY],
    multipleImmunizationsDetails: [GRID_DETAIL_AUTOFILL_KEY],
    administrationDate: [
      'vaxlink_administered_date_autofill_v1',
      legacyDateTime
    ],
    administrationTime: [
      'vaxlink_administered_time_autofill_v1',
      legacyDateTime
    ],
    routineReason: ['vaxlink_reason_autofill_v1', legacyReasonConsent],
    consentObtained: ['vaxlink_consent_autofill_v1', legacyReasonConsent],
    autoResolveFunding: [AUTO_RESOLVE_FUNDING_KEY],
    drainImmunizationTray: ['vaxlink_drain_immunization_tray_v1']
  };
  const AUTOFILL_STORAGE_KEYS = [
    ...new Set(Object.values(AUTOFILL_PREFERENCES).flat())
  ];

  // The combined settings supply the default until each field is set separately.
  function readAutofillPreferences(stored) {
    return Object.fromEntries(
      Object.entries(AUTOFILL_PREFERENCES).map(([name, [key, legacyKey]]) => [
        name,
        (stored?.[key] ?? (legacyKey && stored?.[legacyKey])) !== false
      ])
    );
  }

  function normalizeWorkflowMode(stored) {
    return stored?.[WORKFLOW_MODE_KEY] === 'inventory'
      ? 'inventory'
      : 'immunization';
  }

  globalThis.VaxLinkWorkflow = Object.freeze({
    WORKFLOW_MODE_KEY,
    HUD_POSITION_KEY,
    HUD_HIDDEN_KEY,
    AUDIO_FEEDBACK_KEY,
    SETTINGS_PANEL_OPEN_KEY,
    SINGLE_SCAN_AUTOFILL_KEY,
    GRID_SCAN_AUTOFILL_KEY,
    GRID_DETAIL_AUTOFILL_KEY,
    AUTO_RESOLVE_FUNDING_KEY,
    AUTOFILL_PREFERENCES,
    AUTOFILL_STORAGE_KEYS,
    readAutofillPreferences,
    normalizeWorkflowMode
  });
})();
