function sumObjectCounters(target, source) {
  for (const [key, value] of Object.entries(source || {})) {
    target[key] = (target[key] || 0) + Number(value || 0);
  }
}

function aggregateAnalyticsDays(days) {
  const rollup = createAnalyticsDay('rollup');
  rollup.expiry.noticesShown = null;
  for (const day of days) {
    rollup.eventCount += day.eventCount || 0;
    rollup.popupOpens += day.popupOpens || 0;
    sumObjectCounters(rollup.modeSwitches, day.modeSwitches);
    ['single', 'multiple', 'inventory'].forEach((workflow) => {
      const target = rollup.workflows[workflow];
      const source = (day.workflows && day.workflows[workflow]) || {};
      target.liveScans += source.liveScans || 0;
      target.popupParses += source.popupParses || 0;
      target.queueSaved += source.queueSaved || 0;
      target.queueUsed += source.queueUsed || 0;
      target.autofillSuccess += source.autofillSuccess || 0;
      target.autofillFailure += source.autofillFailure || 0;
    });
    sumObjectCounters(rollup.parsing, day.parsing);
    sumObjectCounters(rollup.lookup, day.lookup);
    sumObjectCounters(rollup.funding, day.funding);
    sumObjectCounters(rollup.chartResume, day.chartResume);
    ['attempts', 'success', 'failure', 'fromQueueSuccess'].forEach((key) => {
      rollup.autofill[key] += day.autofill?.[key] || 0;
    });
    [
      'multipleSaved',
      'multipleUsed',
      'multipleCleared',
      'inventorySaved',
      'inventoryCleared'
    ].forEach((key) => {
      rollup.queues[key] += day.queues?.[key] || 0;
    });
    rollup.queues.maxMultipleDepth = Math.max(
      rollup.queues.maxMultipleDepth,
      day.queues?.maxMultipleDepth || 0
    );
    rollup.queues.maxInventoryDepth = Math.max(
      rollup.queues.maxInventoryDepth,
      day.queues?.maxInventoryDepth || 0
    );
    ['inventoryCount', 'inventoryRows'].forEach((key) => {
      rollup.exports[key] += day.exports?.[key] || 0;
    });
    ['manualSuccess', 'manualFailure', 'autoSuccess', 'autoFailure'].forEach(
      (key) => {
        rollup.nvc[key] += day.nvc?.[key] || 0;
      }
    );
    ['expired', 'expiringSoon', 'valid', 'unknown'].forEach((key) => {
      rollup.expiry[key] += day.expiry?.[key] || 0;
    });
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

function buildAnalyticsSummary(store) {
  const dayKeys = Object.keys(store.days).sort();
  const todayKey = analyticsDayKey();
  const today = store.days[todayKey] || {};
  const rollup = aggregateAnalyticsDays(dayKeys.map((key) => store.days[key]));
  return {
    deviceId: store.deviceId,
    deviceLabel: store.deviceLabel || '',
    firstSeenAt: store.firstSeenAt || null,
    lastEventAt: store.lastEventAt || null,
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
    deviceId: store.deviceId,
    deviceLabel: store.deviceLabel || '',
    firstSeenAt: store.firstSeenAt || null,
    lastEventAt: store.lastEventAt || null,
    daysTracked: selectedKeys.length,
    days: selectedDays,
    rollup: aggregateAnalyticsDays(selectedKeys.map((key) => store.days[key]))
  };
}

async function setAnalyticsDeviceLabel(label) {
  return accessAnalyticsStore((store) => {
    store.deviceLabel = trimAnalyticsLabel(label, 80);
  });
}

async function resetAnalyticsStore() {
  return accessAnalyticsStore(() => createAnalyticsStore());
}

function handleAnalyticsMessage(request, sender, sendResponse) {
  if (request.action === 'logAnalyticsEvent') {
    logAnalyticsEvent(request.eventType, request.payload || {})
      .then(() => sendResponse({ success: true }))
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Analytics log failed'
        })
      );
    return true;
  }

  if (request.action === 'getAnalyticsSummary') {
    getAnalyticsSummary()
      .then((summary) => sendResponse({ success: true, summary }))
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Analytics summary failed'
        })
      );
    return true;
  }

  if (request.action === 'getAnalyticsExport') {
    getAnalyticsExport(request.scope === 'today' ? 'today' : 'pilot')
      .then((data) => sendResponse({ success: true, data }))
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Analytics export failed'
        })
      );
    return true;
  }

  if (request.action === 'setAnalyticsDeviceLabel') {
    setAnalyticsDeviceLabel(request.label || '')
      .then((store) =>
        sendResponse({ success: true, summary: buildAnalyticsSummary(store) })
      )
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Analytics label update failed'
        })
      );
    return true;
  }

  if (request.action === 'resetAnalyticsStore') {
    resetAnalyticsStore()
      .then((store) =>
        sendResponse({ success: true, summary: buildAnalyticsSummary(store) })
      )
      .catch((error) =>
        sendResponse({
          success: false,
          error: error?.message || 'Analytics reset failed'
        })
      );
    return true;
  }
}
