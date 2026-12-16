import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInputData } from '../extension/popup-parser.js';
import {
  createBackgroundHarness,
  createContentHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const adult = { code: '6951000087100', display: 'RECOMBIVAX HB 10 mcg/mL' };
const pediatric = {
  code: '6931000087109',
  display: 'RECOMBIVAX HB Pediatric 5 mcg/0.5 mL'
};

const bundle = makeTestNvcBundle();
const tradenames = bundle.entry[0].resource.compose.include[0];
const lots = bundle.entry[1].resource;
lots.version = '1.140';
const link = lots.concept[0].extension[0].url;
tradenames.concept = [pediatric, adult].map((concept) => ({
  ...concept,
  extension: [
    {
      url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
      valueCodeableConcept: {
        coding: [
          {
            code: concept === adult ? '8771000087109' : '9831000087108',
            display:
              concept === adult
                ? 'Hepatitis B regular strength vaccine'
                : 'Hepatitis B pediatric strength vaccine'
          }
        ]
      }
    },
    {
      url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-din',
      valueCodeableConcept: {
        coding: [
          {
            system: 'http://hl7.org/fhir/NamingSystem/ca-hc-din',
            code: '02243676'
          }
        ]
      }
    }
  ]
}));
lots.concept = [
  ['Y020519', 'Y020519_[3725]'],
  ['Y016312', 'Y016312_[3672]'],
  ['Y-020-519', 'Y-020-519'],
  ['Y020519A', 'Y020519A']
].map(([lot, code]) => ({
  code,
  property: [
    { code: 'lotNumber', valueString: lot },
    {
      code: 'drugIdentificationNumber',
      valueCoding: {
        system: 'http://hl7.org/fhir/NamingSystem/ca-hc-din',
        code: '02243676'
      }
    }
  ],
  extension: [pediatric, adult].map(({ code }) => ({
    url: link,
    valueCodeableConcept: {
      coding: [{ system: 'http://snomed.info/sct/20611000087101', code }]
    }
  }))
}));

const background = createBackgroundHarness(bundle);
const { context } = createContentHarness();

for (const [name, input, expectedName, expectedOverride, expectedAgent] of [
  [
    'Y020519 scan without GTIN',
    parseInputData('1727072910Y020519'),
    adult.display,
    'lot',
    'HB'
  ],
  ['lowercase Y016312', { lot: 'y016312' }, adult.display, 'lot', 'HB'],
  ['punctuated Y020519', { lot: 'Y-020-519' }, null],
  [
    'GTIN on a different lot with a similar number',
    { lot: 'Y020519A', gtin: '00067055046339' },
    adult.display,
    'gtin',
    'HB'
  ],
  [
    'GTIN on a lot with its own override',
    { lot: 'Y016312', gtin: '00067055046339' },
    adult.display,
    'gtin',
    'HB'
  ],
  [
    'a similar lot number and shortened GTIN',
    { lot: 'Y020519A', gtin: '0067055046339' },
    null
  ]
]) {
  test(`NVC lookup selects the right formulation for ${name}`, async () => {
    const info = await background.sendMessage({
      action: 'lookupVaccineInfo',
      lot: input.lot,
      gtin: input.gtin
    });
    assert.equal(info.tradename, expectedName);
    assert.equal(info.nvc_override, expectedOverride);
    assert.equal(
      info.nvc_product_status,
      expectedAgent ? 'resolved' : 'ambiguous'
    );
    if (expectedAgent) {
      assert.deepEqual(
        Array.from(
          context.panoramaAgentChoices({ ...info, lot: input.lot }).mapped
        ),
        [expectedAgent]
      );
    }
  });
}
