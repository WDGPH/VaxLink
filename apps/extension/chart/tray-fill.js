function buildAutofillPayloadFromQueueRecord(record) {
  if (!record) return null;
  const payload = {
    ...globalThis.VaxLinkScanData.queueRecordVaccineFields(record),
    scanned_at: record.scanned_at || '',
    expiry:
      record.expiry || record.barcode_expiry || record.inventory_expiry || '',
    inventory_expiry: record.inventory_expiry || record.barcode_expiry || '',
    nvc_lot_expiry: record.nvc_lot_expiry || '',
    expiry_flag: record.expiry_flag || '',
    expiry_days_remaining: record.expiry_days_remaining ?? '',
    expiry_source:
      record.expiry_source || (record.barcode_expiry ? 'barcode' : 'none'),
    reference_only: record.reference_only === true,
    barcode_expiry: record.barcode_expiry || ''
  };
  return payload;
}

function createAutofillResult(status, extra = {}) {
  return { status, ...extra };
}

function isAutofillSuccess(result) {
  return !!result && result.status === 'success';
}

function isAutofillPending(result) {
  return !!result && result.status === 'pending';
}

function trayDoseReviewMessage(record) {
  const name = record?.tradename || record?.generic_name || record?.name;
  const dose = [name, record?.lot && `Lot ${record.lot}`]
    .filter(Boolean)
    .join(' · ');
  return `VaxLink could not verify ${dose || 'the held dose'}. In the Immunization tray, select “Check original chart” and compare the vaccine and lot before using this dose again.`;
}

function mutateQueueViaBackground(
  storageKey,
  operation,
  payload = {},
  archiveSource
) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(
      {
        action: 'mutateQueue',
        storageKey,
        operation,
        payload,
        ...(archiveSource && { archiveSource })
      },
      (response) => {
        if (chrome.runtime.lastError || !response?.success) {
          reject(
            new Error(
              chrome.runtime.lastError?.message ||
                response?.error ||
                'Tray update failed'
            )
          );
        } else {
          resolve(response);
        }
      }
    );
  });
}

async function useTrayVaccine(
  recordId,
  contextToken,
  scannerRoute = null,
  scannerResultSound = false
) {
  if (
    typeof recordId !== 'string' ||
    !recordId.trim() ||
    activeWorkflowMode === 'inventory'
  )
    throw new Error('Choose an available dose in the chart tray.');
  const context = getPanoramaFormContext();
  const current = () =>
    isScannerDeliveryContextCurrent(contextToken, context.kind, !scannerRoute);
  if (!current() || !context.ready || document.visibilityState !== 'visible')
    throw new Error(globalThis.VaxLinkTrayDoses.formNotReadyMessage);
  // A live scan can reach this route check as staff confirm Resume.
  if (
    scannerRoute &&
    (resumeRunning ||
      context.kind !== 'multiple_grid' ||
      autofillSettings[GRID_SCAN_AUTOFILL_KEY] === false ||
      !isPanoramaChartActive() ||
      Date.now() >= scannerRoute.startBy ||
      !(await checkPanoramaScannerRoute({ scannerRoute })) ||
      resumeRunning ||
      !current() ||
      !isPanoramaChartActive())
  )
    throw new Error('The grid changed. The vaccine remains in the tray.');

  if (
    !scannerRoute &&
    context.kind === 'multiple_detail' &&
    activeMultipleSession
  ) {
    const stored = await getLocalStorage([MULTIPLE_INJECT_QUEUE_KEY]);
    if (!current() || document.visibilityState !== 'visible')
      throw new Error(
        'Panorama changed. Check the chart and choose the vaccine again.'
      );
    const saved = stored?.[MULTIPLE_INJECT_QUEUE_KEY];
    const rows = Array.isArray(saved) ? saved : [];
    const matches = rows.filter((row) => row?.id === recordId);
    if (matches.length !== 1)
      throw new Error('This vaccine is unavailable. Choose a tray item again.');
    const [row] = matches;
    const { getTrayReservations, trayDoseUseIssue } =
      globalThis.VaxLinkTrayDoses;
    const reservations = getTrayReservations(row);
    // A stale Use click must not displace the current Detail assignment for an unavailable dose.
    const canTakeOver = detailsTrayReservations(context.kind).some(
      (dose) =>
        dose.recordId === recordId &&
        reservations.some((saved) => saved?.token === dose.token)
    );
    const issue = trayDoseUseIssue(row, canTakeOver);
    if (issue) throw new Error(issue);
  }

  const data = beginPanoramaAutofill(
    { _scannerResultSound: scannerResultSound },
    true,
    { automatic: !!scannerRoute, startBy: scannerRoute?.startBy ?? null }
  );
  // Starting a grid fill changes the writer. The next scanner frame can
  // still use its original token if it saw this same grid.
  if (scannerRoute && scannerDeliveryContext?.token === contextToken)
    scannerDeliveryContext.generation = panoramaContextGeneration;
  if (!scannerRoute && context.kind === 'multiple_detail') {
    clearCarryProblem();
    if (!(await takeOverMultipleDetail('tray_use', recordId)))
      throw new Error(trayDoseReviewMessage());
    if (
      !isPanoramaAutofillCurrent(data) ||
      document.visibilityState !== 'visible'
    )
      throw new Error(
        'Panorama changed. Check the chart and choose the vaccine again.'
      );
  }

  data._vaxlinkOwner.scannerRoute = scannerRoute;
  const fallback =
    !scannerRoute &&
    failedGridCarry?.recordId === recordId &&
    failedGridCarry.form === data._vaxlinkOwner.form &&
    failedGridCarry.step === data._vaxlinkOwner.step;
  const result = await fillReservedTrayRecord(
    recordId,
    data,
    scannerRoute ? 'web-serial' : 'queue',
    context.kind
  );
  if (fallback && (isAutofillPending(result) || isAutofillSuccess(result))) {
    failedGridCarry = null;
    logAnalyticsEvent('chart_carry_manual_use', { workflow: 'multiple' });
  }
  return result;
}

