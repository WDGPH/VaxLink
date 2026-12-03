const ANALYTICS_STORAGE_KEY = 'vaxlink_analytics_v1';
const ANALYTICS_TOP_LIMIT = 12;
const analyticsStore = createEventStore(ANALYTICS_STORAGE_KEY, {
  get: getStorage,
  set: setStorage
});

function analyticsDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? new Date() : date;
}

function analyticsDayKey(value = Date.now()) {
  // Bucket by LOCAL calendar day: clinics run evenings, and UTC bucketing
  // splits a single Ontario clinic day at 8pm EDT (and mis-scopes the
  // "today" export filter, which uses this same key).
  const d = analyticsDate(value);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
}

function safeAnalyticsCount(value, fallback = 1) {
  const num = Number(value);
  return Number.isFinite(num) && num > 0 ? num : fallback;
}

function createAnalyticsWorkflowStats() {
  return {
    liveScans: 0,
    popupParses: 0,
    queueSaved: 0,
    queueUsed: 0,
    autofillSuccess: 0,
    autofillFailure: 0
  };
}

function createAnalyticsDay(dayKey) {
  return {
    day: dayKey,
    eventCount: 0,
    popupOpens: 0,
    modeSwitches: { single: 0, multiple: 0, inventory: 0 },
    workflows: {
      single: createAnalyticsWorkflowStats(),
      multiple: createAnalyticsWorkflowStats(),
      inventory: createAnalyticsWorkflowStats()
    },
    parsing: { success: 0, error: 0, missingLot: 0 },
    lookup: { success: 0, error: 0 },
    autofill: { attempts: 0, success: 0, failure: 0, fromQueueSuccess: 0 },
    funding: { prompts: 0, choices: 0, single: 0, both: 0, unmatched: 0 },
    chartResume: {},
    queues: {
      multipleSaved: 0,
      multipleUsed: 0,
      multipleCleared: 0,
      inventorySaved: 0,
      inventoryCleared: 0,
      maxMultipleDepth: 0,
      maxInventoryDepth: 0
    },
    exports: { inventoryCount: 0, inventoryRows: 0 },
    nvc: { manualSuccess: 0, manualFailure: 0, autoSuccess: 0, autoFailure: 0 },
    expiry: {
      expired: 0,
      expiringSoon: 0,
      valid: 0,
      unknown: 0,
      noticesShown: 0
    },
    sources: {},
    vaccines: {},
    manufacturers: {}
  };
}

function createAnalyticsStore() {
  const now = new Date().toISOString();
  return {
    version: 1,
    deviceId: newWorkerId(),
    deviceLabel: '',
    firstSeenAt: now,
    lastEventAt: null,
    lastExportAt: null,
    days: {}
  };
}

function normalizeAnalyticsStore(existing) {
  if (!existing || typeof existing !== 'object') {
    return createAnalyticsStore();
  }
  return {
    ...existing,
    deviceId: existing.deviceId || newWorkerId(),
    firstSeenAt: existing.firstSeenAt || new Date().toISOString(),
    days:
      existing.days && typeof existing.days === 'object' ? existing.days : {},
    deviceLabel:
      typeof existing.deviceLabel === 'string' ? existing.deviceLabel : ''
  };
}

function ensureAnalyticsDay(store, dayKey) {
  if (!store.days[dayKey]) {
    store.days[dayKey] = createAnalyticsDay(dayKey);
  }
  return store.days[dayKey];
}

function incrementMap(map, key, amount = 1) {
  if (!key) return;
  map[key] = (map[key] || 0) + amount;
}

function normalizeWorkflowKey(value) {
  return value === 'multiple' || value === 'inventory' ? value : 'single';
}

function normalizeQueueKey(value) {
  return value === 'inventory' ? 'inventory' : 'multiple';
}

