import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// A GS separator keeps a following serial number distinct from the variable-length Lot.
export function buildVialBarcode({ gtin, expiryIso, lot, serial }) {
  const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(expiryIso || '');
  const expiry = date ? '17' + date[1].slice(2) + date[2] + date[3] : '';
  return '01' + gtin + expiry + '10' + lot + (serial ? '\x1d21' + serial : '');
}

const BACKGROUND_PATH = path.resolve(
  fileURLToPath(import.meta.url),
  '../../../extension/background.js'
);
const BACKGROUND_DIR = path.dirname(BACKGROUND_PATH);
const OVERLAY_PATH = 'worker/catalogue/catalogue-overlay.json';

export function loadTestCatalogueOverlay() {
  return JSON.parse(
    readFileSync(path.join(BACKGROUND_DIR, OVERLAY_PATH), 'utf8')
  );
}

export function makeTestCatalogueOverlay(entries, version = '3.2.1') {
  const overlay = loadTestCatalogueOverlay();
  for (const { resource } of overlay.entry) {
    resource.version = version;
    resource.concept =
      resource.id === 'vaxlink-gtin'
        ? entries.map(({ gtin, din, target, packageLevel }) => ({
            code: gtin,
            display: 'Test package',
            property: [
              {
                code: 'drugIdentificationNumber',
                valueCoding: {
                  system: 'http://hl7.org/fhir/NamingSystem/ca-hc-din',
                  code: din
                }
              },
              { code: 'intent', valueCode: 'addition' },
              { code: 'nvcVersions', valueString: '1.140+' },
              ...(packageLevel
                ? [{ code: 'packageLevel', valueString: packageLevel }]
                : [])
            ],
            ...(target && {
              extension: [
                {
                  url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-tradename-concept',
                  valueCodeableConcept: {
                    coding: [
                      {
                        system: 'http://snomed.info/sct/20611000087101',
                        code: target
                      }
                    ]
                  }
                }
              ]
            })
          }))
        : [];
  }
  return overlay;
}

export function makeTestLotAddition({ gtin, din, target, generic, lotNumber }) {
  const overlay = makeTestCatalogueOverlay([{ gtin, din, target }]);
  const [addition] = overlay.entry[0].resource.concept;
  addition.code = 'addition-001';
  addition.display = lotNumber;
  addition.property.push(
    { code: 'gtin', valueString: gtin },
    { code: 'lotNumber', valueString: lotNumber },
    {
      code: 'expectedGeneric',
      valueCoding: {
        system: 'http://snomed.info/sct/20611000087101',
        code: generic
      }
    }
  );
  return addition;
}

export const popupSender = {
  id: 'vaxlink-test',
  url: 'chrome-extension://vaxlink-test/popup.html'
};

