import { createContentHarness } from './clinic-sim.js';

export const id =
  'recordImmsForm:immsDetailssection_LotInfo:lotNumberSelect:selectOneMenu';
export const shown = () => ({ width: 100, height: 20 });

export function fixture(browserWindow) {
  const state = {
    controls: [],
    funding: [],
    trade: [],
    nodes: new Map(),
    extraPanels: [],
    step: 'first'
  };
  const form = {
    isConnected: true,
    querySelectorAll(selector) {
      if (selector.includes('LotInfo:lotNumberSelect:')) return state.controls;
      if (selector.includes('createImms_tradenameinput:')) return state.trade;
      if (selector.includes('fundedRadio:selectOneRadio')) return state.funding;
      return [];
    },
    contains: (node) => node?.form === form
  };
  class FormEvent {
    constructor(type) {
      this.type = type;
    }
  }
  const {
    context,
    windowListeners,
    documentListeners,
    storageListeners,
    messageListeners
  } = createContentHarness({
    window: browserWindow,
    MouseEvent: FormEvent,
    Event: FormEvent,
    getComputedStyle: () => ({ visibility: 'visible' })
  });
  context.window.confirm = () => true;
  Object.assign(context, {
    getPanoramaAutofillForm: () => form,
    getPanoramaFormContext: () => ({ kind: 'provider_single' }),
    getPanoramaMultiStepIndicatorKey: () => state.step
  });
  context.document.getElementById = (id) => state.nodes.get(id);
  context.document.querySelectorAll = (selector) =>
    selector.includes('_panel')
      ? [...state.nodes.values(), ...state.extraPanels].filter((node) =>
          node.id.endsWith('_panel')
        )
      : [];
  const label = {
    id: `${id}_label`,
    form,
    textContent: 'Select',
    getBoundingClientRect: shown
  };
  state.nodes.set(label.id, label);
  const run = (lot, options) => {
    const owner = context.beginPanoramaAutofill({ lot });
    return context.runPanoramaAutofill(owner, () =>
      context.tryFillPanoramaLot(lot, options)
    );
  };
  const root = {
    id,
    form,
    contains: (node) => state.controls.includes(node),
    querySelector: () => null,
    querySelectorAll: (selector) => (selector.includes('_label') ? [label] : [])
  };

  function select(text, value = '') {
    const options = [
      { text: 'Select', value: '' },
      { text, value: 'lot-option' }
    ];
    let index;
    return {
      id: `${id}_input`,
      tagName: 'SELECT',
      isConnected: true,
      options,
      get value() {
        return index === undefined ? value : options[index]?.value || '';
      },
      set value(next) {
        value = next;
        index = undefined;
      },
      get selectedIndex() {
        return index ?? options.findIndex((option) => option.value === value);
      },
      set selectedIndex(next) {
        index = next;
      },
      focus() {},
      blur() {},
      dispatchEvent() {}
    };
  }

  function panel(panelId, text) {
    const item = {
      isConnected: true,
      textContent: text,
      clicks: 0,
      getAttribute: () => null,
      getBoundingClientRect: shown,
      classList: { contains: () => false },
      dispatchEvent() {},
      click() {
        this.clicks++;
      }
    };
    state.nodes.set(panelId, {
      id: panelId,
      isConnected: true,
      contains: (el) => el === item,
      getBoundingClientRect: shown,
      querySelectorAll: () => [item]
    });
    return item;
  }
  return {
    context,
    state,
    select,
    run,
    panel,
    label,
    root,
    windowListeners,
    documentListeners,
    messageListeners,
    storageListeners
  };
}
