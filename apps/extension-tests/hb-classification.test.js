import assert from 'node:assert/strict';
import test from 'node:test';
import { createContentHarness } from './helpers/clinic-sim.js';

const { context } = createContentHarness();

for (const [name, vaccine, expected] of [
  [
    'Engerix pediatric label',
    { tradename: 'ENGERIX-B Pediatric' },
    ['HB-pediatric']
  ],
  [
    'Recombivax pediatric label',
    { tradename: 'recombivax pediatric' },
    ['HB-pediatric']
  ],
  [
    'pediatric generic name',
    { generic_name: 'hepatitis b recombinant pediatric' },
    ['HB-pediatric']
  ],
  [
    'pediatric disease field with an adult brand label',
    { tradename: 'RECOMBIVAX HB', disease: 'hepatitis b pediatric' },
    ['HB-pediatric']
  ],
  [
    'Recombivax 5 mcg',
    { tradename: 'RECOMBIVAX HB', strength: '5' },
    ['HB-pediatric']
  ],
  [
    'Engerix 10 mcg',
    { tradename: 'Engerix B', strength: '10' },
    ['HB-pediatric']
  ],
  ['Engerix 20 mcg', { tradename: 'Engerix B', strength: '20' }, ['HB']],
  ['Recombivax 10 mcg', { tradename: 'Recombivax', strength: '10' }, ['HB']],
  [
    'generic vaccine at 5 mcg',
    { disease: 'hepatitis b', strength: '5 mcg' },
    ['HB-pediatric']
  ],
  [
    'strength in the label',
    { tradename: 'RECOMBIVAX HB 5 MCG/0.5 ML' },
    ['HB-pediatric']
  ],
  [
    'strength with a French label',
    { tradename: 'RECOMBIVAX-HB Pédiatrique', strength: '5 mcg' },
    ['HB-pediatric']
  ],
  ['adult-only Heplisav', { tradename: 'HEPLISAV-B' }, ['HB']],
  [
    'dialysis brand label',
    { tradename: 'ENGERIX-B Dialysis' },
    ['HB-dialysis']
  ],
  [
    'generic dialysis label',
    { generic_name: 'hepatitis b dialysis' },
    ['HB-dialysis']
  ],
  [
    'unspecified formulation',
    { disease: 'hepatitis b' },
    ['HB', 'HB-unspecified']
  ],
  ['hepatitis A', { tradename: 'HAVRIX' }, ['HA']],
  [
    'pediatric hepatitis A and B',
    { tradename: 'Twinrix Pediatric' },
    ['HAHB-pediatric']
  ],
  [
    'adult hepatitis A and B',
    { tradename: 'Twinrix', disease: 'hepatitis a hepatitis b' },
    ['HAHB']
  ],
  ['missing vaccine information', null, []]
]) {
  test(`Panorama classifies ${name}`, () => {
    assert.deepEqual(
      Array.from(context.getMappedPanoramaAgents(vaccine)),
      expected
    );
  });
}

test('Panorama offers the Hib-HB agent for a combination product', () => {
  const agents = context.getMappedPanoramaAgents({
    tradename: 'haemophilus influenzae type b hepatitis b'
  });
  assert.ok(agents.includes('Hib-HB'));
  assert.ok(!agents.includes('HB-pediatric'));
});
