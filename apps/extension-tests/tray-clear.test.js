import assert from 'node:assert/strict';
import test from 'node:test';
import '../extension/shared/tray-doses.js';
import '../extension/shared/tray-clear.js';

test('tray clear confirms the displayed scans and starts over when the tray or menu changes', async () => {
  const menu = Object.assign(new EventTarget(), { open: true });
  const button = Object.assign(new EventTarget(), {
    setAttribute() {},
    toggleAttribute() {}
  });
  const messages = [];
  const observations = [];
  const clears = [];
  const { trayClearRow } = globalThis.VaxLinkTrayDoses;
  const update = globalThis.VaxLinkTrayClear.bindTrayClear(button, {
    menu,
    label: 'Immunization',
    clear: async (expected) => clears.push(expected),
    feedback: (message) => messages.push(message),
    observe: (result) => observations.push(result)
  });
  const click = () => button.dispatchEvent(new Event('click'));
  const first = { id: 'first' };
  const second = { id: 'second' };
  update([first]);
  click();
  assert.equal(button.textContent, 'Confirm clear');
  assert.deepEqual(clears, []);
  update([first, second]);
  assert.equal(button.textContent, 'Clear tray');
  assert.match(messages.at(-1), /tray changed/);

  click();
  menu.open = false;
  menu.dispatchEvent(new Event('toggle'));
  assert.equal(button.textContent, 'Clear tray');
  assert.deepEqual(clears, []);

  update([{ ...first, dose_reservations: [{ token: 'held' }] }, second]);
  click();
  assert.equal(button.textContent, 'Clear tray');
  assert.equal(observations.at(-1), 'blocked_reserved');
  assert.match(messages.at(-1), /original chart/);

  menu.open = true;
  update([first, second]);
  click();
  click();
  await new Promise(setImmediate);
  assert.deepEqual(clears, [[trayClearRow(first), trayClearRow(second)]]);
  assert.match(messages.at(-1), /Immunization tray cleared/);
});
