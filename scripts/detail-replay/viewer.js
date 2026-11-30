const field = (id) => document.getElementById(id);
let visits = [];

function element(tag, text) {
  const node = document.createElement(tag);
  node.textContent = text;
  return node;
}

function showVisit() {
  const visit = visits[field('visit').selectedIndex];
  if (!visit) return;
  const { steps, gaps, firstDifference } = visit;
  field('summary').textContent =
    firstDifference !== null
      ? `First difference at observation ${firstDifference}.`
      : steps.length
        ? `All ${steps.length} readable observations agree with this checkout.`
        : 'This visit has no replayable observations.';
  field('gaps').replaceChildren(...gaps.map((gap) => element('p', gap)));
  const items = steps.map((step) => {
    const item = document.createElement('li');
    if (!step.agrees) item.className = 'difference';
    item.append(
      element(
        'h2',
        `${step.sequence}. ${globalThis.VaxLinkReplay.describeChoice(step.recorded)}`
      )
    );
    const elapsed = Number.isFinite(step.ms)
      ? `${(step.ms / 1000).toFixed(2)} s into visit · `
      : '';
    item.append(element('p', elapsed + describeObservation(step.input)));
    if (!step.agrees)
      item.append(
        element(
          'p',
          'Current choice · ' +
            globalThis.VaxLinkReplay.describeChoice(step.current)
        )
      );
    if (step.outcome)
      item.append(
        element(
          'p',
          step.outcome === 'committed' && step.recorded.action === 'archive'
            ? 'The worker confirmed that the scan moved to Recent Scans.'
            : 'Observed result · ' + step.outcome
        )
      );
    const details = document.createElement('details');
    details.append(
      element('summary', 'Decision inputs'),
      element('pre', JSON.stringify(step.input, null, 2))
    );
    item.append(details);
    return item;
  });
  field('timeline').replaceChildren(...items);
}

function describeObservation(input) {
  if (input.stage === 'native')
    return `Staff chose ${input.navigation === 'delete' ? 'Delete' : 'Next'} on detail ${input.step} of ${input.total}.`;
  if (input.stage === 'lot_cleanup')
    return `Lot search finished on detail ${input.step} of ${input.total}. The extension checked which selection it could change.`;
  if (input.stage === 'detail') {
    const matching = input.rows.filter(
      (row) => row.agent !== 'different' && row.date
    );
    const labels = matching.map(
      (row) => `row ${row.row} (${row.lotEvidence.replaceAll('_', ' ')})`
    );
    return `Detail ${input.step} of ${input.total}. Rows matching the Agent and date · ${labels.join(', ') || 'none'}.`;
  }
  if (input.stage === 'navigation')
    return (
      (input.navigation === 'delete'
        ? 'After Delete. '
        : input.navigation === 'next'
          ? 'After Next. '
          : '') +
      `Chart ${input.chart}, ${input.surface} view, ${input.position} position.` +
      (input.position === 'incoming'
        ? input.replacement
          ? ' The replacement Lot control is present.'
          : ' The replacement Lot control has not been observed.'
        : '')
    );
  return `Delete on detail ${input.step} of ${input.total}. ${input.record ? 'Unused scan identified.' : 'No confirmed unused scan.'}`;
}

field('visit').addEventListener('change', showVisit);
field('file').addEventListener('change', async () => {
  const file = field('file').files[0];
  field('visits').hidden = true;
  field('status').textContent = '';
  visits = [];
  if (!file) return;
  try {
    const exported = JSON.parse(await file.text());
    if (file !== field('file').files[0]) return;
    visits = globalThis.VaxLinkReplay.replayDetailExport(exported);
    if (!visits.length) {
      field('status').textContent =
        'This export contains no recorded Multiple detail decisions.';
      return;
    }
    field('visit').replaceChildren(
      ...visits.map((visit) => element('option', `Visit ${visit.operation}`))
    );
    field('status').textContent =
      'Showing evidence through the last recorded observation.' +
      (exported.overwritten > 0
        ? ' Older Debug events were discarded before export.'
        : '');
    field('visits').hidden = false;
    showVisit();
  } catch {
    if (file === field('file').files[0])
      field('status').textContent = 'Could not read this Debug export.';
  }
});
