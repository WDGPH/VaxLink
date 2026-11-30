import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import '../apps/extension/multiple/detail-decision.js';
import '../apps/extension/debug/detail-fields.js';
import '../apps/extension/debug/barcode-fields.js';
import '../apps/extension/debug/event-fields.js';
import './detail-replay/read-visit.js';

export const { replayDetailExport } = globalThis.VaxLinkReplay;

// A single validated observation makes a small regression fixture. Compare
// its result with the action staff should see before committing an expectation.
async function main([file, operation, sequence, ...extra]) {
  if (
    !file ||
    extra.length ||
    [operation, sequence].some(
      (value) => value !== undefined && !/^[1-9]\d*$/.test(value)
    )
  )
    throw new Error(
      'Usage: node scripts/replay-detail.js EXPORT.json [VISIT [OBSERVATION]]'
    );
  const exported = JSON.parse(await readFile(file, 'utf8'));
  const visits = replayDetailExport(exported).filter(
    (visit) => !operation || visit.operation === Number(operation)
  );
  if (!visits.length)
    throw new Error(
      'No matching Multiple detail visit was recorded in this export.'
    );
  if (sequence) {
    const visit = visits[0];
    const step = visit.steps.find((step) => step.sequence === Number(sequence));
    if (!step || visit.gaps.length)
      throw new Error(
        'A fixture needs a recorded observation in a visit without gaps.'
      );
    console.log(
      JSON.stringify(
        { version: 1, input: step.input, expected: step.recorded },
        null,
        2
      )
    );
    return;
  }
  for (const visit of visits) {
    console.log(`Visit ${visit.operation}`);
    for (const gap of visit.gaps) console.log(`  Recording gap — ${gap}`);
    for (const step of visit.steps) {
      const label = globalThis.VaxLinkReplay.describeChoice;
      console.log(
        `  ${step.sequence}. ${label(step.recorded)}${step.outcome ? ' · ' + step.outcome : ''}`
      );
      if (!step.agrees)
        console.log(`     Current code would ${label(step.current)}`);
    }
    if (visit.firstDifference !== null)
      console.log(
        `  First recorded difference at observation ${visit.firstDifference}.`
      );
    if (visit.gaps.length || visit.firstDifference !== null)
      process.exitCode = 1;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main(process.argv.slice(2)).catch((error) => {
    console.error(
      error instanceof SyntaxError
        ? 'The selected file contains invalid JSON.'
        : error.message
    );
    process.exitCode = 1;
  });