// Load the real content scripts with the same VM approach as the background.
// Startup stays before DOM readiness and the initial settings response.
export function createContentHarness(
  globals = {},
  extensionDir = BACKGROUND_DIR
) {
  const documentListeners = new Map();
  const messageListeners = [];
  const storageReads = [];
  const storageListeners = [];
  const windowListeners = new Map();
  const chartAttributes = new Map();
  const location =
    globals.location ||
    new URL(
      'https://trpanoramadhir.prod.ehealthontario.ca/ImmsWeb/pages/recordImms/form'
    );
  const window = {
    ...globals.window,
    location,
    addEventListener(type, callback) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(callback);
    }
  };
  window.top = window.self = window;
  const context = vm.createContext({
    console,
    crypto: globalThis.crypto,
    performance,
    URL,
    ...globals,
    location,
    window,
    document: {
      readyState: 'loading',
      visibilityState: 'visible',
      hasFocus: () => true,
      querySelector: () => null,
      querySelectorAll: () => [],
      documentElement: {
        getAttribute: (key) => chartAttributes.get(key) || null,
        setAttribute: (key, value) => chartAttributes.set(key, value)
      },
      ...globals.document,
      addEventListener(type, callback) {
        if (!documentListeners.has(type)) documentListeners.set(type, []);
        documentListeners.get(type).push(callback);
      }
    },
    chrome: {
      runtime: {
        id: 'vaxlink-test',
        getManifest: () => manifest,
        sendMessage(request) {
          if (request.action === 'waitForVaxLinkStorage')
            return Promise.resolve({ success: true });
          throw new Error(
            'No background message handler in this chart fixture'
          );
        },
        onMessage: {
          addListener: (listener) => messageListeners.push(listener)
        }
      },
      storage: {
        local: {
          get(keys, callback) {
            if (!callback) return Promise.resolve({});
            storageReads.push({ keys, callback });
          }
        },
        onChanged: {
          addListener: (listener) => storageListeners.push(listener)
        }
      }
    }
  });
  const manifest = JSON.parse(
    readFileSync(path.join(extensionDir, 'manifest.json'), 'utf8')
  );
  for (const file of manifest.content_scripts[0].js) {
    vm.runInContext(
      readFileSync(path.join(extensionDir, file), 'utf8'),
      context,
      { filename: file }
    );
  }
  return {
    context,
    documentListeners,
    windowListeners,
    messageListeners,
    storageReads,
    storageListeners
  };
}

// Deliver through the chart's frame and worker-sender checks.
export function deliverScannerScanToChart(
  { context, messageListeners },
  rawText,
  startBy = Date.now() + 1500
) {
  const message = {
    action: 'vaxlinkScanCaptured',
    scan: { captureId: 'training-capture', rawText, source: 'web-serial' },
    contextToken: context.getScannerDeliveryContext('provider_single'),
    scannerRoute: { startBy }
  };
  return new Promise((resolve) => {
    const handled = messageListeners.some(
      (listener) =>
        listener(message, { id: context.chrome.runtime.id }, resolve) === true
    );
    if (!handled) throw new Error('Chart did not handle the scanner message');
  });
}

export function makeTestNvcBundle(code = 'TESTLOT') {
  return {
    resourceType: 'Bundle',
    type: 'collection',
    entry: [
      {
        resource: {
          resourceType: 'ValueSet',
          id: 'Tradename',
          compose: {
            include: [
              { concept: [{ code: 'trade-1', display: 'Test vaccine' }] }
            ]
          }
        }
      },
      {
        resource: {
          resourceType: 'CodeSystem',
          id: 'nvc-vaccine-lot-id',
          concept: [
            {
              code,
              property: [{ code: 'lotNumber', valueString: code }],
              extension: [
                {
                  url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-tradename-concept',
                  valueCodeableConcept: { coding: [{ code: 'trade-1' }] }
                }
              ]
            }
          ]
        }
      }
    ]
  };
}

// Clinical fields shared by the two supplier records in the NVC fixture.
export function nimenrixClinicalFields() {
  return Object.entries({
    'protects-against-disease': ['Meningococcal disease'],
    'contains-antigen': ['Meningococcal conjugate'],
    'route-of-admin': ['IM'],
    strength: 'See product monograph',
    'typical-dose-size': '0.5',
    'typical-dose-size-uom': 'ML'
  }).map(([key, value]) => ({
    url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-' + key,
    ...(Array.isArray(value)
      ? { valueCodeableConcept: { coding: [{ display: value[0] }] } }
      : { valueString: value })
  }));
}

// Fictional package identifiers for offline browser and scanner tests.
export function addTestGtin(bundle, product, gtin, din) {
  product.property = [
    ...(product.property || []),
    {
      code: 'drugIdentificationNumber',
      valueCoding: { code: din }
    }
  ];
  let table = bundle.entry.find(({ resource }) => resource.id === 'nvc-gtin');
  if (!table) {
    table = {
      resource: { resourceType: 'CodeSystem', id: 'nvc-gtin', concept: [] }
    };
    bundle.entry.push(table);
  }
  table.resource.concept.push({
    code: gtin,
    property: [{ code: 'drugIdentificationNumber', valueCoding: { code: din } }]
  });
}

