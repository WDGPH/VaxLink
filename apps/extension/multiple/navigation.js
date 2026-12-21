function currentGridDetailStep() {
  const [step, , total] = getPanoramaMultiStepIndicatorKey({
    visibleOnly: true
  })
    .split('-')
    .map(Number);
  return { step, total };
}

function gridDetailSiteControl(form) {
  const sites = form.querySelectorAll(
    '[id$="createImms_siteSelOne:iTermSelectOneMenu"]'
  );
  return sites.length === 1 ? sites[0] : null;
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
  if (action === 'finish') return;

  const session = activeMultipleSession;
  const before = `${step}-of-${total}`;
  const pending = session?.navigation;
  if (
    !session ||
    location.href !== session.url ||
    (pending &&
      !pending.resolved &&
      (pending.history || pending.before !== before)) ||
    (pending?.siteRejected && pending.form !== form) ||
    (pending?.resolved &&
      (pending.after !== before || pending.confirmedForm !== form)) ||
    (form !== session.form && (!form.id || form.id !== session.form.id)) ||
    // A corrected detail can now match another reserved row. Let Panorama
    // delete it, but do not infer which tray dose to remove from that match.
    (action === 'delete' && step <= session.reviewThrough) ||
    (action === 'next' && step === total) ||
    (action === 'previous' &&
      (step <= 1 ||
        session.position !== before ||
        (pending && !pending.resolved && !pending.siteRejected)))
  )
    return report('marker_declined');
  const deleting = action === 'delete';
  const detail = deleting && readGridDetailIdentity(form);
  const owner = panoramaAutofillOwner;
  const agent = detail && panoramaAgentIdentity(detail.agent);
  const sameOwner =
    detail &&
    owner?.form === form &&
    owner.url === location.href &&
    owner.step === before &&
    owner.detailAgent === agent;
  const unusedDose =
    sameOwner &&
    sameGridDate(owner.unusedDoseDate, detail.date) &&
    owner.unusedDose;
  const input = {
    stage: 'native',
    step,
    total,
    navigation: action,
    reordered: !!session.detailReordered,
    rows: deleting
      ? session.rows.map((row) => ({
          ...readMultipleRowRelation(row, detail, agent),
          row: row.detailRow,
          owned: !!(sameOwner && row.index === owner.gridDetail?.index)
        }))
      : [],
    removed: deleting
      ? session.deletedRows.map((row) => ({
          ...readMultipleRowRelation(row, detail, agent),
          uncertain: !!row.uncertainDelete
        }))
      : []
  };
  const choice = chooseNextDetailAction(input);
  const deletedRow =
    choice.row && session.rows.find((row) => row.detailRow === choice.row);
  clearTimeout(pending?.timer);
  const navigation = {
    action,
    document,
    form,
    url: session.url,
    anchorUrl:
      !deleting && !session.url.includes('#')
        ? `${session.url}#topPageAnchor`
        : null,
    surface: gridDetailLotSurface(form),
    submittedSite: deleting ? null : gridDetailSiteControl(form),
    before,
    after: !deleting
      ? `${step + (action === 'previous' ? -1 : 1)}-of-${total}`
      : total > 1
        ? `${Math.min(step, total - 1)}-of-${total - 1}`
        : null,
    deletedRow,
    deleting,
    deleteTable:
      deleting && step === total
        ? button.closest?.('[id$=":immsDetails_dataTable"]')
        : null,
    unusedDose,
    unusedDoseToken: unusedDose ? owner.trayDose?.token : null,
    skipRoute: unusedDose
      ? owner.scannerRoute || readGridAssignmentRoute()
      : deletedRow?.entry?.route,
    deleteProof: unusedDose
      ? 'unused_dose'
      : choice.unique
        ? 'exact_identity'
        : 'ambiguous',
    uncertainDelete: choice.uncertain,
    report,
    until: performance.now() + 10000
  };
  commitMultipleNavigation(session, navigation);
  recordMultipleDetailAction(session, input, choice);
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

function confirmGridDetailDelete(session, navigation, step, total, overview) {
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
      (navigation.deleteProof === 'ambiguous' &&
        session.navigation !== navigation) ||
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
    const activeRoute = !!(
      record &&
      route &&
      chartStillShowsMultiple() &&
      (await checkPanoramaScannerRoute({ scannerRoute: route }))
    );
    const token = navigation.unusedDoseToken ?? entry?.dose.token;
    const input = {
      stage: 'archive',
      step,
      total,
      row: skipped?.detailRow || 0,
      record: !!record,
      current: chartStillShowsMultiple(),
      route: activeRoute,
      deleteProof: navigation.deleteProof,
      token: !!token,
      singleUse:
        record?.dose_tracking === 'single_use' &&
        typeof record.lot === 'string' &&
        !!record.lot.trim()
    };
    const action = chooseNextDetailAction(input);
    recordMultipleDetailAction(session, input, action);
    if (record && input.current && activeRoute) {
      const archived = await handleUnusedSkippedDose(
        record,
        action.action === 'archive',
        token,
        chartStillShowsMultiple,
        { scannerRoute: route, archiveSource: 'detail' }
      );
      if (action.action === 'archive')
        recordMultipleDetailAction(
          session,
          input,
          action,
          archived === true ? 'committed' : 'unavailable'
        );
    }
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
  // A notice shown before the fragment change has a Delete action bound to
  // the previous URL. Recheck the row before offering it on this URL.
  if (session.reportedPosition === position) session.reportedPosition = null;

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
  if (
    navigation.siteRejected ||
    performance.now() >= navigation.until ||
    !isPanoramaChartActive()
  )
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
