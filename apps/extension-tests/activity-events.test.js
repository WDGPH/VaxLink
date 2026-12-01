import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/shared/activity-events.js';

test('shared workflow observations produce the expected Local Activity counts', () => {
  const cases = [
    ['barcode', ['parsed'], 'parse_success'],
    ['barcode', ['missing_lot'], 'barcode_missing_lot'],
    ['barcode', ['malformed'], 'parse_error'],
    ['nvc_lookup', ['found'], 'lookup_success'],
    [
      'nvc_lookup',
      ['not_found', 'incomplete', 'initializing', 'invalid', 'unavailable'],
      'lookup_error'
    ],
    ['nvc_lookup', ['not_attempted', 'no_lot', 'skipped_expired'], null],
    ['funding_prompt', ['manual'], 'funding_prompt_shown'],
    ['funding_choice', ['PUBLICLY_FUNDED'], 'funding_choice_made'],
    [
      'funding_comparison',
      ['single', 'both', 'unmatched'],
      'funding_comparison'
    ],
    ['locked_resume', ['started'], 'locked_batch_resumed'],
    ['locked_resume', ['assigned'], null],
    [
      'locked_resume',
      [
        'chart_changed',
        'no_grid_rows',
        'resume_unavailable',
        'missing_lot',
        'parse_error',
        'expired',
        'unknown_agent',
        'fill_stopped',
        'error'
      ],
      'locked_batch_interrupted'
    ]
  ];
  const usage = { workflow: 'single' };
  for (const [event, outcomes, expected] of cases) {
    for (const outcome of outcomes) {
      const counts = [];
      const record = globalThis.VaxLinkActivityEvents.createRecorder(
        (metric, { ts, ...payload }) => counts.push({ metric, ...payload })
      );
      const field =
        {
          funding_prompt: 'reason',
          funding_choice: 'funding',
          funding_comparison: 'outcome'
        }[event] ?? 'result';
      record(event, { [field]: outcome }, usage);
      const payload =
        event === 'funding_comparison' ? { ...usage, outcome } : usage;
      assert.deepEqual(
        counts,
        expected ? [{ metric: expected, ...payload }] : [],
        `${event}: ${outcome}`
      );
    }
  }
});
