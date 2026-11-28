import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import test from 'node:test';
import '../extension/multiple/detail-decision.js';
import '../extension/debug/detail-fields.js';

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