async function fillReservedTrayRecord(
  recordId,
  ownerData,
  source,
  requiredKind,
  carriedDose = null
) {
  if (!isPanoramaAutofillCurrent(ownerData)) {
    if (carriedDose?.reserved) await releaseUnusedTrayDose(carriedDose);
    throw new Error(
      'Panorama changed. Check the chart and choose the vaccine again.'
    );
  }
  const owner = ownerData._vaxlinkOwner;
  if (owner.trayDose)
    return createAutofillResult('failed', {
      error: 'This chart already has a tray fill.'
    });
  owner.lockedResume = source === 'locked-resume';
  const dose = carriedDose || { recordId, token: crypto.randomUUID() };
  dose.owner = owner;
  owner.trayDose = dose;
  activeTrayReservations.add(dose.token);
  let keepReservation = false;
  let confirmedNoProductWrite = false;
  try {
    const { record, reserved } = await mutateQueueViaBackground(
      MULTIPLE_INJECT_QUEUE_KEY,
      'reserve_dose',
      {
        id: recordId,
        token: dose.token,
        requireReservation: !!carriedDose?.reserved
      }
    );
    dose.reserved = reserved;
    if (!reserved) activeTrayReservations.delete(dose.token);
    if (!isPanoramaAutofillCurrent(ownerData)) {
      throw new Error(
        'Panorama changed. Check the chart and choose the vaccine again.'
      );
    }
    if (
      owner.scannerRoute &&
      (!(await checkPanoramaScannerRoute({
        scannerRoute: owner.scannerRoute
      })) ||
        !isPanoramaAutofillCurrent(ownerData) ||
        autofillSettings[
          owner.gridDetail
            ? GRID_DETAIL_AUTOFILL_KEY
            : requiredKind === 'multiple_grid'
              ? GRID_SCAN_AUTOFILL_KEY
              : SINGLE_SCAN_AUTOFILL_KEY
        ] === false)
    )
      throw new Error('The grid changed. The vaccine remains in the tray.');
    if (requiredKind) {
      const current = getPanoramaFormContext();
      if (!current.ready || current.kind !== requiredKind)
        throw new Error(
          'Panorama changed. Check the chart and choose the vaccine again.'
        );
    }

    if (owner.gridDetail) {
      if (!matchesGridDetail(owner.gridDetail))
        throw new Error('The matching Enter Details step is no longer open.');
    }
    if (requiredKind === 'multiple_grid') {
      const error = showAgentMappingRequest(
        record,
        record.raw_barcode,
        'The dose is in the Immunization tray.'
      );
      if (error) return createAutofillResult('unknown_agent', { error });
    }
    if (source === 'queue')
      showChartCatalogueNotice(record, recordId, { explicitOwner: owner });
    if (
      requiredKind === 'multiple_detail' &&
      !queueRecordMatchesPanoramaAgentText(
        record,
        getPanoramaCurrentAgentSelectionText(owner.form)
      )
    ) {
      throw new Error(
        'Choose a vaccine that matches the Agent on this Panorama step.'
      );
    }
    const data = buildAutofillPayloadFromQueueRecord(record);
    if (
      !data ||
      (!String(data.lot || '').trim() &&
        !getPanoramaTradeCandidates(data).length)
    )
      throw new Error(
        'The saved vaccine has no Lot or Trade that Panorama can verify.'
      );
    data._scannerResultSound = ownerData._scannerResultSound;
    const blocked = blockIneligibleChartUse(data);
    if (blocked) return blocked;
    dose.record = record;
    data._vaxlinkOwner = owner;
    if (owner.gridDetail && hasDifferentGridDetailLot(owner.gridDetail)) {
      // This step opened from an Agent VaxLink assigned on the grid. Only
      // the sole enabled Lot can be attributed to Panorama's default.
      owner.initialLot = getPanoramaDisplayedLot(getPanoramaLotWidget());
      owner.activity ??= chartActivity?.begin('multiple', 'detail');
      const result = await cleanUpPanoramaLotMiss(data, false);
      if (!isPanoramaAutofillCurrent(data))
        return createAutofillResult('failed');
      chartActivity?.record(owner.activity, 'lot_cleanup', { result });
      chartActivity?.record(owner.activity, 'stop', {
        reason: 'different_lot_selected'
      });
      owner.lotMissNotice = true;
      if (result === 'cleared') {
        confirmedNoProductWrite = true;
        if (dose.reserved && matchesClearedGridDetailIdentity(owner))
          await releaseDetailDoseForDelete(owner, owner.activity);
        throw new Error(
          'Panorama selected a different lot. VaxLink cleared the Lot selection. Check Vaccine Details before continuing.'
        );
      }
      if (owner.writeAttempted) {
        throw new Error(
          `${DIFFERENT_GRID_DETAIL_LOT} Choose Check original chart in the VaxLink tray before reusing this dose.`
        );
      }
      throw new Error(DIFFERENT_GRID_DETAIL_LOT);
    }
    data._vaxlinkQueueContext = {
      storageKey: MULTIPLE_INJECT_QUEUE_KEY,
      recordId,
      workflow: 'multiple',
      queue: 'multiple',
      source,
      dose
    };
    if (requiredKind === 'multiple_grid') {
      owner.activity = chartActivity?.begin('multiple', 'grid');
      const assignment = runPanoramaAutofill(data, () =>
        assignTrayVaccineToGrid(data)
      );
      if (!assignment)
        return createAutofillResult('failed', {
          error: 'Check the current grid row and choose the vaccine again.'
        });
      const observed = await verifyTrayGridAssignment(assignment, data);
      const current = isPanoramaAutofillCurrent(data);
      if (observed !== 'verified' || !current) {
        const partialGridRow = Number(assignment.index) + 1;
        chartActivity?.record(owner.activity, 'grid_handoff', {
          ...(globalThis.VaxLinkRecentActivity?.validScanKey?.(record.id) && {
            scanKey: record.id
          }),
          row: partialGridRow,
          result: current ? observed : 'row_changed',
          step: 0
        });
        return createAutofillResult('failed', {
          partialGridRow,
          error: `Check the Agent and Date on row ${partialGridRow}. Check the Immunization tray before continuing.`
        });
      }
      confirmedNoProductWrite = true;
      assignment.scanNotice = showGridScanNotice(
        data,
        Number(assignment.index) + 1
      );
      keepReservation = rememberGridAssignment(
        assignment,
        dose,
        record,
        source
      );
      return createAutofillResult('grid_added', {
        carryToDetails: !!keepReservation,
        scanNoticeShown: !!assignment.scanNotice
      });
    }
    logAnalyticsEvent('autofill_attempt', {
      workflow: 'multiple',
      source,
      vaccineLabel: globalThis.vaxlinkVaccineLabel(record),
      manufacturer: record.manufacturer || '',
      expiryFlag: record.expiry_flag || ''
    });
    if (owner.gridDetail) {
      owner.carryDetailStarted = true;
      owner.gridDetail.onStarted?.();
    }
    const result = autoFillPanorama(data);
    keepReservation = isAutofillPending(result);
    if (owner.gridDetail?.scanOrder && keepReservation)
      showVaxlinkToast({ _carryScanOrder: true });
    if (!keepReservation) recordDeferredAutofillResult(data, false);
    return result;
  } finally {
    if (!keepReservation) {
      if (dose.reserved) await stopTrayDose(owner, confirmedNoProductWrite);
      else activeTrayReservations.delete(dose.token);
    }
  }
}

