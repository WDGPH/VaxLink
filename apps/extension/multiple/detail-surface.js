function getPanoramaMultiStepIndicatorKey({
  scope = document,
  visibleOnly = false,
  exact = visibleOnly
} = {}) {
  const nodes = scope.querySelectorAll('div, span, td, th, strong, label');
  const pattern = exact
    ? /^(\d+)\s+of\s+(\d+)\s+immunizations?$/i
    : /\b(\d+)\s+of\s+(\d+)\s+immunizations?\b/i;
  for (const node of nodes) {
    const text = String(node.textContent || '')
      .replace(/\s+/g, ' ')
      .trim();
    const match = text.match(pattern);
    if (
      match &&
      (!visibleOnly ||
        (isVisible(node) && getComputedStyle(node).visibility === 'visible'))
    ) {
      return `${match[1]}-of-${match[2]}`;
    }
  }
  return '';
}

function readGridDetailIdentity(form) {
  const { dateField } = getPanoramaAdministeredDateTimeFields({
    _vaxlinkOwner: { form }
  });
  return {
    agent: getPanoramaCurrentAgentSelectionText(form),
    date: dateField?.value?.trim()
  };
}

function matchesClearedGridDetailIdentity(owner) {
  const session = activeMultipleSession;
  if (!session || session.url !== owner.url) return false;
  const detail = readGridDetailIdentity(owner.form);
  const matchesIdentity = (row) => {
    const { agent, date } = readMultipleRowRelation(
      row,
      detail,
      owner.detailAgent
    );
    return date && agent !== 'different';
  };
  const matches = session.rows.filter(matchesIdentity);
  // The cleared Lot no longer distinguishes repeats on the same date.
  return (
    matches.length === 1 &&
    matches[0].index === owner.gridDetail.index &&
    matches[0].agent === owner.detailAgent &&
    !session.deletedRows.some(matchesIdentity)
  );
}

function readMultipleDetailEvidence(form, step, total) {
  return {
    ...readGridDetailIdentity(form),
    step,
    total,
    lot: readMultipleLot(form)
  };
}

// Read the widget once. The caller may need evidence for the scanned Lot
// and for a different Lot carried by an earlier ambiguous Delete.
function readMultipleLot(form) {
  const widget = getPanoramaLotWidget(form);
  if (!widget) return null;
  const { select, root, label, panel } = widget;
  const checkedFunding = getPanoramaFundedRadioValue();
  const funding = isExplicitPanoramaFundingValue(checkedFunding)
    ? checkedFunding
    : undefined;
  const manufacturerLot = (text) =>
    getPanoramaManufacturerLotText(text, funding);
  const nativeOptions = panoramaLotSelectOptions(select).map((option) => ({
    value: option.value,
    lot: manufacturerLot(option.text),
    enabled: !option.disabled && !option.matches?.(':disabled')
  }));
  const observation = {
    widget,
    nativeOptions,
    selection: select?.value,
    canSearchBlankLot: select?.isConnected,
    displayed: getPanoramaNonemptyLotLabel(label?.textContent)
      ? manufacturerLot(label.textContent)
      : null,
    disabled:
      (select &&
        (!canFillPanoramaControl(select) || select.matches?.(':disabled'))) ||
      root?.getAttribute?.('aria-disabled') === 'true' ||
      root?.classList?.contains('ui-state-disabled'),
    refreshing: isPrimeFacesAjaxBusy()
  };
  if (
    nativeOptions.length ||
    observation.selection ||
    observation.disabled ||
    observation.refreshing ||
    !panel
  )
    return observation;
  // PrimeFaces may keep an earlier panel with the same ID. Its choices are
  // evidence only while the current widget owns the visible panel.
  if (!root?.contains(panel)) observation.panelStatus = 'panel_unlinked';
  else if (
    !isVisible(panel) ||
    getComputedStyle(panel).visibility !== 'visible'
  )
    observation.panelStatus = 'panel_hidden';
  else
    observation.panelOptions = panoramaLotPanelItems(panel).map((item) => ({
      lot: manufacturerLot(panoramaLotPanelItemText(item)),
      enabled:
        isVisible(item) &&
        getComputedStyle(item).visibility === 'visible' &&
        !item.classList.contains('ui-helper-hidden') &&
        !item.classList.contains('ui-state-disabled') &&
        item.getAttribute('aria-disabled') !== 'true'
    }));
  return observation;
}

function matchesGridDetail(entry) {
  const form = getPanoramaAutofillForm();
  const detail = readGridDetailIdentity(form);
  const sameAgent = panoramaAgentIdentity(detail.agent) === entry.agent;
  if (
    !sameGridDate(detail.date, entry.date) ||
    (!sameAgent &&
      (entry.beforeDeleteReorder ||
        !queueRecordMatchesPanoramaAgentText(entry.dose.record, detail.agent)))
  )
    return false;
  const { orderedRepeat, requireLotEvidence } = entry;
  if (!orderedRepeat && !requireLotEvidence) return sameAgent;
  const lot = readMultipleLot(form);
  const evidence = classifyMultipleLot(
    lot,
    entry.lot,
    entry.allowEmptyFinalLot && sameAgent
  );
  return allowsDetailLot(
    evidence,
    { orderedRepeat, requireLotEvidence: requireLotEvidence || !sameAgent },
    normalizePanoramaLotToken(entry.lot),
    (entry.skippedLots || []).map((skipped) => ({
      lotGroup: normalizePanoramaLotToken(skipped),
      nativeAbsent:
        evidence === 'native_option' &&
        classifyMultipleLot(lot, skipped) === 'native_no_match'
    }))
  );
}
