import '../shared/storage-ready.js';
import { showOutput } from '../popup-ui.js';

function writeOutput(message, type = 'info') {
  showOutput(document.getElementById('output'), message, type);
}
function getLocalStorage(keys) {
  return globalThis.withVaxLinkStorage(
    () =>
      new Promise((resolve, reject) => {
        chrome.storage.local.get(keys, (result) => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve(result);
        });
      })
  );
}

function setLocalStorage(values) {
  return globalThis.withVaxLinkStorage(
    () =>
      new Promise((resolve, reject) => {
        chrome.storage.local.set(values, () => {
          if (chrome.runtime.lastError) {
            reject(new Error(chrome.runtime.lastError.message));
            return;
          }
          resolve();
        });
      })
  );
}

function sendRuntimeMessage(message) {
  return new Promise((resolve, reject) => {
    chrome.runtime.sendMessage(message, (response) => {
      if (chrome.runtime.lastError) {
        reject(new Error(chrome.runtime.lastError.message));
        return;
      }
      resolve(response);
    });
  });
}

function downloadTextFile(filename, text, mimeType) {
  const blob = new Blob([text], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function downloadJsonFile(filename, data) {
  downloadTextFile(
    filename,
    JSON.stringify(data, null, 2),
    'application/json;charset=utf-8'
  );
}

function readDialogChoice(dialog) {
  // A closed dialog keeps the last choice. Escape must never repeat a prior Add or Move.
  dialog.returnValue = '';
  return new Promise((resolve) => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue), {
      once: true
    });
    dialog.showModal();
  });
}

export {
  writeOutput,
  getLocalStorage,
  setLocalStorage,
  sendRuntimeMessage,
  downloadTextFile,
  downloadJsonFile,
  readDialogChoice
};