async function releaseUnusedTrayDose({ recordId, token }) {
  try {
    await mutateQueueViaBackground(MULTIPLE_INJECT_QUEUE_KEY, 'stop_dose', {
      id: recordId,
      token,
      written: false
    });
  } finally {
    activeTrayReservations.delete(token);
  }
}

function releaseDetailDoseForDelete(owner, trace) {
  const dose = owner.trayDose;
  owner.unusedDoseDate = readGridDetailIdentity(owner.form).date;
  const release = stopTrayDose(
    owner,
    true,
    dose,
    dose.record?.dose_tracking === 'single_use'
  ).then((released) => {
    chartActivity?.record(trace, 'lot_tray_release', {
      result: released === true ? 'released' : 'unconfirmed'
    });
    return released;
  });
  owner.unusedDose = release.then((released) =>
    released === true ? dose.record : null
  );
  return release;
}

async function stopTrayDose(
  owner,
  confirmedNoProductWrite = false,
  dose = owner?.trayDose,
  requireReleaseProof = false
) {
  if (
    !dose?.reserved ||
    owner.detailOutcome === 'verifying' ||
    dose.stopping ||
    !activeTrayReservations.has(dose.token)
  )
    return;
  owner.cancelled = true;
  dose.stopping = true;
  const written = owner.writeAttempted === true && !confirmedNoProductWrite;
  try {
    const reply = await mutateQueueViaBackground(
      MULTIPLE_INJECT_QUEUE_KEY,
      'stop_dose',
      {
        id: dose.recordId,
        token: dose.token,
        written
      }
    );
    if (!written)
      return reply.rows?.some(
        (row) =>
          row.id === dose.recordId &&
          !row.dose_reservations?.some((saved) => saved.token === dose.token) &&
          (!requireReleaseProof ||
            row.unused_dose_release?.token === dose.token)
      );
  } catch (error) {
    console.warn('VaxLink could not confirm the tray stop:', error);
  } finally {
    activeTrayReservations.delete(dose.token);
  }
  if (!owner.lotMissNotice && !toastWarningSlot?.innerHTML) {
    showVaxlinkToast({ _entryWarning: trayDoseReviewMessage(dose.record) });
  }
}

