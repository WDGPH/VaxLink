import assert from 'node:assert/strict';
import test from 'node:test';
import { createContentHarness } from './helpers/clinic-sim.js';

const { context } = createContentHarness();

const resolvedProductFixture = {
  nvc_product_status: 'resolved',
  nvc_product_source: 'gtin',
  nvc_lot_status: 'missing',
  nvc_concept_code: '123456789',
  tradename: 'Test Product',
  lot: 'TEST'
};

test('hepatitis Agent classification uses the generic ID or explicit formulation', () => {
  for (const [evidence, agent] of [
    [
      {
        tradename: 'VAQTA',
        strength: '50',
        nvc_generic_code: '19371000087102'
      },
      'HA'
    ],
    [
      { tradename: 'VAQTA', strength: '50', nvc_generic_code: '9811000087103' },
      'HA-pediatric'
    ],
    [
      {
        tradename: 'RECOMBIVAX HB',
        strength: '10',
        nvc_generic_code: '8771000087109'
      },
      'HB'
    ],
    [
      {
        tradename: 'RECOMBIVAX HB',
        strength: '10',
        nvc_generic_code: '9831000087108'
      },
      'HB-pediatric'
    ],
    [
      {
        tradename: 'RECOMBIVAX HB',
        strength: '40',
        nvc_generic_code: '8781000087106'
      },
      'HB-dialysis'
    ],
    [{ tradename: 'ENGERIX-B Pediatric' }, 'HB-pediatric'],
    [{ tradename: 'RECOMBIVAX-HB Pédiatrique' }, 'HB-pediatric'],
    [{ generic_name: 'hepatitis b recombinant pediatric' }, 'HB-pediatric'],
    [{ generic_name: '[HB] Hepatitis B regular strength vaccine' }, 'HB'],
    [{ tradename: 'ENGERIX-B Dialysis' }, 'HB-dialysis'],
    [{ generic_name: 'hepatitis b dialysis' }, 'HB-dialysis'],
    [{ tradename: 'HEPLISAV-B' }, 'HB'],
    [{ tradename: 'Twinrix Pediatric' }, 'HAHB-pediatric'],
    [
      {
        tradename: 'Twinrix',
        generic_name: 'Hepatitis A and B regular strength vaccine'
      },
      'HAHB'
    ],
    [{ tradename: 'VAQTA adult' }, 'HA'],
    [{ tradename: 'hepatitis B immune globulin' }, 'HBIg'],
    [
      {
        generic_name:
          'Haemophilus influenzae type b and hepatitis B pediatric vaccine'
      },
      'Hib-HB'
    ]
  ]) {
    const data = evidence.nvc_generic_code
      ? { ...resolvedProductFixture, ...evidence }
      : evidence;
    assert.deepEqual(Array.from(context.getMappedPanoramaAgents(data)), [
      agent
    ]);
    assert.deepEqual(Array.from(context.getPanoramaAgentCandidates(data)), [
      agent
    ]);
  }
});

test('unresolved presentations offer no Agent, including name, brand and DIN fallbacks', () => {
  for (const data of [
    { din: '02229702' },
    { din: '02243676' },
    { tradename: 'Engerix-B' },
    { tradename: 'Engerix-B 10 syringes' },
    { tradename: 'Engerix-B 20 syringes' },
    { tradename: 'RECOMBIVAX HB' },
    { tradename: 'RECOMBIVAX HB 5 syringes' },
    { tradename: 'RECOMBIVAX HB 0.5 mL' },
    { tradename: 'RECOMBIVAX HB 10 mcg/mL' },
    { tradename: 'RECOMBIVAX HB', strength: '10, 5' },
    { tradename: 'RECOMBIVAX HB', strength: '10' },
    { tradename: 'VAQTA', strength: '50' },
    { tradename: 'HAVRIX' },
    { tradename: 'AVAXIM' },
    { tradename: 'Twinrix' },
    { disease: 'hepatitis A and hepatitis B' },
    { generic_name: '[HB] Hepatitis B vaccine' },
    { generic_name: '[HA] Hepatitis A vaccine' },
    { tradename: 'Engerix-B adult', generic_name: 'Hepatitis B pediatric' }
  ]) {
    const label = JSON.stringify(data);
    assert.equal(context.getAuthoritativePanoramaAgent(data), null, label);
    assert.equal(context.getMappedPanoramaAgents(data).length, 0, label);
    assert.equal(context.getPanoramaAgentCandidates(data).length, 0, label);
    assert.equal(context.getPanoramaTradeCandidates(data).length, 0, label);
    assert.equal(
      context.queueRecordMatchesPanoramaAgentText(data, 'HB'),
      false,
      label
    );
  }
});

