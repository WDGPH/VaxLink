(() => {
  const preferenceKey = 'vaxlink_recent_activity_enabled';
  const resetKey = 'vaxlink_debug_reset_v1';
  const isPackagedAlpha = () =>
    chrome.runtime.getManifest().name === 'VaxLink Alpha';
  const debugEnabled = (value) => value ?? isPackagedAlpha();
  const sessionKey = 'vaxlink_recent_activity_v1';
  const {
    detailReplayVersion,
    operationRange,
    validEvent,
    validScanKey,
    trayUseResult,
    noticeType
  } = globalThis.VaxLinkDebugFields;
  const maxRows = 3000;
  const maxBytes = 1024 * 1024;
  const maxBatch = 32;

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
    store,
    getLocal,
    setLocal,
    getSettingsAtExport = async () => null,
    captureTrayForExport = async (enqueueExport) =>
      enqueueExport(async () => null)
  ) {
    let trayCapture = null;
    const empty = () => ({
      token: crypto.randomUUID(),
      nextSource: 1,
      rows: [],
      overwritten: 0
    });
    const enabled = async () =>
      debugEnabled((await getLocal([preferenceKey]))[preferenceKey]) === true;
    const { load, save, remove, run: serialize } = store;
    const summary = (isEnabled, state) => ({
      enabled: isEnabled,
      retained: state?.rows.length ?? 0,
      overwritten: state?.overwritten ?? 0
    });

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

    function recordWorker(row, ...related) {
      const rows = [row, ...related];
      if (!rows.every((entry) => validEvent(entry, true)))
        return Promise.resolve({ success: false });
      // Committed tray changes must reach the writer before the tray snapshot.
      // Other observations wait for any export already taking that snapshot.
      const enqueue =
        row.event === 'tray_mutation' ? serialize : afterTrayCapture;
      return enqueue(async () => {
        if (!(await enabled())) return { success: false };
        const state = (await load()) ?? empty();
        return appendRows(state, state.nextSource++, rows);
      });
    }

    // Session storage survives worker suspension and resets on browser restart
    // or extension reload. The timestamp is when this worker saw the boundary.
    function observeSessionStart() {
      const key = 'vaxlink_debug_session_seen';
      return serialize(async () => {
        if ((await chrome.storage.session.get(key))[key]) return;
        await chrome.storage.session.set({ [key]: true });
        const state = (await enabled()) ? await load() : null;
        if (state?.rows.length)
          await appendRows(state, state.nextSource++, [
            {
              event: 'debug_session_started',
              observedAt: Date.now(),
              operation: 1,
              ms: 0,
              mode: 'browser',
              stage: 'none'
            }
          ]);
      });
    }

    function manage(action, nextEnabled) {
      const manageRequest = async (getTrayAtExport) => {
        const wasEnabled = await enabled();
        if (action === 'setRecentActivity' && nextEnabled !== wasEnabled) {
          if (nextEnabled) await save(empty());
          else await remove();
          await setLocal({ [preferenceKey]: nextEnabled });
          return summary(nextEnabled);
        }
        if (action === 'setRecentActivity' && !nextEnabled) await remove();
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

    return {
      open,
      append,
      recordWorker,
      observeSessionStart,
      manage,
      clearDetails: () =>
        afterTrayCapture(async () => {
          await remove();
          // Open charts cannot read production session storage. Signal them to
          // discard buffered events and obtain a fresh ticket for the next scan.
          await setLocal({ [resetKey]: crypto.randomUUID() });
        }),
      clear: () =>
        afterTrayCapture(async () => {
          await remove();
          await chrome.storage.local.remove([preferenceKey, resetKey]);
        })
    };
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
      } else if (area === 'local' && changes[resetKey]?.newValue) reset();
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
      restart: () => reset(),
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
        const { action, reason, row } = decision ?? {};
        const result = {
          input,
          action,
          reason,
          ...(row !== undefined && { row }),
          ...(outcome !== undefined && { outcome })
        };
        const sequence = (trace.detailSequence ?? 0) + 1;
        trace.detailSequence = sequence;
        const fields = { version: detailReplayVersion, sequence };
        if (globalThis.VaxLinkDetailFields.validRecordedAction(result)) {
          this.record(trace, 'detail_action', {
            ...fields,
            ...result,
            input: JSON.parse(JSON.stringify(input))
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
    isPackagedAlpha,
    validScanKey,
    trayBalance,
    preferenceKey,
    sessionKey,
    trayUseResult,
    noticeType,
    createRecorder,
    createChartRecorder
  };
})();
