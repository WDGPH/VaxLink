function sumObjectCounters(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    target[key] = (target[key] || 0) + Number(value || 0);
  }
}

function addKnownAnalyticsCounters(target, source, keys = Object.keys(target)) {
  for (const key of keys) target[key] += source?.[key] || 0;
}

function aggregateAnalyticsDays(days) {
  const rollup = createAnalyticsDay('rollup');
  rollup.expiry.noticesShown = null;
  for (const day of days) {
    rollup.eventCount += day.eventCount || 0;
    rollup.popupOpens += day.popupOpens || 0;
    sumObjectCounters(rollup.modeSwitches, day.modeSwitches);
    for (const [workflow, counters] of Object.entries(rollup.workflows)) {
      addKnownAnalyticsCounters(counters, day.workflows?.[workflow]);
    }
    sumObjectCounters(rollup.parsing, day.parsing);
    sumObjectCounters(rollup.lookup, day.lookup);
    sumObjectCounters(rollup.funding, day.funding);
    sumObjectCounters(rollup.chartResume, day.chartResume);
    addKnownAnalyticsCounters(rollup.autofill, day.autofill);
    addKnownAnalyticsCounters(rollup.queues, day.queues, [
      'multipleSaved',
      'multipleUsed',
      'multipleCleared',
      'inventorySaved',
      'inventoryCleared'
    ]);
    rollup.queues.maxMultipleDepth = Math.max(
      rollup.queues.maxMultipleDepth,
      day.queues?.maxMultipleDepth || 0
    );
    rollup.queues.maxInventoryDepth = Math.max(
      rollup.queues.maxInventoryDepth,
      day.queues?.maxInventoryDepth || 0
    );
    addKnownAnalyticsCounters(rollup.exports, day.exports);
    addKnownAnalyticsCounters(rollup.nvc, day.nvc);
    addKnownAnalyticsCounters(rollup.expiry, day.expiry, [
      'expired',
      'expiringSoon',
      'valid',
      'unknown'
    ]);
    if (typeof day.expiry?.noticesShown === 'number') {
      rollup.expiry.noticesShown =
        (rollup.expiry.noticesShown ?? 0) + day.expiry.noticesShown;
    }
    sumObjectCounters(rollup.sources, day.sources);
    sumObjectCounters(rollup.vaccines, day.vaccines);
    sumObjectCounters(rollup.manufacturers, day.manufacturers);
  }
  return rollup;
}

async function getAnalyticsSummary() {
  return buildAnalyticsSummary(await accessAnalyticsStore());
}

function analyticsReportMetadata(store) {
  return {
    deviceId: store.deviceId,
    deviceLabel: store.deviceLabel || '',
    firstSeenAt: store.firstSeenAt || null,
    lastEventAt: store.lastEventAt || null
  };
}

function buildAnalyticsSummary(store) {
  const dayKeys = Object.keys(store.days).sort();
  const todayKey = analyticsDayKey();
  const today = store.days[todayKey] || {};
  const rollup = aggregateAnalyticsDays(dayKeys.map((key) => store.days[key]));
  return {
    ...analyticsReportMetadata(store),
    lastExportAt: store.lastExportAt || null,
    daysTracked: dayKeys.length,
    todayKey,
    today,
    rollup
  };
}

async function getAnalyticsExport(scope = 'pilot') {
  const store = await accessAnalyticsStore((store) => {
    store.lastExportAt = new Date().toISOString();
  });
  const dayKeys = Object.keys(store.days).sort();
  const todayKey = analyticsDayKey(store.lastExportAt);
  const selectedKeys =
    scope === 'today' ? dayKeys.filter((key) => key === todayKey) : dayKeys;
  const selectedDays = Object.fromEntries(
    selectedKeys.map((key) => [key, store.days[key]])
  );
  return {
    exportedAt: store.lastExportAt,
    scope,
    ...analyticsReportMetadata(store),
    daysTracked: selectedKeys.length,
    days: selectedDays,
    rollup: aggregateAnalyticsDays(selectedKeys.map((key) => store.days[key]))
  };
}

async function resetAnalyticsStore() {
  return accessAnalyticsStore(() => createAnalyticsStore());
}

function handleAnalyticsMessage(request, sender, sendResponse) {
  if (request.action === 'logAnalyticsEvent') {
    const result = logAnalyticsEvent(
      request.eventType,
      request.payload || {}
    ).then(() => ({ success: true }));
    return sendAsyncReply(sendResponse, result, 'Analytics log failed');
  }

  if (request.action === 'getAnalyticsSummary') {
    const result = getAnalyticsSummary().then((summary) => ({
      success: true,
      summary
    }));
    return sendAsyncReply(sendResponse, result, 'Analytics summary failed');
  }

  if (request.action === 'getAnalyticsExport') {
    const result = getAnalyticsExport(
      request.scope === 'today' ? 'today' : 'pilot'
    ).then((data) => ({ success: true, data }));
    return sendAsyncReply(sendResponse, result, 'Analytics export failed');
  }

  if (request.action === 'resetAnalyticsStore') {
    const result = resetAnalyticsStore().then((store) => ({
      success: true,
      summary: buildAnalyticsSummary(store)
    }));
    return sendAsyncReply(sendResponse, result, 'Analytics reset failed');
  }
}
