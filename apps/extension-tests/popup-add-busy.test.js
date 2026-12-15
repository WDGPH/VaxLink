import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const barcode = (lot) => `01001234567890121727123110${lot}`;
const trayEntries = [
  {
    mode: 'multiple',
    panel: 'queueEntryPanel',
    toggle: 'queueEntryToggleBtn',
    input: 'queueBarcodeInput',
    cancel: 'cancelQueueEntryBtn',
    add: 'addQueueBtn',
    switchMode: 'inventoryModeBtn'
  },
  {
    mode: 'inventory',
    panel: 'inventoryEntryPanel',
    toggle: 'inventoryEntryToggleBtn',
    input: 'inventoryBarcodeInput',
    cancel: 'cancelInventoryEntryBtn',
    add: 'addBatchBtn',
    switchMode: 'immunizationModeBtn'
  }
];
let instance = 0;

async function popup(failSave = false, mode = 'inventory') {
  let release, started, ready, focused;
  const pending = new Promise((resolve) => {
    started = resolve;
  });
  const background = createBackgroundHarness(makeTestNvcBundle(), {
    storage: { vaxlink_workflow_mode_v1: mode },
    failStorageSet: (values) =>
      failSave &&
      ('inventory_scan_batch_v1' in values ||
        'multiple_inject_queue_v1' in values)
  });
  const nodes = Object.fromEntries(
    [
      'scannedData',
      'queueBarcodeInput',
      'addBatchBtn',
      'addQueueBtn',
      'queueEntryPanel',
      'queueEntryToggleBtn',
      'cancelQueueEntryBtn',
      'inventoryBarcodeInput',
      'inventoryEntryPanel',
      'inventoryEntryToggleBtn',
      'cancelInventoryEntryBtn',
      'inventoryModeBtn',
      'immunizationModeBtn',
      'output',
      'queueSaveNotice',
      'queueSaveNoticeText',
      'dismissQueueSaveNotice'
    ].map((id) => [
      id,
      {
        value: barcode('TESTLOT'),
        readOnly: false,
        textContent: 'Add',
        innerHTML: '',
        hidden: [
          'queueSaveNotice',
          'queueEntryPanel',
          'inventoryEntryPanel'
        ].includes(id),
        disabled: ['queueEntryToggleBtn', 'inventoryEntryToggleBtn'].includes(
          id
        ),
        style: {},
        dataset: {},
        listeners: {},
        classList: { toggle() {} },
        attributes: {},
        closest(selector) {
          assert.equal(selector, 'details');
          return {
            querySelector: () => ({ focus: () => (focused = id + ' menu') })
          };
        },
        matches() {
          return false;
        },
        querySelector() {
          return null;
        },
        setAttribute(name, value) {
          this.attributes[name] = value;
        },
        focus() {
          focused = id;
        },
        addEventListener(type, listener) {
          this.listeners[type] = listener;
        }
      }
    ])
  );
  globalThis.document = {
    getElementById: (id) => nodes[id] || null,
    querySelectorAll: () => [],
    addEventListener(_type, listener) {
      ready = listener;
    }
  };
  globalThis.chrome = background.createPopupChrome((message, send) => {
    if (message.action === 'lookupVaccineInfo' && message.lot === 'TESTLOT') {
      release = send;
      started();
    } else send();
  });
  globalThis.chrome.runtime.getManifest = () => ({
    update_url: 'https://clients2.google.com/service/update2/crx'
  });
  // Opening a new popup creates fresh module state; the query does the same here.
  await import(
    new URL(`../extension/popup.js?case=${++instance}`, import.meta.url)
  );
  await ready();
  return {
    nodes,
    focused: () => focused,
    background,
    pending,
    release: () => release(),
    setSaveFailure: (value) => {
      failSave = value;
    },
    click: (id) => nodes[id].listeners.click()
  };
}

test('switching modes cannot cancel an in-flight save or replace the new draft', async () => {
  const p = await popup();
  p.click('inventoryEntryToggleBtn');
  const adding = p.click('addBatchBtn');
  await p.pending;
  await p.click('immunizationModeBtn');
  assert.equal(p.nodes.inventoryBarcodeInput.readOnly, true);
  assert.equal(p.nodes.queueBarcodeInput.readOnly, false);
  p.nodes.queueBarcodeInput.value = barcode('NEXTLOT');
  p.release();
  await adding;
  assert.equal(
    p.background.storageData.get('inventory_scan_batch_v1')[0].lot,
    'TESTLOT'
  );
  assert.equal(p.nodes.queueBarcodeInput.value, barcode('NEXTLOT'));
  assert.equal(p.nodes.addBatchBtn.disabled, false);
});

test('new input survives completion and Add recovers after success or failure', async () => {
  for (const { mode, toggle, add, input, panel, switchMode } of trayEntries) {
    for (const fail of [false, true]) {
      const p = await popup(fail, mode);
      p.click(toggle);
      const adding = p.click(add);
      await p.pending;
      assert.equal(p.nodes[add].disabled, true);
      assert.equal(p.nodes[input].readOnly, true);
      p.nodes[input].value = barcode('NEXTLOT');
      p.nodes.output.innerHTML = 'Current preview';
      if (fail) await p.click(switchMode);
      p.release();
      await adding;
      assert.equal(p.nodes[input].value, barcode('NEXTLOT'));
      assert.equal(p.nodes[panel].hidden, false);
      assert.equal(p.nodes.output.innerHTML, 'Current preview');
      assert.equal(p.nodes[add].disabled, false);
      assert.equal(p.nodes[input].readOnly, false);
      assert.equal(p.nodes[add].textContent, 'Add');
      assert.equal(p.nodes.queueSaveNotice.hidden, !fail);
      if (fail) {
        assert.match(
          p.nodes.queueSaveNoticeText.textContent,
          /save not confirmed/
        );
        await p.click('dismissQueueSaveNotice');
        assert.equal(p.nodes.queueSaveNotice.hidden, true);
      }
    }
  }
});

