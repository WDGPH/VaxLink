// Used by the local file viewer and by regression tests. Each observation is
// replayed independently. A changed action cannot tell us how Panorama would
// have responded, so later observations always describe the original visit.
(() => {
  function choice({ action, reason, row }) {
    return row == null ? { action, reason } : { action, reason, row };
  }

  function replayDetailExport(exported) {
    if (!Array.isArray(exported?.rows))
      throw new Error(
        'Choose a VaxLink Debug JSON export containing event rows.'
      );
    const visits = new Map();
    for (const row of exported.rows) {
      if (!['detail_action', 'detail_action_gap'].includes(row?.event))
        continue;
      if (!Number.isSafeInteger(row.operation) || row.operation < 1)
        throw new Error('A detail observation is missing its visit number.');
      if (!visits.has(row.operation)) visits.set(row.operation, []);
      visits.get(row.operation).push(row);
    }
    return Array.from(visits, ([operation, rows]) => {
      const gaps = [];
      const steps = [];
      let firstDifference = null;
      let nextSequence = 1;
      // Chart batches can arrive separately. The visit sequence records the
      // order in which the clinic saw the changes.
      const bySequence = new Map();
      for (const row of rows) {
        if (!Number.isSafeInteger(row.sequence) || row.sequence < 1)
          gaps.push('An observation has no usable sequence number.');
        else
          bySequence.set(
            row.sequence,
            bySequence.has(row.sequence) ? null : row
          );
      }
      for (const n of [...bySequence.keys()].sort((a, b) => a - b)) {
        const row = bySequence.get(n);
        if (n > nextSequence)
          gaps.push(
            n === nextSequence + 1
              ? `Observation ${nextSequence} is missing.`
              : `Observations ${nextSequence} through ${n - 1} are missing.`
          );
        nextSequence = n + 1;
        if (!row) {
          gaps.push(`Observation ${n} has a duplicate sequence number.`);
          continue;
        }
        if (row.version !== 1) {
          gaps.push(`Observation ${n} uses an unsupported recording version.`);
          continue;
        }
        if (
          !globalThis.VaxLinkDebugFields.validDetailReplayEvent(row) ||
          row.event === 'detail_action_gap'
        ) {
          gaps.push(`Observation ${n} has incomplete or unreadable evidence.`);
          continue;
        }
        const recorded = choice(row);
        const current = choice(
          globalThis.VaxLinkDetailDecision.chooseNextDetailAction(row.input)
        );
        const agrees =
          recorded.action === current.action &&
          recorded.reason === current.reason &&
          recorded.row === current.row;
        if (!agrees && firstDifference === null) firstDifference = n;
        steps.push({
          sequence: n,
          ms: row.ms,
          input: row.input,
          recorded,
          current,
          agrees,
          outcome: row.outcome
        });
      }
      return { operation, steps, gaps, firstDifference };
    });
  }

  function describeChoice({ action, reason, row }) {
    const explanations = {
      outgoing_surface: 'the previous Lot control is still present',
      outgoing_detail: 'the previous detail is still open',
      step_changed: 'the incoming detail is ready',
      incoming_default_lot:
        'the default Lot conflicts with the identified scan',
      cleanup_conflicting_lot:
        'the Lot search ended with a different selection that VaxLink can clear',
      candidate_ready: 'the open detail matches the retained scan',
      delete_confirmed:
        'Panorama confirmed Delete and the unused scan was identified',
      archive_context_changed:
        'the original chart or route could no longer be confirmed'
    };
    const title = action[0].toUpperCase() + action.slice(1);
    return `${title}${row == null ? '' : ' · visit row ' + row} — ${explanations[reason] ?? reason.replaceAll('_', ' ')}`;
  }
  globalThis.VaxLinkReplay = { replayDetailExport, describeChoice };
})();
