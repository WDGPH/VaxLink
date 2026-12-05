import assert from 'node:assert/strict';
import test from 'node:test';
import { fixture, shown } from './helpers/panorama-lot-fixture.js';

function grid() {
  const { context } = fixture();
  const form = context.getPanoramaAutofillForm();
  const date = '2026/10/30';
  const field = {
    value: '',
    isConnected: true,
    maxLength: 4000,
    matches: () => false,
    getBoundingClientRect: shown,
    dispatchEvent() {}
  };
  form.querySelectorAll = (selector) =>
    selector.includes('histwizsection_otherReactioninput:inputTextarea')
      ? [field]
      : [];
  const row = {
    agentField: {},
    agentText: 'MMR',
    dateField: {},
    dateText: date
  };
  const assignment = {
    agent: context.panoramaAgentIdentity(row.agentText),
    agentField: row.agentField,
    requestDate: true,
    expectedDate: date
  };
  context.applyAutofillSettings({
    [context.VaxLinkWorkflow.IMMUNIZATION_NOTES_ENABLED_KEY]: true,
    [context.VaxLinkWorkflow.IMMUNIZATION_NOTES_TEXT_KEY]: 'Sample note'
  });
  Object.assign(context, {
    getPanoramaFormContext: () => ({ kind: 'multiple_grid' }),
    getPanoramaMultipleGridRowState: () => ({ ...row })
  });
  const data = context.beginPanoramaAutofill({});
  return { context, data, assignment, field, row };
}

test('the grid does not write Comments after the selected Agent changes during route verification', async () => {
  const { context, data, assignment, field, row } = grid();
  let busy = true;
  let resume;
  const routeRequested = Promise.withResolvers();
  const route = Promise.withResolvers();
  data._vaxlinkOwner.scannerRoute = {};
  Object.assign(context, {
    isPrimeFacesAjaxBusy: () => busy,
    setTimeout(callback) {
      resume = callback;
    },
    checkPanoramaScannerRoute() {
      routeRequested.resolve();
      return route.promise;
    }
  });
  const pending = context.verifyTrayGridAssignment(assignment, data);
  busy = false;
  resume();
  await routeRequested.promise;
  row.agentText = 'Different Agent';
  route.resolve(true);
  assert.equal(await pending, 'row_changed');
  assert.equal(field.value, '');
});

test('the grid rechecks the selected Agent after Panorama handles the note', async () => {
  const { context, data, assignment, field, row } = grid();
  field.dispatchEvent = (event) => {
    if (event.type === 'input') row.agentText = 'Different Agent';
  };
  assert.equal(
    await context.verifyTrayGridAssignment(assignment, data),
    'row_changed'
  );
});
