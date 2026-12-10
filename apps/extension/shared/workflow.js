(() => {
  const WORKFLOW_MODE_KEY = 'vaxlink_workflow_mode_v1';
  const TRAY_RECEIPT_KEY = 'vaxlink_live_tray_receipt_v1';
  const TRAY_RECEIPT_TITLE = 'Scan saved to the Immunization tray';
  function trayReceiptMessage(reason) {
    if (reason === 'loading')
      return 'No chart was filled. When the form is ready, choose Use beside the scan.';
    if (reason === 'unready')
      return 'No chart was filled. Check the intended form is ready for a vaccine, then choose Use beside the scan.';
    if (reason === 'occupied')
      return 'No chart was filled. The form open when you scanned already had a vaccine. Open the intended empty form, then choose Use beside the scan.';
    return 'No chart was filled. Open a Provider Recorded or Non-Provider Recorded single form, or the Multiple Immunizations grid, then choose Use beside the scan.';
  }
  const HUD_POSITION_KEY = 'vaxlink_hud_position_v1';
  const HUD_HIDDEN_KEY = 'vaxlink_hud_hidden_v1';
  const AUDIO_FEEDBACK_KEY = 'vaxlink_audio_feedback_enabled_v1';
  const NOTICE_LEVELS = {
    routine: { key: 'vaxlink_notice_routine_seconds_v1', seconds: 15 },
    review: { key: 'vaxlink_notice_review_seconds_v1', seconds: 45 },
    critical: { key: 'vaxlink_notice_critical_seconds_v1', seconds: 0 }
  };
  const NOTICE_STORAGE_KEYS = Object.values(NOTICE_LEVELS).map(
    ({ key }) => key
  );
  const NOTICE_SECONDS = [5, 15, 45, 0];

  function noticeDuration(level, stored) {
    const { key, seconds } = NOTICE_LEVELS[level];
    const saved = stored?.[key];
    // Stored zero has always meant "until dismissed".
    if (saved === 'off' && level !== 'critical') return 'off';
    return NOTICE_SECONDS.includes(saved) || [30, 60, 120, 300].includes(saved)
      ? saved
      : seconds;
  }
  const SETTINGS_PANEL_OPEN_KEY = 'vaxlink_settings_panel_open_v1';
  const SINGLE_SCAN_AUTOFILL_KEY = 'vaxlink_single_scan_autofill_v1';
  const GRID_SCAN_AUTOFILL_KEY = 'vaxlink_grid_scan_autofill_v1';
  const GRID_DETAIL_AUTOFILL_KEY = 'vaxlink_grid_detail_autofill_v1';
  const AUTO_RESOLVE_FUNDING_KEY = 'vaxlink_auto_resolve_funding_v1';
  const IMMUNIZATION_NOTES_ENABLED_KEY =
    'vaxlink_immunization_notes_enabled_v1';
  const IMMUNIZATION_NOTES_TEXT_KEY = 'vaxlink_immunization_notes_text_v1';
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
    immunizationNotes: [IMMUNIZATION_NOTES_ENABLED_KEY],
    autoResolveFunding: [AUTO_RESOLVE_FUNDING_KEY],
    drainImmunizationTray: ['vaxlink_drain_immunization_tray_v1']
  };
  const AUTOFILL_STORAGE_KEYS = [
    ...new Set(Object.values(AUTOFILL_PREFERENCES).flat()),
    IMMUNIZATION_NOTES_TEXT_KEY
  ];

  // The combined settings supply the default until each field is set separately.
  function readAutofillPreferences(stored) {
    return Object.fromEntries(
      Object.entries(AUTOFILL_PREFERENCES).map(([name, [key, legacyKey]]) => [
        name,
        key === IMMUNIZATION_NOTES_ENABLED_KEY
          ? stored?.[key] === true
          : (stored?.[key] ?? (legacyKey && stored?.[legacyKey])) !== false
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
    TRAY_RECEIPT_KEY,
    TRAY_RECEIPT_TITLE,
    trayReceiptMessage,
    HUD_POSITION_KEY,
    HUD_HIDDEN_KEY,
    AUDIO_FEEDBACK_KEY,
    NOTICE_LEVELS,
    NOTICE_STORAGE_KEYS,
    NOTICE_SECONDS,
    noticeDuration,
    SETTINGS_PANEL_OPEN_KEY,
    SINGLE_SCAN_AUTOFILL_KEY,
    GRID_SCAN_AUTOFILL_KEY,
    GRID_DETAIL_AUTOFILL_KEY,
    AUTO_RESOLVE_FUNDING_KEY,
    IMMUNIZATION_NOTES_ENABLED_KEY,
    IMMUNIZATION_NOTES_TEXT_KEY,
    AUTOFILL_PREFERENCES,
    AUTOFILL_STORAGE_KEYS,
    readAutofillPreferences,
    normalizeWorkflowMode
  });
})();
