(() => {
  const preferenceKey = 'vaxlink_recent_activity_enabled';
  const debugEnabled = (value) =>
    value ?? chrome.runtime.getManifest().name === 'VaxLink Alpha';
  const sessionKey = 'vaxlink_recent_activity_v1';
  const {
    detailReplayVersion,
    detailReplayOutcome,
    operationRange,
    validEvent,
    validBarcode,
    validScanKey,
    catalogueVersion,
    trayUseResult,
    noticeType
  } = globalThis.VaxLinkDebugFields;
  const maxRows = 3000;
  const maxBytes = 1024 * 1024;
  const maxBatch = 32;
  function scannedBarcode(value) {
    const barcode = globalThis.VaxLinkGS1Parser.normalizeGS1BarcodeText(value);
    return validBarcode(barcode) ? barcode : '';
  }

  function lookupResult(lookup) {
    if (lookup && !lookup.error) return 'found';
    if (
      ['not_found', 'incomplete', 'initializing'].includes(
        lookup?.errorCategory
      )
    )
      return lookup.errorCategory;
    return 'unavailable';
  }

  function buildDetails() {
    const manifest = chrome.runtime.getManifest();
    return {
      name: manifest.name,
      version: manifest.version,
      versionName: manifest.version_name || null,
      fingerprint: globalThis.VAXLINK_BUILD_ID || null
    };
  }

  function trayBalance(rows) {
    const balance = { rows: rows.length, reservations: 0, review: 0 };
    for (const row of rows) {
      const doses = Array.isArray(row?.dose_reservations)
        ? row.dose_reservations
        : [];
      balance.reservations += doses.length;
      balance.review += doses.filter((dose) => dose?.review === true).length;
    }
    return balance;
  }

  async function scanRef(token, id) {
    if (!token || !validScanKey(id)) return null;
    const bytes = new TextEncoder().encode(token + ':' + id);
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
    return Array.from(digest.subarray(0, 8), (v) =>
      v.toString(16).padStart(2, '0')
    ).join('');
  }

  function createRecorder(
    getLocal,
    setLocal,
    getSettingsAtExport = async () => null,
    captureTrayForExport = async (enqueueExport) =>
      enqueueExport(async () => null)
  ) {
    const session = chrome.storage.session;
    let queue = Promise.resolve();
    let trayCapture = null;
    const empty = () => ({
      token: crypto.randomUUID(),
      nextSource: 1,
      rows: [],
      overwritten: 0
    });
    const enabled = async () =>
      debugEnabled((await getLocal([preferenceKey]))[preferenceKey]) === true;
    const load = async () => (await session.get(sessionKey))[sessionKey];
    const save = (state) => session.set({ [sessionKey]: state });
    const summary = (isEnabled, state) => ({
      enabled: isEnabled,
      retained: state?.rows.length ?? 0,
      overwritten: state?.overwritten ?? 0
    });

    // Sharing one writer with clear and disable prevents an in-flight append
    // from restoring rows after either command completes.
    function serialize(work) {
      const result = queue.then(work);
      queue = result.catch(() => {});
      return result;
    }

    function afterTrayCapture(work) {
      // Preserve request order across export, preference changes and chart
      // batches. A tray writer can enqueue its own event during capture.
      const enqueue = () => serialize(work);
      return trayCapture ? trayCapture.then(enqueue, enqueue) : enqueue();
    }

    function open() {
      return afterTrayCapture(async () => {
        if (!(await enabled())) return {};
        const state = (await load()) ?? empty();
        const source = state.nextSource++;
        await save(state);
        return { token: state.token, source };
      });
    }

    function append(token, source, rows) {
      if (
        typeof token !== 'string' ||
        token.length !== 36 ||
        !Number.isSafeInteger(source) ||
        source < 1 ||
        source >= Math.floor(Number.MAX_SAFE_INTEGER / operationRange) ||
        !Array.isArray(rows) ||
        rows.length === 0 ||
        rows.length > maxBatch ||
        !rows.every((row) => validEvent(row))
      )
        return Promise.resolve({ success: false });

      return afterTrayCapture(async () => {
        const state = (await enabled()) ? await load() : null;
        if (token !== state?.token || source >= state.nextSource)
          return { success: false, stale: true };
        return appendRows(state, source, rows);
      });
    }

    async function appendRows(state, source, rows) {
      const receivedAt = Date.now();
      const appended = await Promise.all(
        rows.map(async ({ scanKey, ...row }) => ({
          ...row,
          receivedAt,
          operation: source * operationRange + row.operation,
          ...(scanKey && { scanRef: await scanRef(state.token, scanKey) })
        }))
      );
      state.rows.push(...appended);
      const excess = Math.max(0, state.rows.length - maxRows);
      state.rows.splice(0, excess);
      state.overwritten += excess;
      const encoder = new TextEncoder();
      let bytes = encoder.encode(JSON.stringify(state)).length;
      let evicted = 0;
      while (bytes > maxBytes && evicted < state.rows.length) {
        bytes -= encoder.encode(JSON.stringify(state.rows[evicted])).length;
        if (++evicted < state.rows.length) bytes -= 1; // The following comma.
        const previous = state.overwritten++;
        bytes += String(state.overwritten).length - String(previous).length;
      }
      state.rows.splice(0, evicted);
      await save(state);
      return { success: true };
    }

    function recordWorker(row) {
      if (!validEvent(row, true)) return Promise.resolve({ success: false });
      // Queue the committed change in one step so a subsequent export or
      // disable cannot run between assigning its operation and recording it.
      return serialize(async () => {
        if (!(await enabled())) return { success: false };
        const state = (await load()) ?? empty();
        return appendRows(state, state.nextSource++, [row]);
      });
    }

    function manage(action, nextEnabled) {
      const manageRequest = async (getTrayAtExport) => {
        const wasEnabled = await enabled();
        if (action === 'setRecentActivity' && nextEnabled !== wasEnabled) {
          if (nextEnabled) await save(empty());
          else await session.remove(sessionKey);
          await setLocal({ [preferenceKey]: nextEnabled });
          return summary(nextEnabled);
        }
        if (action === 'setRecentActivity' && !nextEnabled)
          await session.remove(sessionKey);
        if (!wasEnabled) {
          return action === 'exportRecentActivity'
            ? { success: false }
            : summary(false);
        }
        const state = await load();
        const status = summary(true, state);
        return action === 'exportRecentActivity'
          ? {
              ...status,
              format: 4,
              build: buildDetails(),
              settingsAtExport: await getSettingsAtExport().catch(() => null),
              trayAtExport: await getTrayAtExport((id) =>
                scanRef(state?.token, id)
              ).catch(() => null),
              rows: state?.rows ?? []
            }
          : status;
      };
      if (action !== 'exportRecentActivity')
        return afterTrayCapture(manageRequest);

      let exporting;
      const capturing = captureTrayForExport((getTrayAtExport) => {
        exporting = serialize(() => manageRequest(getTrayAtExport));
      });
      trayCapture = capturing;
      return capturing
        .finally(() => {
          if (trayCapture === capturing) trayCapture = null;
        })
        .then(() => exporting);
    }

    return { open, append, recordWorker, manage };
  }

  function createChartRecorder() {
    let recording = null;
    let preferenceObserved = false;
    let pending = [];
    let timer = null;

    async function send(message) {
      return chrome.runtime.sendMessage(message);
    }

    function open() {
      const current = recording;
      if (!current || current.ticket || current.opening) return;
      current.opening = true;
      void send({ action: 'openRecentActivity' })
        .then((reply) => {
          if (current === recording && reply?.token) {
            current.ticket = { token: reply.token, source: reply.source };
            flush();
          }
        })
        .catch(() => {})
        .finally(() => {
          current.opening = false;
        });
    }

    function reset(enabled = !!recording) {
      recording = enabled
        ? { operation: 0, ticket: null, opening: false }
        : null;
      pending = [];
      clearTimeout(timer);
      timer = null;
      open();
    }

    function flush() {
      clearTimeout(timer);
      timer = null;
      const current = recording;
      if (!current?.ticket || !pending.length) return;
      const rows = pending;
      pending = [];
      void send({ action: 'appendRecentActivity', ...current.ticket, rows })
        .then((reply) => {
          if (reply?.stale && recording === current) reset();
        })
        .catch(() => {});
    }

    chrome.storage.onChanged.addListener((changes, area) => {
      if (area === 'local' && Object.hasOwn(changes, preferenceKey)) {
        preferenceObserved = true;
        reset(debugEnabled(changes[preferenceKey].newValue) === true);
      }
    });
    void Promise.resolve()
      .then(() => chrome.storage.local.get(preferenceKey))
      .then((stored) => {
        if (!preferenceObserved)
          reset(debugEnabled(stored[preferenceKey]) === true);
      })
      .catch(() => {});

    return {
      flush,
      isRecording() {
        return !!recording;
      },
      begin(mode, stage) {
        if (!recording || recording.operation >= operationRange - 1)
          return null;
        open();
        return {
          recording,
          operation: ++recording.operation,
          started: performance.now(),
          mode,
          stage
        };
      },
      isCurrent(trace) {
        return !!trace && trace.recording === recording;
      },
      recordDetailAction(trace, input, decision, outcome) {
        if (!trace || trace.recording !== recording) return;
        const { validDetailInput, validDetailDecision } =
          globalThis.VaxLinkDetailFields;
        const { action, reason, row } = decision ?? {};
        const result = { action, reason, ...(row !== undefined && { row }) };
        const sequence = (trace.detailSequence ?? 0) + 1;
        trace.detailSequence = sequence;
        const fields = { version: detailReplayVersion, sequence };
        if (
          validDetailInput(input) &&
          validDetailDecision(result) &&
          (outcome === undefined || detailReplayOutcome(outcome, action))
        ) {
          this.record(trace, 'detail_action', {
            ...fields,
            input: JSON.parse(JSON.stringify(input)),
            ...result,
            ...(outcome !== undefined && { outcome })
          });
        } else {
          this.record(trace, 'detail_action_gap', {
            ...fields,
            reason: 'input_unavailable'
          });
        }
      },
      record(trace, event, fields) {
        if (!trace || trace.recording !== recording) return;
        if (event === 'check' && fields.wake !== 'late') {
          const { wake, ...fieldResults } = fields;
          const signature = JSON.stringify(fieldResults);
          if (signature === trace.lastCheck) {
            trace.repeatedChecks = Math.min(
              (trace.repeatedChecks || 0) + 1,
              100000
            );
            return;
          }
          trace.lastCheck = signature;
        }
        if (event === 'options') {
          const signature = JSON.stringify(fields);
          if (signature === trace.lastOptions) return;
          trace.lastOptions = signature;
        }
        if (event === 'stop' && trace.repeatedChecks) {
          fields = { ...fields, repeatedChecks: trace.repeatedChecks };
          trace.repeatedChecks = 0;
          trace.lastCheck = undefined;
          trace.lastOptions = undefined;
        }
        if (pending.length === maxBatch) pending.shift();
        pending.push({
          event,
          observedAt: Date.now(),
          operation: trace.operation,
          ms: Math.max(0, Math.round(performance.now() - trace.started)),
          mode: trace.mode,
          stage: trace.stage,
          ...fields
        });
        if (!recording.ticket) open();
        else if (pending.length >= maxBatch) flush();
        else if (timer === null) timer = setTimeout(flush, 50);
      }
    };
  }

  globalThis.VaxLinkRecentActivity = {
    validScanKey,
    trayBalance,
    preferenceKey,
    sessionKey,
    scannedBarcode,
    lookupResult,
    catalogueVersion,
    trayUseResult,
    noticeType,
    createRecorder,
    createChartRecorder
  };
})();
