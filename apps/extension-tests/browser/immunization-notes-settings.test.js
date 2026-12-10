import assert from 'node:assert/strict';
import test from 'node:test';
import { openExtensionProfile } from './extension.js';

test('immunization notes are opt-in and only Save keeps edited text', async (t) => {
  const { worker, page } = await openExtensionProfile(t);
  await page.goto(new URL('popup.html', worker.url()).href);
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  const openAutofill = () =>
    page.locator('#autofillSettingsSection summary').click();
  await openAutofill();

  const toggle = page.getByRole('checkbox', { name: 'Immunization notes' });
  const configure = page.getByRole('button', { name: 'Edit note' });
  const dialog = page.getByRole('dialog', { name: 'Immunization notes' });
  const text = dialog.getByRole('textbox', { name: 'Note text' });
  assert.equal(await toggle.isChecked(), false);
  assert.equal(await configure.isVisible(), false);
  await toggle.check();
  await configure.click();
  assert.equal(
    await text.evaluate((field) => field === document.activeElement),
    true
  );
  const savedNote = '  Line one\nLine two  ';
  await text.fill(savedNote);
  await dialog.getByRole('button', { name: 'Save' }).click();
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(
    await configure.evaluate((button) => button === document.activeElement),
    true
  );

  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await openAutofill();
  await configure.click();
  assert.equal(await toggle.isChecked(), true);
  assert.equal(await text.inputValue(), savedNote);
  await text.fill('Discard with Cancel');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await configure.click();
  assert.equal(await text.inputValue(), savedNote);
  await text.fill('Discard with Escape');
  await text.press('Escape');
  await dialog.waitFor({ state: 'hidden' });

  await toggle.uncheck();
  await configure.waitFor({ state: 'hidden' });
  await toggle.check();
  await configure.click();
  assert.equal(await text.inputValue(), savedNote);
});