async function consumeQueueRecordAfterDeferredAutofill(queueContext) {
  const storageKey = String(queueContext?.storageKey || '').trim();
  const recordId = String(queueContext?.recordId || '').trim();
  if (!storageKey || !recordId) {
    return null;
  }

  const dose = queueContext.dose;
  let record;
  let nextRows;
  if (dose && !dose.reserved) {
    // A pin or older unknown count remains unchanged even if another popup
    // gives that row a count while this fill is in progress.
    record = dose.record;
    nextRows = (await getLocalStorage([storageKey]))[storageKey] || [];
  } else {
    const result = await mutateQueueViaBackground(storageKey, 'consume', {
      id: recordId,
      ...(dose && { token: dose.token })
    });
    record = result.consumed;
    if (dose && result.deducted === true) dose.deducted = true;
    nextRows = result.rows;
    if (dose && record) activeTrayReservations.delete(dose.token);
  }
  if (!record) return null;

  const workflow = queueContext.workflow || 'multiple';
  const source = queueContext.source || 'queue';
  const expiryFlag =
    record.expiry_flag ||
    VaxLinkExpiryDate.getExpiryStatus(
      record.inventory_expiry || record.barcode_expiry
    ).flag;
  logAnalyticsEvent('queue_used', {
    workflow,
    queue: queueContext.queue || workflow,
    source,
    count: 1,
    queueSizeAfter: nextRows.length,
    vaccineLabel: globalThis.vaxlinkVaccineLabel(record),
    manufacturer: record.manufacturer || '',
    expiryFlag
  });
  return { record, queueSizeAfter: nextRows.length };
}