const combinations = [
  [
    {
      tradename: 'Twinrix Junior',
      generic_name: 'Hepatitis A and B pediatric',
      antigen: 'Hepatitis A, hepatitis B'
    },
    'HAHB-pediatric',
    ['Hepatitis A [HA-pediatric]', 'Hepatitis B [HB-pediatric]']
  ],
  [
    {
      tradename: 'INFANRIX hexa',
      generic_name:
        'Diphtheria, tetanus, acellular pertussis, hepatitis B, inactivated poliomyelitis and Haemophilus influenzae type b pediatric vaccine'
    },
    'DTaP-HB-IPV-Hib',
    [
      'Diphtheria, tetanus and pertussis [DTaP]',
      'Hepatitis B [HB]',
      'Haemophilus and hepatitis B [Hib-HB]'
    ]
  ],
  [
    {
      generic_name:
        'Haemophilus influenzae type b and hepatitis B pediatric vaccine'
    },
    'Hib-HB',
    ['Hepatitis B [HB-pediatric]']
  ]
];

function agentControls(texts) {
  const events = [];
  const options = [
    { value: '', text: 'Select One' },
    ...texts.map((text, index) => ({
      value: String(index + 1),
      text
    }))
  ];
  const select = {
    tagName: 'SELECT',
    options,
    value: '',
    get selectedIndex() {
      return this.options.findIndex(({ value }) => value === this.value);
    },
    focus() {},
    blur() {},
    dispatchEvent({ type }) {
      events.push(type);
    }
  };
  const { context } = createContentHarness({ Event });
  context.getPanoramaDetailAgentFields = () => [select];
  context.getPanoramaMultipleGridAgentField = () => select;
  context.isPrimeFacesAjaxBusy = () => false;
  context.fillPanoramaMultipleGridDate1 = () =>
    assert.fail('unexpected grid Date write');
  return { context, select, events };
}

test('Single and Multiple decline a component Agent when the combination Agent is absent', () => {
  for (const [data, expected, alternatives] of combinations) {
    const { context, select, events } = agentControls(alternatives);
    assert.deepEqual(Array.from(context.getPanoramaAgentCandidates(data)), [
      expected
    ]);
    assert.equal(context.tryFillPanoramaAgent(data), false);
    assert.equal(context.fillPanoramaMultipleGridRow(0, data), false);
    assert.deepEqual(events, []);
    select.value = '1';
    assert.equal(context.panoramaDetailAgentMatches(data), false);
    assert.equal(context.readPanoramaVaccineMatch(data).product, false);
    assert.equal(context.fillPanoramaMultipleGridRow(0, data), false);
    assert.deepEqual(events, []);
  }
});

test('both workflows select the unique exact Agent before accepting the selection', () => {
  for (const [data, expected, alternatives] of combinations) {
    for (const fill of [
      (context) => context.tryFillPanoramaAgent(data),
      (context) => context.fillPanoramaMultipleGridAgent(0, data)
    ]) {
      const { context, select, events } = agentControls([
        ...alternatives,
        `Combination [${expected}]`
      ]);
      assert.equal(fill(context), true);
      assert.equal(select.value, String(alternatives.length + 1));
      assert.equal(context.panoramaDetailAgentMatches(data), true);
      assert.deepEqual(events, ['input', 'change']);
    }
  }
});

test('a display fallback equal to the scanned lot is never an Agent candidate', () => {
  for (const nvc_product_status of ['unavailable', 'unidentified']) {
    const data = { name: 'HB', lot: 'HB', nvc_product_status };
    assert.equal(context.getPanoramaAgentCandidates(data).length, 0);
    assert.equal(context.getPanoramaTradeCandidates(data).length, 0);
  }
});

test('an incompatible pre-selected Agent cannot promote unresolved hepatitis evidence', () => {
  const data = { tradename: 'VAQTA', lot: 'A123', din: '02229702' };
  const { context, select, events } = agentControls(['Hepatitis A [HA]']);
  select.value = '1';
  assert.equal(context.panoramaDetailAgentMatches(data), false);
  assert.equal(context.fillPanoramaMultipleGridRow(0, data), false);
  assert.deepEqual(events, []);
});
