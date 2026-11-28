function currentGridDetailStep() {
  const [step, , total] = getPanoramaMultiStepIndicatorKey({
    visibleOnly: true
  })
    .split('-')
    .map(Number);
  return { step, total };
}

function markGridDetailNavigation(button, action) {
  const form = getPanoramaAutofillForm();
  const { step, total } = currentGridDetailStep();
  if (
    !form?.contains(button) ||
    !isPanoramaChartActive() ||
    getPanoramaFormContext({ checkReadiness: false }).kind !==
      'multiple_detail' ||
    !step ||
    step > total
  )
    return;
  const trace = chartActivity?.begin('multiple', 'detail');
  const report = (result, position = { step, total }) =>
    chartActivity?.record(trace, 'multiple_form_action', {
      action,
      result,
      ...position
    });
  report('selected');

  const session = activeMultipleSession;
  const before = `${step}-of-${total}`;
  const pending = session?.navigation;
  if (
    !session ||
    location.href !== session.url ||
    (pending &&
      !pending.resolved &&
      (pending.history || pending.before !== before)) ||
    (pending?.resolved &&
      (pending.after !== before || pending.confirmedForm !== form)) ||
    (form !== session.form && (!form.id || form.id !== session.form.id)) ||
    (action === 'next' && step === total)
  )
    return report('marker_declined');
  const detail = readGridDetailIdentity(form);
  const owner = panoramaAutofillOwner;
  const agent = panoramaAgentIdentity(detail.agent);
  const sameOwner =
    owner?.form === form &&
    owner.url === location.href &&
    owner.step === before &&
    owner.detailAgent === agent;
  const matchesIdentity = (row) =>
    matchesGridDetailIdentity(row, detail, agent);
  const matches = session.rows.filter(matchesIdentity);
  const ordered = total === session.rows.length && session.rows[step - 1];
  const owned =
    sameOwner && matches.find(({ index }) => index === owner.gridDetail?.index);
  const unique =
    matches.length === 1 &&
    matches[0].agent === agent &&
    !session.deletedRows.some(
      (row) => row.uncertainDelete && matchesIdentity(row)
    ) &&
    matches[0];
  const unusedDose =
    action === 'delete' &&
    sameOwner &&
    sameGridDate(owner.unusedDoseDate, detail.date) &&
    owner.unusedDose;
  // On the first detail, use the grid position to skip a repeated Agent.
  // A default Lot could belong to another dose, so keep the skipped scan.
  const deletedRow =
    action === 'delete' &&
    (owned ||
      unique ||
      (step === 1 &&
        !session.detailReordered &&
        !session.deletedRows.length &&
        ordered?.agent === agent &&
        matches.includes(ordered) &&
        ordered));
  clearTimeout(pending?.timer);
  const navigation = {
    document,
    form,
    url: session.url,
    anchorUrl:
      action === 'next' && !session.url.includes('#')
        ? `${session.url}#topPageAnchor`
        : null,
    surface: gridDetailLotSurface(form),
    before,
    after:
      action === 'next'
        ? `${step + 1}-of-${total}`
        : total > 1
          ? `${Math.min(step, total - 1)}-of-${total - 1}`
          : null,
    deletedRow,
    deleting: action === 'delete',
    deleteTable:
      action === 'delete' && step === total
        ? button.closest?.('[id$=":immsDetails_dataTable"]')
        : null,
    unusedDose,
    unusedDoseToken: unusedDose ? owner.trayDose?.token : null,
    skipRoute: unusedDose
      ? owner.scannerRoute || readGridAssignmentRoute()
      : deletedRow?.entry?.route,
    canRemove: !!(unusedDose || unique),
    uncertainDelete: !owned && !unique,
    report,
    until: performance.now() + 10000
  };
  commitMultipleNavigation(session, navigation);
  report('marker_armed');
  // Once staff submit the detail, no further writes should reach the outgoing
  // form. The grid keeps its other reservations for the next step.
  if (
    panoramaAutofillOwner?.step === before &&
    !panoramaAutofillOwner.cancelled
  )
    cancelPanoramaAutofill();
  navigation.timer = setTimeout(() => {
    if (
      activeMultipleSession === session &&
      session.navigation === navigation &&
      (!navigation.resolved ||
        location.href !== session.url ||
        navigation.history === 'anchor_popstate')
    )
      failGridDetailNavigation(session, 'detail_navigation_changed');
  }, 10000);
  return true;
}

function gridDetailLotSurface(form) {
  const widget = getPanoramaLotWidget(form);
  return widget?.select || widget?.root;
}

function confirmedGridDeleteOverview(navigation, position) {
  const previous = navigation?.deleteTable;
  if (
    !previous ||
    previous.isConnected ||
    position ||
    !navigation.form.isConnected ||
    isPrimeFacesAjaxBusy()
  )
    return null;
  const overview = document.getElementById(previous.id);
  return overview?.isConnected &&
    navigation.form.contains(overview) &&
    isVisible(overview) &&
    !getPanoramaAutofillForm() &&
    overview.querySelector('button[id$=":btnAddMultiple"]') &&
    overview.querySelector(
      'tbody[id$=":immsDetails_dataTable:dataTable_data"]'
    ) &&
    !overview.querySelector(
      '#pageCounterSpan, [id$=":pageCounterSpan"], button[id$="btnRemoveNext"]'
    )
    ? overview
    : null;
}

