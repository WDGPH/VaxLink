import assert from 'node:assert/strict';
import test from 'node:test';
import { createContentHarness } from './helpers/clinic-sim.js';

const prefix =
  'recordImmsForm:immsDetails_dataTable:immsDetails_Factory:immsDetailssection_';
const reasonWidget = 'reasonForImmunizationSelect:iTermSelectOneMenu';
const consentWidget = 'consentReadinessReasonSelect:iTermSelectOneMenu';
const size = { width: 40, height: 20 };

function detailFields() {
  const changes = [];
  const option = (value, text) => ({ value, text });
  const select = (widget, options) => ({
    id: `${prefix}${widget}_input`,
    tagName: 'SELECT',
    value: '',
    options: [option('', ''), ...options],
    focus() {},
    blur() {},
    dispatchEvent(event) {
      if (event.type === 'change') changes.push(this.value);
    }
  });
  const reason = select(reasonWidget, [
    option('1327349', 'Routine'),
    option('1328452', 'Travel')
  ]);
  const consent = select(consentWidget, [
    option('1328318', 'Consent obtained')
  ]);
  consent.disabled = true;

  let panelOpen = false;
  const panel = {
    id: `${prefix}${consentWidget}_panel`,
    getBoundingClientRect: () => (panelOpen ? size : { width: 0, height: 0 }),
    querySelectorAll: () => [
      {
        textContent: 'Consent obtained',
        getAttribute: () => null,
        getBoundingClientRect: () => size,
        classList: { contains: () => false },
        click() {
          consent.value = '1328318';
          changes.push(consent.value);
          panelOpen = false;
        }
      }
    ]
  };
  const trigger = {
    getBoundingClientRect: () => size,
    click() {
      panelOpen = true;
    }
  };
  consent.closest = (selector) =>
    selector === '.ui-selectonemenu' ? { querySelector: () => trigger } : null;

  const selectors = new Map([
    [`select[id*="${reasonWidget}_input"]`, reason],
    [`select[id*="${consentWidget}_input"]`, consent],
    [`[id$="${consentWidget}_panel"]`, panel]
  ]);
  const reasonLabel = {
    setAttribute(name, value) {
      this[name] = value;
    }
  };
  const form = {
    querySelectorAll(selector) {
      return selectors.has(selector) ? [selectors.get(selector)] : [];
    },
    getElementById(id) {
      return id === `${prefix}${reasonWidget}_label` ? reasonLabel : null;
    }
  };
  const clock = { now: 1000 };
  const { context } = createContentHarness({
    Event,
    document: form,
    performance: { now: () => clock.now }
  });
  return {
    context,
    owner: { form },
    clock,
    reason,
    reasonLabel,
    consent,
    changes
  };
}

test('reason fills the Routine default or the supplied choice on an empty chart field', () => {
  const { context, reason, reasonLabel, changes } = detailFields();
  context.fillPanoramaReasonForImmunization({});
  assert.equal(reason.value, '1327349');
  assert.equal(reasonLabel.textContent, 'Routine');

  reason.value = '';
  context.fillPanoramaReasonForImmunization({
    reason_for_immunization: ' Travel '
  });
  assert.equal(reason.value, '1328452');
  assert.equal(reasonLabel.textContent, 'Travel');
  context.fillPanoramaReasonForImmunization({});
  assert.deepEqual(changes, ['1327349', '1328452']);
});

test('reason leaves an ambiguous Routine option unset', () => {
  const { context, reason, changes } = detailFields();
  reason.options.push({ value: '999999', text: 'Routine' });
  context.fillPanoramaReasonForImmunization({});
  assert.equal(reason.value, '');
  assert.deepEqual(changes, []);
});

test('consent waits for the select to enable and uses the visible Panorama menu', () => {
  const { context, owner, clock, consent, changes } = detailFields();
  const fill = () =>
    context.fillPanoramaConsentReason({ _vaxlinkOwner: owner });
  fill();
  assert.equal(consent.value, '');

  consent.disabled = false;
  fill();
  assert.equal(consent.value, '1328318');

  // The chart can clear consent while refreshing the other fields.
  consent.value = '';
  clock.now += 110;
  fill();
  assert.equal(consent.value, '');
  clock.now += 700;
  fill();
  assert.equal(consent.value, '1328318');
  assert.deepEqual(changes, ['1328318', '1328318']);
});

test('consent does not apply its default when the request specifies a different value', () => {
  const { context, owner, consent, changes } = detailFields();
  consent.disabled = false;
  context.fillPanoramaConsentReason({
    consent_reason: 'Consent refused',
    _vaxlinkOwner: owner
  });
  assert.equal(consent.value, '');
  assert.deepEqual(changes, []);
});