function normalizeExpiryKey(value) {
  if (value === 'expired') return 'expired';
  if (value === 'expiring_soon') return 'expiringSoon';
  if (value === 'valid') return 'valid';
  return 'unknown';
}

function trimAnalyticsLabel(value, maxLength = 80) {
  return String(value || '')
    .trim()
    .slice(0, maxLength);
}

function applyTopCounter(map, rawKey, amount = 1) {
  const key = trimAnalyticsLabel(rawKey, 60);
  if (!key) return;
  map[key] = (map[key] || 0) + amount;
  const entries = Object.entries(map).sort((a, b) => b[1] - a[1]);
  if (entries.length <= ANALYTICS_TOP_LIMIT) {
    return;
  }
  const trimmed = Object.fromEntries(entries.slice(0, ANALYTICS_TOP_LIMIT));
  Object.keys(map).forEach((existingKey) => {
    if (!(existingKey in trimmed)) {
      delete map[existingKey];
    }
  });
}

function applyAnalyticsEvent(day, event) {
  const workflow = normalizeWorkflowKey(event.workflow);
  const count = safeAnalyticsCount(event.count, 1);
  day.eventCount += 1;

  if (event.source) {
    incrementMap(day.sources, trimAnalyticsLabel(event.source, 40), count);
  }
  if (event.vaccineLabel) {
    applyTopCounter(day.vaccines, event.vaccineLabel, count);
  }
  if (event.manufacturer) {
    applyTopCounter(day.manufacturers, event.manufacturer, count);
  }
  if (event.expiryFlag) {
    const key = normalizeExpiryKey(event.expiryFlag);
    day.expiry ??= {};
    day.expiry[key] = (day.expiry[key] || 0) + count;
  }

  switch (event.eventType) {
    case 'expiry_notice_shown':
      day.expiry ??= {};
      day.expiry.noticesShown = (day.expiry.noticesShown ?? 0) + 1;
      break;
    case 'popup_open':
      day.popupOpens += 1;
      break;
    case 'workflow_mode_set':
      day.modeSwitches[workflow] += 1;
      break;
    case 'parse_success':
      day.parsing.success += count;
      if (event.source && String(event.source).startsWith('popup')) {
        day.workflows[workflow].popupParses += count;
      }
      break;
    case 'barcode_missing_lot':
      day.parsing.missingLot = (day.parsing.missingLot || 0) + count;
      break;
    case 'parse_error':
      day.parsing.error += count;
      break;
    case 'lookup_success':
      day.lookup.success += count;
      break;
    case 'lookup_error':
      day.lookup.error += count;
      break;
    case 'scan_captured':
      day.workflows[workflow].liveScans += count;
      break;
    case 'queue_saved': {
      const queue = normalizeQueueKey(event.queue);
      if (queue === 'multiple') {
        day.queues.multipleSaved += count;
        day.queues.maxMultipleDepth = Math.max(
          day.queues.maxMultipleDepth,
          Number(event.queueSizeAfter) || 0
        );
      } else {
        day.queues.inventorySaved += count;
        day.queues.maxInventoryDepth = Math.max(
          day.queues.maxInventoryDepth,
          Number(event.queueSizeAfter) || 0
        );
      }
      day.workflows[queue].queueSaved += count;
      break;
    }
    case 'queue_used':
      day.queues.multipleUsed += count;
      day.workflows.multiple.queueUsed += count;
      break;
    case 'queue_cleared': {
      const queue = normalizeQueueKey(event.queue);
      if (queue === 'multiple') {
        day.queues.multipleCleared += count;
      } else {
        day.queues.inventoryCleared += count;
      }
      break;
    }
    case 'autofill_attempt':
      day.autofill.attempts += count;
      break;
    case 'funding_prompt_shown':
    case 'funding_choice_made':
    case 'funding_comparison': {
      const metric =
        event.eventType === 'funding_prompt_shown'
          ? 'prompts'
          : event.eventType === 'funding_choice_made'
            ? 'choices'
            : event.outcome;
      if (metric) {
        day.funding ??= {};
        day.funding[metric] = (day.funding[metric] || 0) + 1;
      }
      break;
    }
    case 'chart_carry_attempt':
    case 'chart_carry_completed':
    case 'chart_carry_manual_use':
    case 'locked_batch_resumed':
    case 'locked_batch_interrupted':
      day.chartResume ??= {};
      incrementMap(day.chartResume, event.eventType, count);
      break;
    case 'autofill_result':
      if (event.pending) break;
      if (event.success) {
        day.autofill.success += count;
        day.workflows[workflow].autofillSuccess += count;
        if (event.source === 'queue') {
          day.autofill.fromQueueSuccess += count;
        }
      } else {
        day.autofill.failure += count;
        day.workflows[workflow].autofillFailure += count;
      }
      break;
    case 'inventory_export':
      day.exports.inventoryCount += count;
      day.exports.inventoryRows += safeAnalyticsCount(event.rows, 0);
      break;
    case 'nvc_refresh_result': {
      const trigger = event.trigger === 'manual' ? 'manual' : 'auto';
      const key = event.success ? `${trigger}Success` : `${trigger}Failure`;
      day.nvc[key] += count;
      break;
    }
    default:
      break;
  }
}

