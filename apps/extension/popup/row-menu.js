import { writeOutput } from './browser.js';

let lastCopiedBarcode;
const barcodesByMenu = new WeakMap();

export function wasBarcodeCopied(raw) {
  return raw === lastCopiedBarcode;
}

export function hasSavedBarcode(raw) {
  return [...document.querySelectorAll('.tray-menu-options[popover]')].some(
    (menu) => barcodesByMenu.get(menu) === raw
  );
}

export function savedBarcode(row) {
  const raw = row.raw_barcode;
  const parser = globalThis.VaxLinkGS1Parser;
  return parser.readBarcodeInput(raw) || parser.isRetailBarcode(raw) ? raw : '';
}

export function createRowMenu(label) {
  const menu = document.createElement('div');
  menu.className = 'tray-menu';
  const trigger = document.createElement('button');
  trigger.type = 'button';
  trigger.className = 'row-menu-trigger';
  trigger.textContent = '⋯';
  trigger.setAttribute('aria-label', `Actions for ${label}`);
  const options = document.createElement('div');
  options.className = 'tray-menu-options';
  options.popover = 'auto';
  trigger.popoverTargetElement = options;
  menu.append(trigger, options);
  return { menu, trigger, options };
}

export function appendCopyBarcode(options, trigger, rawBarcode) {
  if (!rawBarcode) {
    const unavailable = document.createElement('span');
    unavailable.className = 'barcode-unavailable';
    unavailable.textContent = 'Original barcode unavailable';
    options.append(unavailable);
    return;
  }
  barcodesByMenu.set(options, rawBarcode);
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.textContent = 'Copy barcode';
  copy.addEventListener('click', async () => {
    let copied = false;
    try {
      await navigator.clipboard.writeText(rawBarcode);
      lastCopiedBarcode = rawBarcode;
      copied = true;
    } catch {
      // Keep the result visible when browser clipboard access is unavailable.
    }
    options.hidePopover();
    trigger.focus();
    writeOutput(
      copied ? 'Barcode copied.' : 'Could not copy the barcode. Try again.',
      copied ? 'success' : 'error'
    );
  });
  options.append(copy);
}