export function createBackgroundHarness(bundle, options = {}) {
  const storageData = new Map();
  // Seed storage the way a synced production install looks: cached bundle plus
  // a fresh last-check timestamp so the startup auto-refresh skips the network.
  storageData.set('nvc_bundle_override', bundle);
  storageData.set('nvc_bundle_last_check_at', new Date().toISOString());
  for (const [key, value] of Object.entries(options.storage || {})) {
    storageData.set(key, value);
  }

  const sessionData = options.sessionStorage || new Map();
  const tabRemovedListeners = [];
  const tabActivatedListeners = [];
  const windowFocusListeners = [];
  const changedListeners = [];
  const messageListeners = [];
  const startupListeners = [];
  const installListeners = [];
  const alarms = [];
  const consoleLines = [];
  const idleListeners = [];
  const offscreenCreations = [];
  const tabMessages = [];
  const optionsOnCreate = options.onOffscreenCreate;
  let offscreenExists = false;
  let idleState = options.idleState || 'active';
  let badgeText = '';

  function resolveKeys(keys) {
    if (keys === null || keys === undefined) return [...storageData.keys()];
    if (Array.isArray(keys)) return keys;
    if (typeof keys === 'string') return [keys];
    return Object.keys(keys);
  }

  const chrome = {
    runtime: {
      id: 'vaxlink-test',
      lastError: null,
      onInstalled: { addListener: (fn) => installListeners.push(fn) },
      onStartup: { addListener: (fn) => startupListeners.push(fn) },
      onMessage: { addListener: (fn) => messageListeners.push(fn) },
      getURL: (p) => `chrome-extension://vaxlink-test/${p}`,
      sendMessage:
        options.runtimeSendMessage ||
        ((_message, callback) =>
          queueMicrotask(() => callback?.({ success: true }))),
      getManifest: () => ({
        version: options.manifestVersion || '1.1.5',
        version_name: '1.2.0-alpha',
        name: options.manifestName || 'VaxLink Alpha'
      }),
      async getContexts() {
        return offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : [];
      }
    },
    offscreen: {
      async createDocument(options) {
        offscreenCreations.push(options);
        offscreenExists = true;
        optionsOnCreate?.();
      },
      async closeDocument() {
        offscreenExists = false;
      }
    },
    permissions: {
      async contains() {
        return options.panoramaAccess !== false;
      },
      onAdded: { addListener() {} },
      onRemoved: { addListener() {} }
    },
    idle: {
      queryState(_intervalSeconds, callback) {
        queueMicrotask(() => {
          if (options.idleError)
            chrome.runtime.lastError = { message: options.idleError };
          try {
            callback(idleState);
          } finally {
            chrome.runtime.lastError = null;
          }
        });
      },
      onStateChanged: { addListener: (fn) => idleListeners.push(fn) }
    },
    windows: {
      async getLastFocused() {
        return {
          focused: options.windowFocused !== false,
          tabs: options.tabs || []
        };
      },
      onFocusChanged: { addListener: (fn) => windowFocusListeners.push(fn) },
      ...options.windows
    },
    tabs: {
      create: options.createTab,
      onActivated: { addListener: (fn) => tabActivatedListeners.push(fn) },
      onAttached: { addListener() {} },
      onCreated: { addListener() {} },
      onDetached: { addListener() {} },
      onRemoved: { addListener: (fn) => tabRemovedListeners.push(fn) },
      onReplaced: { addListener() {} },
      onUpdated: { addListener() {} },
      async get(tabId) {
        const tab = options.tabs?.find(({ id }) => id === tabId);
        if (!tab) throw new Error('Tab not found');
        return tab;
      },
      query(queryInfo, callback) {
        let tabs = Array.isArray(options.tabs) ? options.tabs : [];
        if (queryInfo?.active) tabs = tabs.filter((tab) => tab.active === true);
        if (queryInfo?.currentWindow)
          tabs = tabs.filter((tab) => tab.currentWindow !== false);
        if (!callback) return Promise.resolve(tabs);
        queueMicrotask(() => callback(tabs));
      },
      sendMessage(tabId, message, sendOptions, callback) {
        tabMessages.push({ tabId, message, options: sendOptions });
        const response = options.tabResponse || {
          success: false,
          error: 'No content tab in clinic-sim harness'
        };
        const reply =
          message.action === 'getPanoramaIntegration' && response.contextToken
            ? {
                ready: true,
                formContext: { kind: 'provider_single', ready: true },
                buildAtLoad: {
                  name: chrome.runtime.getManifest().name,
                  version: chrome.runtime.getManifest().version,
                  versionName: chrome.runtime.getManifest().version_name,
                  fingerprint: options.buildId || null
                },
                ...response
              }
            : response;
        if (options.delayTabMessage?.(tabId, message, () => callback(reply)))
          return;
        queueMicrotask(() => callback(reply));
      },
      ...options.tabsApi
    },
    alarms: {
      create: (name, info) => alarms.push({ name, info }),
      onAlarm: { addListener() {} }
    },
    action: {
      setIcon() {},
      setBadgeText: ({ text }) => {
        badgeText = text;
      },
      setBadgeBackgroundColor() {}
    },
    storage: {
      session: {
        async get(key) {
          await options.beforeSessionGet?.(key);
          const keys = Array.isArray(key) ? key : [key];
          return Object.fromEntries(
            keys
              .filter((name) => sessionData.has(name))
              .map((name) => [name, structuredClone(sessionData.get(name))])
          );
        },
        async set(values) {
          await options.beforeSessionSet?.(values);
          for (const [key, value] of Object.entries(values))
            sessionData.set(key, structuredClone(value));
        },
        async remove(key) {
          await options.beforeSessionRemove?.(key);
          sessionData.delete(key);
        }
      },
      onChanged: { addListener: (fn) => changedListeners.push(fn) },
      local: {
        async remove(keys) {
          const changes = {};
          for (const key of resolveKeys(keys)) {
            if (storageData.has(key))
              changes[key] = { oldValue: storageData.get(key) };
            storageData.delete(key);
          }
          for (const fn of changedListeners) fn(changes, 'local');
        },
        async clear() {
          await options.beforeStorageClear?.();
          storageData.clear();
        },
        get(keys, callback) {
          const result = {};
          for (const key of resolveKeys(keys)) {
            if (storageData.has(key)) result[key] = storageData.get(key);
          }
          if (keys && typeof keys === 'object' && !Array.isArray(keys)) {
            for (const [key, fallback] of Object.entries(keys)) {
              if (!(key in result)) result[key] = fallback;
            }
          }
          if (options.delayStorageGet?.(keys, () => callback(result))) return;
          queueMicrotask(() => callback(result));
        },
        set(values, callback) {
          if (
            options.delayStorageSet?.(values, () =>
              chrome.storage.local.set(values, callback)
            )
          )
            return;
          if (options.failStorageSet?.(values)) {
            queueMicrotask(() => {
              chrome.runtime.lastError = { message: 'storage write failed' };
              try {
                if (callback) callback();
              } finally {
                chrome.runtime.lastError = null;
              }
            });
            return;
          }
          const changes = {};
          for (const [key, value] of Object.entries(values)) {
            changes[key] = { oldValue: storageData.get(key), newValue: value };
            storageData.set(key, value);
          }
          queueMicrotask(() => {
            for (const fn of changedListeners) fn(changes, 'local');
            if (callback) callback();
          });
        }
      }
    }
  };

  const sandbox = {
    chrome,
    indexedDB: {
      deleteDatabase(name) {
        const request = {};
        queueMicrotask(() => {
          options.indexedDatabases?.delete(name);
          request.onsuccess();
        });
        return request;
      }
    },
    console: {
      log: (...args) => consoleLines.push(['log', ...args]),
      warn: (...args) => consoleLines.push(['warn', ...args]),
      error: (...args) => consoleLines.push(['error', ...args])
    },
    async fetch(url, init) {
      if (url === 'chrome-extension://vaxlink-test/' + OVERLAY_PATH) {
        const overlay = options.catalogueOverlay;
        return {
          ok: overlay !== null,
          json: async () =>
            overlay === undefined ? loadTestCatalogueOverlay() : overlay
        };
      }
      if (options.fetch) return options.fetch(url, init);
      throw new Error('network disabled in clinic-sim tests');
    },
    crypto: globalThis.crypto,
    TextEncoder,
    performance,
    URL,
    AbortController,
    setTimeout: options.setTimeout || setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask
  };

  vm.createContext(sandbox);
  sandbox.importScripts = (...scriptPaths) => {
    for (const scriptPath of scriptPaths) {
      const resolvedPath = path.resolve(
        BACKGROUND_DIR,
        String(scriptPath || '')
      );
      vm.runInContext(readFileSync(resolvedPath, 'utf8'), sandbox, {
        filename: path.basename(resolvedPath)
      });
      if (scriptPath === 'build-info.js' && options.buildId)
        sandbox.VAXLINK_BUILD_ID = options.buildId;
    }
  };
  vm.runInContext(readFileSync(BACKGROUND_PATH, 'utf8'), sandbox, {
    filename: 'background.js'
  });

  function sendMessage(request, sender = { id: 'clinic-sim' }) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const sendResponse = (response) => {
        if (settled) return;
        settled = true;
        resolve(response);
      };
      let isAsync = false;
      for (const listener of messageListeners) {
        if (listener(request, sender, sendResponse) === true) {
          isAsync = true;
        }
      }
      if (!isAsync && !settled) {
        settled = true;
        resolve(undefined);
      }
      setTimeout(() => {
        if (!settled)
          reject(
            new Error(`sendResponse never called for action ${request?.action}`)
          );
      }, 15000).unref();
    });
  }

  function createPopupChrome(dispatch = (_request, send) => send()) {
    return {
      runtime: {
        get lastError() {
          return chrome.runtime.lastError;
        },
        getManifest: chrome.runtime.getManifest,
        onMessage: { addListener() {} },
        sendMessage(request, callback) {
          dispatch(
            request,
            () => void sendMessage(request, popupSender).then(callback)
          );
        }
      },
      storage: {
        local: chrome.storage.local,
        // The popup can hold a stale snapshot until the test delivers an update.
        onChanged: { addListener() {} }
      }
    };
  }

  return {
    context: sandbox,
    sendMessage,
    context: sandbox,
    createPopupChrome,
    captureScannerScan(scan) {
      return sendMessage(
        { action: 'scannerScanCaptured', scan },
        {
          id: 'vaxlink-test',
          url: 'chrome-extension://vaxlink-test/scanner-daemon.html'
        }
      );
    },
    appendQueueRecord(storageKey, record) {
      return sendMessage(
        { action: 'appendQueueRecord', storageKey, record },
        popupSender
      );
    },
    startup: () => startupListeners.forEach((fn) => fn()),
    install: (details) => installListeners.forEach((fn) => fn(details)),
    removeTab: (id) => tabRemovedListeners.forEach((fn) => fn(id)),
    activateTab: (tabId, windowId) => {
      for (const tab of options.tabs || []) tab.active = tab.id === tabId;
      for (const listener of tabActivatedListeners)
        listener({ tabId, windowId });
    },
    storageData,
    alarms,
    consoleLines,
    offscreenCreations,
    tabMessages,
    getBadgeText: () => badgeText,
    setIdleState(nextState) {
      idleState = nextState;
      for (const listener of idleListeners) listener(nextState);
    }
  };
}