function makeAnalyticsEvent(eventType, payload = {}) {
  const ts = analyticsDate(payload.ts || Date.now()).toISOString();
  return {
    ts,
    day: analyticsDayKey(ts),
    eventType,
    workflow: normalizeWorkflowKey(payload.workflow),
    queue: payload.queue ? normalizeQueueKey(payload.queue) : '',
    source: trimAnalyticsLabel(payload.source, 40),
    success: !!payload.success,
    pending: payload.pending === true,
    outcome: ['single', 'both', 'unmatched'].includes(payload.outcome)
      ? payload.outcome
      : '',
    count: safeAnalyticsCount(payload.count, 1),
    rows: safeAnalyticsCount(payload.rows, 0),
    queueSizeAfter: safeAnalyticsCount(payload.queueSizeAfter, 0),
    expiryFlag: payload.expiryFlag || '',
    vaccineLabel: trimAnalyticsLabel(payload.vaccineLabel, 60),
    manufacturer: trimAnalyticsLabel(payload.manufacturer, 60),
    trigger: payload.trigger || ''
  };
}

function accessAnalyticsStore(mutator) {
  return analyticsStore.run(async () => {
    const saved = await analyticsStore.load();
    // A 2.0 candidate may have added to the 1.x totals in this same store.
    // The daily counts do not identify which version recorded each event.
    const existing =
      saved && !Object.hasOwn(saved, 'recentEvents') ? saved : undefined;
    const normalized = normalizeAnalyticsStore(existing);
    const store = mutator?.(normalized) ?? normalized;
    // First use needs a lasting identity even when Activity opens before a scan.
    if (mutator || !existing?.deviceId || !existing.firstSeenAt) {
      await analyticsStore.save(store);
    }
    return store;
  });
}

async function logAnalyticsEvent(eventType, payload = {}) {
  const event = makeAnalyticsEvent(eventType, payload);
  return accessAnalyticsStore((store) => {
    // A lookup or refresh can finish after the Activity that started it was cleared.
    const startedAt = Number.isFinite(payload.startedAt)
      ? payload.startedAt
      : Date.parse(event.ts);
    if (startedAt < store.resetAt || startedAt < store.countsResetAt) return;
    const day = ensureAnalyticsDay(store, event.day);
    applyAnalyticsEvent(day, event);
    // A chart can deliver an older observation after the popup records a newer one.
    const lastEventTime = new Date(store.lastEventAt ?? NaN).getTime();
    if (Number.isNaN(lastEventTime) || Date.parse(event.ts) > lastEventTime) {
      store.lastEventAt = event.ts;
    }
  });
}
