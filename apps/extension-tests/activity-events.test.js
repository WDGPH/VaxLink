import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/shared/activity-events.js';
import { preparePopupQueueRecord } from '../extension/popup/scan-data.js';

test('shared workflow observations produce the expected Local Activity counts', () => {
  const cases = [
    ['barcode', ['parsed'], 'parse_success'],
    ['barcode', ['missing_lot'], 'barcode_missing_lot'],
    ['barcode', ['malformed'], 'parse_error'],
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

const resolved = {
  tradename: 'Sample vaccine',
  nvc_product_status: 'resolved',
  nvc_product_source: 'gtin',
  nvc_concept_code: '123456'
};
const lookupCases = [
  [{ ...resolved, nvc_lot_status: 'missing' }, 'product_only'],
  [
    { nvc_product_status: 'ambiguous', nvc_lot_status: 'matched' },
    'ambiguous',
    'lookup_success'
  ],
  [{ ...resolved, nvc_lot_status: 'ambiguous' }, 'ambiguous', 'lookup_error'],
  [{ ...resolved, nvc_lot_status: 'conflict' }, 'conflict', 'lookup_error'],
  [
    { error: 'Lookup failed', errorCategory: 'initializing' },
    'initializing',
    'lookup_error'
  ],
  [
    {
      error: 'Lookup failed',
      errorCategory: 'not_found',
      nvc_product_status: 'unidentified',
      nvc_lot_status: 'missing'
    },
    'not_found',
    'lookup_error'
  ],
  [{ tradename: 'Sample vaccine' }, 'found', 'lookup_success']
];

test('the lookup observation keeps Debug classification separate from batch counts', () => {
  const { createRecorder, lookupObservation } =
    globalThis.VaxLinkActivityEvents;
  const { applyScannerLookup } = globalThis.VaxLinkScanData;
  for (const [response, result, metric] of lookupCases) {
    const scan = { lot: 'SAMPLE' };
    applyScannerLookup(scan, response);
    const counts = [];
    let debug;
    const record = createRecorder(
      (name) => counts.push(name),
      (_event, fields) => (debug = fields)
    );
    record('nvc_lookup', lookupObservation(response, scan), {
      workflow: 'single'
    });
    assert.equal(debug.result, result);
    assert.equal(Object.hasOwn(debug, 'lookupMetric'), false);
    assert.deepEqual(counts, metric ? [metric] : []);
  }
});

test('popup enrichment counts batch lookups once and leaves product-only failures uncounted', async (t) => {
  const original = globalThis.chrome;
  t.after(() => {
    if (original) globalThis.chrome = original;
    else delete globalThis.chrome;
  });
  for (const [response, , metric] of lookupCases) {
    const counts = [];
    const requests = [];
    globalThis.chrome = {
      runtime: {
        sendMessage(request, reply) {
          requests.push(request.action);
          if (request.action === 'logAnalyticsEvent') {
            counts.push(request.eventType);
            assert.equal(request.payload.source, 'popup_lookup');
          }
          reply(request.action === 'lookupVaccineInfo' ? response : {});
        }
      }
    };
    await preparePopupQueueRecord({ lot: 'SAMPLE' }, 'inventory');
    assert.deepEqual(requests, [
      'lookupVaccineInfo',
      ...(metric ? ['logAnalyticsEvent'] : [])
    ]);
    assert.deepEqual(counts, metric ? [metric] : []);
    if (response.error) {
      requests.length = counts.length = 0;
      const gtin = '09504000059118';
      const result = await preparePopupQueueRecord({ gtin }, 'inventory', {
        rawBarcode: '01' + gtin
      });
      assert.equal(result.lookup_error_category, response.errorCategory);
      assert.deepEqual(requests, ['lookupVaccineInfo']);
      assert.deepEqual(counts, []);
    }
  }
});
