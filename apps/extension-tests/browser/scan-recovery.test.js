import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';

const inbox = 'vaxlink_pending_scan_inbox_v1';
const immunization = 'multiple_inject_queue_v1';
const inventory = 'inventory_scan_batch_v1';
const archive = 'vaxlink_skipped_dose_history_v1';

test('popup review moves only the selected scan and restores the exact removed dose', async (t) => {
  const { worker, page: popup } = await openExtensionProfile(t);
  const held = ['HELD-MOVE', 'HELD-KEEP'].map((lot) => ({
    captureId: lot,
    rawText: '010012345678901210' + lot,
    capturedAt: '2026-01-05T13:00:00.000Z',
    reviewState: 'inactive_chart'
  }));
  const removed = {
    id: 'removed-dose',
    lot: 'SAMELOT',
    tradename: 'Sample vaccine',
    dose_tracking: 'single_use',
    remaining_doses: 1
  };
  const existing = { ...removed, id: 'same-lot-other-dose' };
  const stock = { id: 'existing-stock', lot: 'OTHERLOT' };
  const fixtures = {
    [inbox]: held,
    [immunization]: [existing],
    [inventory]: [stock],
    [archive]: [removed]
  };
  await worker.evaluate(async (rows) => {
    await chrome.storage.local.set({
      ...rows,
      vaxlink_workflow_mode_v1: 'multiple'
    });
    await chrome.storage.session.set({
      vaxlink_recent_chart_lots_v1: [
        { id: 'recent-lot', lot: 'RECENTLOT', tradename: 'Sample vaccine' }
      ]
    });
  }, fixtures);
  const stored = () =>
    worker.evaluate(
      (keys) => chrome.storage.local.get(keys),
      Object.keys(fixtures)
    );

  await popup.goto(new URL('popup.html', worker.url()).href);
  await popup.getByRole('button', { name: 'Continue without scanner' }).click();
  await popup.getByText('Scans to review (2)', { exact: true }).click();
  await popup.getByRole('checkbox', { name: /^Select Lot HELD-MOVE,/ }).check();
  const move = popup.getByRole('button', { name: 'Move to tray' });
  const moveDialog = popup.getByRole('dialog', {
    name: 'Move 1 scan to a tray?'
  });
  await move.click();
  await moveDialog.getByRole('button', { name: 'Cancel' }).click();
  await moveDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), fixtures);

  await move.click();
  await moveDialog
    .getByRole('button', { name: 'Immunization', exact: true })
    .click();
  await popup
    .getByText('Moved 1 scan to Immunization.', { exact: true })
    .waitFor();
  const afterMove = await stored();
  assert.deepEqual(afterMove[inbox], [held[1]]);
  assert.deepEqual(afterMove[inventory], [stock]);
  assert.equal(afterMove[immunization].length, 2);
  const [unchanged, moved] = afterMove[immunization];
  assert.deepEqual(unchanged, existing);
  assert.equal(moved.raw_barcode, held[0].rawText);

  await popup.locator('#multipleModeSection').getByText('Recent Scans').click();
  const restore = popup.getByRole('button', {
    name: 'Restore Sample vaccine, lot SAMELOT'
  });
  await restore.click();
  await popup
    .getByText('Scan restored to the Immunization tray.', { exact: true })
    .waitFor();
  await restore.waitFor({ state: 'detached' });
  const afterRestore = await stored();
  assert.deepEqual(afterRestore, {
    ...afterMove,
    [immunization]: [...afterMove[immunization], removed],
    [archive]: []
  });

  await popup.locator('#inventoryModeBtn').click();
  await popup
    .locator('#inventoryModeSection')
    .getByText('Recent Scans')
    .click();
  const addAgain = popup.getByRole('button', {
    name: 'Add Sample vaccine, lot RECENTLOT again'
  });
  const addDialog = popup.getByRole('dialog', { name: 'Add recent lot?' });
  await addAgain.click();
  await addDialog.getByRole('button', { name: 'Cancel' }).click();
  await addDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), afterRestore);
  await addAgain.click();
  await addDialog.getByRole('button', { name: 'Add to tray' }).click();
  await popup.getByText('Lot added to Inventory.', { exact: true }).waitFor();
  const afterAdd = await stored();
  const added = afterAdd[inventory][1];
  assert.deepEqual(afterAdd, {
    ...afterRestore,
    [inventory]: [stock, added]
  });
  assert.equal(added.lot, 'RECENTLOT');
  assert.equal(added.dose_tracking, 'manual');
});