function confirmGridDetailDelete(session, navigation, step, overview) {
  const skipped = navigation.deletedRow;
  const entry = skipped?.entry;
  const released = entry && releaseGridAssignment(entry, 'skipped', step);
  const unusedDose =
    navigation.unusedDose ||
    released?.then((confirmed) =>
      confirmed === true ? entry.dose.record : null
    );
  if (skipped) {
    session.rows = session.rows.filter((row) => row !== skipped);
    skipped.uncertainDelete = navigation.uncertainDelete;
    session.deletedRows.push(skipped);
  }
  navigation.deletedRow = null;
  navigation.unusedDose = null;
  // The confirmed step can proceed while the worker checks the released dose.
  if (!unusedDose) return;
  const chartStillShowsMultiple = () => {
    if (session.url !== location.href || !isPanoramaChartActive()) return false;
    const position = getPanoramaMultiStepIndicatorKey({ visibleOnly: true });
    if (overview)
      return confirmedGridDeleteOverview(navigation, position) === overview;
    if (
      activeMultipleSession !== session ||
      (!navigation.canRemove && session.navigation !== navigation) ||
      getPanoramaFormContext({ checkReadiness: false }).kind !==
        'multiple_detail'
    )
      return false;
    // A confirmed removal can settle while staff use Next on this batch.
    // The current visible detail must still match that batch's navigation.
    const pending = session.navigation;
    const form = getPanoramaAutofillForm();
    return pending.resolved
      ? matchesGridDetailNavigation(pending, form, position)
      : form === pending.form && position === pending.before;
  };
  void unusedDose.then(async (record) => {
    const route = await navigation.skipRoute;
    if (
      record &&
      route &&
      chartStillShowsMultiple() &&
      (await checkPanoramaScannerRoute({ scannerRoute: route })) &&
      chartStillShowsMultiple()
    )
      void handleUnusedSkippedDose(
        record,
        navigation.canRemove,
        navigation.unusedDoseToken ?? entry?.dose.token,
        chartStillShowsMultiple,
        { scannerRoute: route, archiveSource: 'detail' }
      );
  });
}

function matchesGridDetailNavigation(navigation, form, position) {
  return navigation.resolved
    ? form === navigation.confirmedForm && position === navigation.after
    : !position ||
        position === navigation.before ||
        position === navigation.after;
}

function canFollowGridDetailAnchor(navigation, form, position) {
  return (
    navigation?.anchorPush &&
    navigation.anchorUrl === location.href &&
    navigation.document === document &&
    performance.now() < navigation.until &&
    navigation.history !== 'same_url_popstate' &&
    navigation.form.isConnected &&
    form === navigation.form &&
    matchesGridDetailNavigation(navigation, form, position) &&
    isPanoramaChartActive()
  );
}

function checkGridDetailChartUrl(session, form, position) {
  const navigation = session.navigation;
  if (session.url === location.href)
    return navigation?.history !== 'anchor_popstate';
  // Keep the existing reservations while native history confirms the move.
  if (!canFollowGridDetailAnchor(navigation, form, position))
    failGridDetailNavigation(session, 'chart_url_changed');
  return false;
}

function observeGridDetailAnchor(event) {
  const navigation = activeMultipleSession?.navigation;
  if (!navigation?.anchorUrl || !event.isTrusted) return;
  // A fragment assignment is a same-document push. History traversal and
  // pushState do not establish the fragment move expected from Panorama.
  navigation.anchorPush =
    !event.userInitiated &&
    event.hashChange &&
    event.navigationType === 'push' &&
    event.destination.sameDocument &&
    location.href === navigation.url &&
    event.destination.url === navigation.anchorUrl;
}

function adoptGridDetailAnchor(session, form, position) {
  const navigation = session.navigation;
  session.url = navigation.anchorUrl;

  // The new detail can start filling before Panorama sets the fragment.
  // Carry its URL forward only for the writer confirmed by this Next.
  const owner = navigation.incomingOwner;
  if (
    owner &&
    owner === panoramaAutofillOwner &&
    !owner.cancelled &&
    owner.form === form &&
    owner.step === position &&
    owner.url === navigation.url
  )
    owner.url = session.url;
}

function keepGridCarryForDetailHistory(session, type, event) {
  const navigation = session.navigation;
  if (performance.now() >= navigation.until || !isPanoramaChartActive())
    return false;
  const form = getPanoramaAutofillForm();
  const position = getPanoramaMultiStepIndicatorKey({ visibleOnly: true });
  if (
    !matchesGridDetailNavigation(navigation, form, position) ||
    (navigation.resolved &&
      getPanoramaFormContext({ checkReadiness: false }).kind !==
        'multiple_detail')
  )
    return false;

  if (location.href === navigation.anchorUrl) {
    // Chromium emits popstate first. Only its matching hashchange can
    // follow it. A later traversal must go through ordinary cancellation.
    if (
      !event?.isTrusted ||
      !canFollowGridDetailAnchor(navigation, form, position)
    )
      return false;
    if (type === 'popstate' && !navigation.history) {
      navigation.history = 'anchor_popstate';
      adoptGridDetailAnchor(session, form, position);
    } else if (
      type === 'hashchange' &&
      navigation.history === 'anchor_popstate' &&
      event.oldURL === navigation.url &&
      event.newURL === navigation.anchorUrl
    ) {
      navigation.history = 'anchor_hashchange';
      if (navigation.resolved) clearTimeout(navigation.timer);
    } else return false;
  } else {
    if (
      type !== 'popstate' ||
      navigation.history ||
      location.href !== navigation.url ||
      session.url !== navigation.url
    )
      return false;
    navigation.history = 'same_url_popstate';
  }
  const owner = panoramaAutofillOwner;
  if (owner?.step === navigation.before && !owner.cancelled)
    cancelPanoramaAutofill();
  navigation.report(navigation.history);
  if (navigation.history !== 'anchor_popstate') void observeMultipleSession();
  return true;
}
