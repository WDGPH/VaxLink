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
  const matchesIdentity = (row) =>
    matchesGridDetailIdentity(row, detail, owner.detailAgent);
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