test('a later confirmed save clears the notice, while an older completion preserves a newer failure', async () => {
  const p = await popup(true);
  const older = p.click('addBatchBtn');
  await p.pending;
  await p.click('immunizationModeBtn');
  p.nodes.queueBarcodeInput.value = barcode('NEXTLOT');
  await p.click('addQueueBtn');
  const warning = p.nodes.queueSaveNoticeText.textContent;
  assert.equal(p.nodes.queueSaveNotice.hidden, false);
  p.setSaveFailure(false);
  p.release();
  await older;
  assert.equal(p.nodes.queueSaveNotice.hidden, false);
  assert.equal(p.nodes.queueSaveNoticeText.textContent, warning);
  await p.click('addQueueBtn');
  assert.equal(p.nodes.queueSaveNotice.hidden, true);
});

test('both queues keep entry drafts and close only after a confirmed save', async () => {
  for (const { mode, panel, toggle, input, cancel, add } of trayEntries) {
    for (const fail of [false, true]) {
      const p = await popup(fail, mode);
      assert.equal(p.nodes[panel].hidden, true);
      assert.equal(p.nodes[toggle].disabled, false);
      p.click(toggle);
      assert.equal(p.nodes[panel].hidden, false);
      assert.equal(p.nodes[toggle].attributes['aria-expanded'], 'true');
      assert.equal(p.focused(), input);
      p.click(cancel);
      assert.equal(p.nodes[panel].hidden, true);
      assert.equal(p.nodes[input].value, barcode('TESTLOT'));
      assert.equal(p.focused(), toggle + ' menu');
      p.click(toggle);
      const adding = p.click(add);
      await p.pending;
      assert.equal(p.nodes[toggle].disabled, true);
      assert.equal(p.nodes[cancel].disabled, true);
      p.release();
      await adding;
      assert.equal(p.nodes[toggle].disabled, false);
      assert.equal(p.nodes[cancel].disabled, false);
      assert.equal(p.nodes[panel].hidden, !fail);
      assert.equal(p.nodes[input].value, fail ? barcode('TESTLOT') : '');
      assert.equal(p.nodes[toggle].attributes['aria-expanded'], String(fail));
      if (!fail) assert.equal(p.focused(), toggle + ' menu');
    }
  }
});

test('both trays save mixed batches in order and keep only failed entries for retry', async () => {
  for (const { mode, toggle, add, input, panel } of trayEntries) {
    const p = await popup(false, mode);
    const storageKey =
      mode === 'multiple'
        ? 'multiple_inject_queue_v1'
        : 'inventory_scan_batch_v1';
    p.click(toggle);
    const quoted = barcode('LOT,WITH,COMMA') + '\x1d21CASE01';
    p.nodes[input].value =
      `${barcode('TESTLOT')},"bad,entry"\n"${quoted}",${barcode('NEXTLOT')}\n"10INCOMPLETE,10NOTADOSE`;
    const adding = p.click(add);
    await p.pending;
    p.release();
    await adding;
    const records = p.background.storageData.get(storageKey);
    assert.deepEqual(
      Array.from(records, (row) => row.lot),
      ['TESTLOT', 'LOT,WITH,COMMA', 'NEXTLOT']
    );
    assert.equal(records[1].raw_barcode, quoted);
    assert.equal(p.nodes[input].value, '"bad,entry"\n"10INCOMPLETE,10NOTADOSE');
    assert.equal(p.nodes[panel].hidden, false);
    assert.match(p.nodes.queueSaveNoticeText.textContent, /Barcode 2: /);
    p.nodes[input].value = barcode('FIXEDLOT');
    await p.click(add);
    assert.deepEqual(
      Array.from(p.background.storageData.get(storageKey), (row) => row.lot),
      ['TESTLOT', 'LOT,WITH,COMMA', 'NEXTLOT', 'FIXEDLOT']
    );
    assert.equal(p.nodes[panel].hidden, true);
    assert.equal(p.nodes.queueSaveNotice.hidden, true);
  }
});

test('packaging barcode feedback keeps the draft and adds no tray row', async () => {
  const component = '(01)00012345600012(243)PART(99)10FALSE';
  for (const { mode, panel, toggle, input, add } of trayEntries) {
    const p = await popup(false, mode);
    p.click(toggle);
    p.nodes[input].value = component;
    await p.click(add);
    assert.match(
      p.nodes.output.innerHTML,
      /This packaging barcode has no lot number/
    );
    assert.equal(p.nodes[input].value, component);
    assert.equal(p.nodes[panel].hidden, false);
    assert.equal(
      p.background.storageData.get('multiple_inject_queue_v1'),
      undefined
    );
    assert.equal(
      p.background.storageData.get('inventory_scan_batch_v1'),
      undefined
    );
  }
});
