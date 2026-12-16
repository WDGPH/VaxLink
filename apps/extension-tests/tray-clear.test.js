import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/shared/tray-doses.js';
import '../extension/shared/tray-clear.js';

test('tray clear reports what closes each armed confirmation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const menu = Object.assign(new EventTarget(), { open: true });
  const button = Object.assign(new EventTarget(), {
    setAttribute() {},
    toggleAttribute() {}
  });
  const messages = [];
  const observations = [];
  const clears = [];
  const offeredReviews = [];
  const { trayClearRow } = globalThis.VaxLinkTrayDoses;
  const { update, dismiss } = globalThis.VaxLinkTrayClear.bindTrayClear(
    button,
    {
      menu,
      label: 'Immunization',
      clear: async (expected) => clears.push(expected),
      feedback: (message) => messages.push(message),
      observe: (result) => observations.push(result),
      reviewReserved: (rows) =>
        rows.some((row) =>
          row.dose_reservations?.some(
            (dose) => dose.review && offeredReviews.push(dose.token)
          )
        )
    }
  );
  const click = () => button.dispatchEvent(new Event('click'));
  const first = { id: 'first' };
  const second = { id: 'second' };
  update([first]);
  click();
  assert.equal(button.textContent, 'Confirm clear');
  assert.deepEqual(clears, []);
  update([first, second]);
  assert.equal(button.textContent, 'Clear tray');
  assert.equal(observations.at(-1), 'changed');
  assert.match(messages.at(-1), /tray changed/);

  click();
  menu.open = false;
  menu.dispatchEvent(new Event('toggle'));
  assert.equal(button.textContent, 'Clear tray');
  assert.equal(observations.at(-1), 'closed');
  assert.deepEqual(clears, []);
  const afterClose = observations.length;
  dismiss();
  t.mock.timers.tick(5000);
  assert.equal(observations.length, afterClose);

  update([{ ...first, dose_reservations: [{ token: 'held' }] }, second]);
  click();
  assert.equal(button.textContent, 'Clear tray');
  assert.equal(observations.at(-1), 'blocked_reserved');
  assert.match(messages.at(-1), /doses in progress/);

  const notices = messages.length;
  update([
    { ...first, dose_reservations: [{ token: 'review', review: true }] },
    second
  ]);
  click();
  click();
  assert.deepEqual(offeredReviews, ['review', 'review']);
  assert.equal(
    messages.length,
    notices,
    'Clear leaves review feedback to the dose question'
  );

  menu.open = true;
  update([first, second]);
  click();
  t.mock.timers.tick(5000);
  assert.equal(button.textContent, 'Clear tray');
  assert.equal(observations.at(-1), 'expired');

  click();
  update([{ ...first, dose_reservations: [{ token: 'held' }] }, second]);
  assert.deepEqual(observations.slice(-2), [
    'confirm_requested',
    'blocked_reserved'
  ]);
  assert.deepEqual(clears, []);
  update([first, second]);
  click();
  click();
  await new Promise(setImmediate);
  assert.equal(observations.at(-1), 'confirm_requested');
  assert.deepEqual(clears, [[trayClearRow(first), trayClearRow(second)]]);
  assert.match(messages.at(-1), /Immunization tray cleared/);
});