function logDeferredAutofillResult(data, success, record) {
  const context = data._vaxlinkQueueContext;
  logAnalyticsEvent('autofill_result', {
    workflow: context?.workflow || data._vaxlinkOwner.mode,
    source: context
      ? context.source || 'queue'
      : data._vaxlinkResultSource || 'popup_button',
    success,
    ...(record && {
      deferred: true,
      vaccineLabel: globalThis.vaxlinkVaccineLabel(record),
      manufacturer: record.manufacturer || '',
      expiryFlag:
        record.expiry_flag ||
        VaxLinkExpiryDate.getExpiryStatus(
          record.inventory_expiry || record.barcode_expiry
        ).flag
    })
  });
}

function recordDeferredAutofillResult(data, success) {
  const owner = data._vaxlinkOwner;
  if (owner.detailOutcome) return;
  owner.detailOutcome = success ? 'verified' : 'failed';
  logDeferredAutofillResult(data, success);
  owner.onLockedResumeSettled?.(success);
}

async function finalizeDeferredPanoramaAutofill(data) {
  const owner = data._vaxlinkOwner;
  if (!isPanoramaAutofillCurrent(data) || owner.detailOutcome) return;
  // Funding retries can copy the payload, so claim this outcome on the owner.
  owner.detailOutcome = 'verifying';

  const queueContext = data._vaxlinkQueueContext;
  owner.recoveryAnchor = doseRecoveryAnchor(owner.form);
  let verified = false;
  let consumed;
  if (owner.scannerDelivery) {
    verified = await reportPanoramaScannerVerification(owner, true, data);
  } else {
    try {
      owner.trayFinalization =
        consumeQueueRecordAfterDeferredAutofill(queueContext);
      consumed = await owner.trayFinalization;
      verified = !queueContext || !!consumed;
    } catch (error) {
      console.warn('VaxLink deferred queue finalize failed:', error);
    }
  }
  owner.detailOutcome = verified ? 'verified' : 'failed';
  delete owner.trayFinalization;
  chartActivity?.record(owner.activity, 'stop', {
    reason: verified ? 'settled' : 'error'
  });
  logDeferredAutofillResult(data, verified, consumed?.record);
  owner.onLockedResumeSettled?.(verified);
  if (verified && owner.gridDetail) {
    owner.gridDetail.onVerified?.();
    logAnalyticsEvent('chart_carry_completed', { workflow: 'multiple' });
  }
  if (owner.detailOutcome === 'failed') {
    if (owner.scannerDelivery) warnAboutUnconfirmedSingleScan(data);
    await stopTrayDose(owner);
  } else if (!owner.lockedResume && isPanoramaAutofillCurrent(data)) {
    showVaxlinkToast(data);
  }
}

function autoFillPanorama(data) {
  try {
    if (isHandsFreeSupportedPage() && isPanoramaImmunizationPage()) {
      if (!isPanoramaAutofillCurrent(data))
        return createAutofillResult('failed', {
          error: 'Autofill stopped: form changed or manual takeover'
        });
      const panoramaResult = runPanoramaAutofill(data, () =>
        fillPanoramaImmunizationFields(data)
      );
      return panoramaResult;
    }

    return createAutofillResult('failed', {
      error: 'Open a Panorama immunization form'
    });
  } catch (e) {
    console.error('Auto-fill error:', e);
    return createAutofillResult('failed', {
      error: e.message || 'Auto-fill failed'
    });
  }
}
