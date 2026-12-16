import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile, until } from './extension.js';

const inbox = 'vaxlink_pending_scan_inbox_v1';
const immunization = 'multiple_inject_queue_v1';
const inventory = 'inventory_scan_batch_v1';
const archive = 'vaxlink_skipped_dose_history_v1';

test('shared Recent Scans adds held scans and archived doses to the active tray', async (t) => {
  const { worker, page: popup } = await openExtensionProfile(t);
  popup.setDefaultTimeout(6000);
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
  const archivedStock = {
    ...removed,
    id: 'archived-stock',
    lot: 'ARCHIVED-STOCK'
  };
  const stock = { id: 'existing-stock', lot: 'OTHERLOT' };
  const fixtures = {
    [inbox]: held,
    [immunization]: [existing],
    [inventory]: [stock],
    [archive]: [removed, archivedStock]
  };
  await worker.evaluate(async (rows) => {
    await chrome.storage.local.set({
      ...rows,
      vaxlink_workflow_mode_v1: 'multiple'
    });
    await rememberVerifiedChartLot({
      lot: 'RECENTLOT',
      tradename: 'Sample vaccine',
      barcode_expiry: '2001-01-01',
      inventory_expiry: '2099-01-01'
    });
  }, fixtures);
  const stored = () =>
    worker.evaluate(
      (keys) => chrome.storage.local.get(keys),
      Object.keys(fixtures)
    );

  await popup.goto(new URL('popup.html', worker.url()).href);
  await popup.getByRole('button', { name: 'Continue without scanner' }).click();
  await popup.locator('#recentScansSummary').click();
  const history = popup.locator('#recentChartLots');
  const heldList = history.locator('#heldScannerScans');
  const archived = (lot) =>
    history.getByRole('button', {
      name: `Add Sample vaccine, lot ${lot} to tray`
    });
  const expiredLot = archived('RECENTLOT');
  const expiredRow = history.getByRole('row').filter({ hasText: 'RECENTLOT' });
  await expiredRow.waitFor();
  assert.deepEqual(
    (await expiredRow.getByRole('cell').allTextContents()).slice(0, 3),
    ['Sample vaccine', 'RECENTLOT', '2001-01-01Expired']
  );
  await expiredRow
    .getByRole('button', { name: 'Actions for Sample vaccine, lot RECENTLOT' })
    .click();
  const unavailable = expiredRow.getByText('Original barcode unavailable', {
    exact: true
  });
  await unavailable.waitFor();
  await popup.keyboard.press('Escape');
  await unavailable.waitFor({ state: 'hidden' });
  const addToTray = (dialog) =>
    dialog.getByRole('button', { name: 'Add to tray', exact: true });
  await popup.getByRole('checkbox', { name: /^Select Lot HELD-MOVE,/ }).check();
  const move = popup.locator('#moveHeldScansBtn');
  const moveDialog = popup.getByRole('dialog', {
    name: 'Add 1 scan to Immunization?'
  });
  await move.click();
  await moveDialog.getByRole('button', { name: 'Cancel' }).click();
  await moveDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), fixtures);

  await move.click();
  await addToTray(moveDialog).waitFor();
  assert.equal(await moveDialog.getByRole('button').count(), 2);
  await addToTray(moveDialog).click();
  await heldList
    .getByRole('button', { name: 'Add Lot HELD-MOVE to tray' })
    .waitFor({ state: 'detached' });
  const afterMove = await stored();
  assert.deepEqual(afterMove[inbox], [held[1]]);
  assert.deepEqual(afterMove[inventory], [stock]);
  assert.equal(afterMove[immunization].length, 2);
  const [unchanged, moved] = afterMove[immunization];
  assert.deepEqual(unchanged, existing);
  assert.equal(moved.raw_barcode, held[0].rawText);

  const addDialog = popup.locator('#recentChartLotDialog');
  await archived('SAMELOT').click();
  await addDialog
    .getByRole('heading', { name: 'Restore dose to Immunization?' })
    .waitFor();
  await addDialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await archived('SAMELOT').waitFor({ state: 'detached' });
  const afterRestore = await stored();
  assert.deepEqual(afterRestore, {
    ...afterMove,
    [immunization]: [...afterMove[immunization], removed],
    [archive]: [archivedStock]
  });

  await popup.locator('#inventoryModeBtn').click();
  await expiredLot.waitFor();
  const addHeldStock = heldList.getByRole('button', {
    name: 'Add Lot HELD-KEEP to tray'
  });
  await addHeldStock.click();
  await addToTray(
    popup.getByRole('dialog', { name: 'Add 1 scan to Inventory?' })
  ).click();
  await addHeldStock.waitFor({ state: 'detached' });
  const heldStock = (await stored())[inventory][1];
  assert.equal(heldStock.raw_barcode, held[1].rawText);
  await archived('ARCHIVED-STOCK').click();
  await addDialog
    .getByRole('heading', { name: 'Restore dose to Inventory?' })
    .waitFor();
  await addDialog.getByRole('button', { name: 'Restore', exact: true }).click();
  await archived('ARCHIVED-STOCK').waitFor({ state: 'detached' });
  const afterInventory = {
    ...afterRestore,
    [inventory]: [stock, heldStock, archivedStock],
    [inbox]: [],
    [archive]: []
  };
  assert.deepEqual(await stored(), afterInventory);

  await expiredLot.click();
  await addDialog.getByRole('heading', { name: 'Add to Inventory?' }).waitFor();
  await popup.keyboard.press('Escape');
  await addDialog.waitFor({ state: 'hidden' });
  assert.deepEqual(await stored(), afterInventory);
  await expiredLot.click();
  await addDialog.getByRole('button', { name: 'Add', exact: true }).click();
  const inventoryLot = await until('recent lot saved in Inventory', async () =>
    (await stored())[inventory].find((row) => row.lot === 'RECENTLOT')
  );
  assert.equal(inventoryLot.dose_tracking, 'manual');
  assert.ok(!inventoryLot.reference_only);

  await popup.locator('#immunizationModeBtn').click();
  await expiredLot.click();
  await addDialog.getByText(/RECENTLOT.*Reference only/).waitFor();
  await addDialog.getByRole('button', { name: 'Add', exact: true }).click();
  const immunizationLot = await until(
    'recent lot saved in Immunization',
    async () =>
      (await stored())[immunization].find((row) => row.lot === 'RECENTLOT')
  );
  assert.equal(immunizationLot.reference_only, true);
  assert.equal(immunizationLot.expiry_flag, 'expired');
  const beforeDiscard = await stored();
  await expiredRow.getByRole('button', { name: /^Actions for/ }).click();
  await expiredRow.getByRole('button', { name: 'Discard' }).click();
  await expiredRow.waitFor({ state: 'detached' });
  assert.deepEqual(await stored(), beforeDiscard);
});
