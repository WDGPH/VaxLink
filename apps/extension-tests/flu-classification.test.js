import assert from 'node:assert/strict';
import test from 'node:test';
import { createContentHarness } from './helpers/clinic-sim.js';

const { context } = createContentHarness();

for (const [tradename, generic_name, antigen, expected] of [
  [
    'FLUZONE Quadrivalent',
    'Influenza quadrivalent vaccine',
    'Influenza A virus subtype H1N1 antigen, Influenza virus antigen',
    'Inf (QIV)'
  ],
  [
    'FLUZONE High-Dose Quadrivalent',
    'Influenza quadrivalent vaccine',
    'Influenza A virus subtype H1N1 antigen, Influenza virus antigen',
    'Inf High Dose (QIV)'
  ],
  [
    'Pandemic H1N1 Vaccine',
    'Influenza A subtype H1N1 vaccine',
    'Influenza A virus subtype H1N1 antigen',
    'H1N1'
  ],
  [
    'AREPANRIX H5N1',
    'Influenza A subtype H5N1 vaccine',
    'Influenza A virus subtype H5N1 antigen',
    'H5N1'
  ]
]) {
  test(`Panorama maps ${tradename} to ${expected}`, () => {
    const { mapped: agents } = context.panoramaAgentChoices({
      tradename: `[Inf] ${tradename}`,
      generic_name: `[Inf] ${generic_name}`,
      disease: 'Influenza',
      antigen
    });
    assert.deepEqual(Array.from(agents), [expected]);
  });
}
