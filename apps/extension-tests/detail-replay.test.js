import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import { replayDetailExport } from '../../scripts/replay-detail.js';

const cases = new URL('./detail-cases/', import.meta.url);
const { chooseNextDetailAction } = globalThis.VaxLinkDetailDecision;
const { validDetailInput, validDetailDecision } =
  globalThis.VaxLinkDetailFields;
for (const file of (await readdir(cases)).filter((name) =>
  name.endsWith('.json')
)) {
  test(file.slice(0, -5).replaceAll('-', ' '), async () => {
    const { version, input, expected } = JSON.parse(
      await readFile(new URL(file, cases), 'utf8')
    );
    assert.equal(version, 1);
    assert.ok(
      validDetailInput(input),
      'The observation must contain valid decision inputs.'
    );
    assert.ok(
      validDetailDecision(expected),
      'Choose an expected action, reason and visit row.'
    );
    const { action, reason, row } = chooseNextDetailAction(input);
    assert.deepEqual(
      { action, reason, ...(row !== undefined && { row }) },
      expected
    );
  });
}

test('replay reports the first different decision and identifies missing or conflicting evidence', async () => {
  const { input, expected } = JSON.parse(
    await readFile(
      new URL('delete-before-lot-control-replacement.json', cases),
      'utf8'
    )
  );
  const row = {
    event: 'detail_action',
    version: 1,
    mode: 'multiple',
    stage: 'detail',
    operation: 1000001,
    ms: 0,
    observedAt: 1,
    receivedAt: 1,
    sequence: 1,
    input,
    ...expected
  };
  const different = {
    ...row,
    sequence: 3,
    action: 'advance',
    reason: 'step_changed'
  };
  const duplicate = { ...row, sequence: 4 };
  const [visit] = replayDetailExport({
    rows: [different, row, duplicate, duplicate]
  });
  assert.equal(visit.firstDifference, 3);
  assert.deepEqual(
    visit.steps.map((step) => step.agrees),
    [true, false]
  );
  assert.deepEqual(visit.gaps, [
    'Observation 2 is missing.',
    'Observation 4 has a duplicate sequence number.'
  ]);
});
