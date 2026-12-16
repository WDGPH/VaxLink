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

test('only known string codes for a single formulation map directly', () => {
  const { directAgent, decide } = context.VaxLinkPanoramaAgentMapping;
  assert.equal(decide({ nvc_generic_code: '871831003' }).agent, 'MMR');
  for (const code of [871831003, 'constructor', '7691000087100'])
    assert.equal(directAgent(code), undefined);
  assert.equal(
    context.panoramaAgentChoices({
      ...resolvedProductFixture,
      nvc_generic_code: '871831003',
      nvc_lot_status: 'conflict'
    }).agent,
    null
  );
});

test('ordered Agent rules contain unique normalized terms within each condition', () => {
  const { normalizeForMatch } = context.VaxLinkPanoramaAgentMapping;
  for (const rule of context.VAXLINK_PANORAMA_AGENT_RULES) {
    for (const clause of rule.clauses) {
      for (const [key, terms] of Object.entries(clause)) {
        assert.ok(['any', 'all', 'notAny'].includes(key), key);
        assert.equal(new Set(terms).size, terms.length);
        for (const term of terms)
          assert.ok(term && term === normalizeForMatch(term), term);
      }
    }
  }
});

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
    const { mapped, candidates } = context.panoramaAgentChoices(data);
    assert.deepEqual([...mapped], [agent]);
    assert.deepEqual([...candidates], [agent]);
  }
});

test('unresolved presentations offer no Agent, including name, brand and DIN fallbacks', () => {
  for (const data of [
    { din: '02229702' },
    { din: '02243676' },
    { din: '01234567' },
    { din: '02229702', name: 'Priorix', lot: '1234' },
    { drug_code: '01234567' },
    { name: '01234567' },
    { name: 'DIN: 01234567' },
    { din: '02229702', name: '02229702' },
    { drug_code: '02243676', name: 'HEPLISAV-B', lot: 'HEPLISAV-B' },
    { din: '02229702', name: 'VAQTA adult', lot: 'VAQTA adult' },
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
    const { agent, mapped, candidates } = context.panoramaAgentChoices(data);
    assert.equal(agent, null, label);
    assert.equal(mapped.length, 0, label);
    assert.equal(candidates.length, 0, label);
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
    assert.equal(context.fillPanoramaMultipleGridAgent(0, data), false);
    assert.deepEqual(events, []);
    select.value = '1';
    assert.equal(context.panoramaDetailAgentMatches(data), false);
    assert.equal(context.readPanoramaVaccineMatch(data).product, false);
    assert.equal(context.fillPanoramaMultipleGridAgent(0, data), false);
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
  }
});

test('trivalent injection codes identify the Agent only when the route is missing or agrees', () => {
  for (const nvc_concept_code of [
    '19291000087108',
    '7621000087103',
    '7581000087103',
    '7591000087101'
  ]) {
    const product = {
      ...resolvedProductFixture,
      nvc_generic_code: '7691000087100',
      nvc_concept_code
    };
    for (const [extra, expected] of [
      [{}, 'Inf (TIV)'],
      [{ route: 'Intramuscular: IM' }, 'Inf (TIV)'],
      [{ route: 'Intranasal: IN' }, null],
      [{ route: 'Oral: PO' }, null],
      [{ tradename: 'FluMist' }, null],
      [{ nvc_generic_code: 'unknown' }, null]
    ])
      assert.equal(
        context.panoramaAgentChoices({ ...product, ...extra }).agent,
        expected
      );
  }
});

test('product-only identification requires one supported exact Agent', () => {
  for (const [data, expected] of [
    [
      {
        tradename: 'GamaSTAN S/D',
        generic_name: '[Ig] Immunoglobulin',
        disease: 'Measles, Varicella, Hepatitis A, Rubella',
        nvc_generic_code: '333711001'
      },
      'Ig'
    ],
    [
      { tradename: 'NIMENRIX', nvc_generic_code: '7121000087107' },
      'Men-C-ACYW-135'
    ],
    [
      {
        tradename: 'PRIORIX-TETRA',
        generic_name: '[MMR-Var] Measles, mumps, rubella and varicella vaccine',
        nvc_generic_code: '871908002'
      },
      'MMR-Var'
    ],
    [
      {
        generic_name:
          '[JE] Whole inactivated Japanese encephalitis virus antigen',
        nvc_generic_code: '871725009'
      },
      'JE'
    ],
    [
      {
        generic_name: '[Hib] Haemophilus influenzae type b vaccine',
        nvc_generic_code: '871764007'
      },
      'Hib'
    ],
    [
      { tradename: 'FLUMIST QUADRIVALENT', nvc_generic_code: '871768005' },
      'LAIV'
    ],
    [{ tradename: 'FluMist', nvc_generic_code: '7691000087100' }, 'LAIV'],
    [
      {
        tradename: 'Fluzone Trivalent',
        route: 'Intramuscular: IM',
        nvc_generic_code: '7691000087100'
      },
      'Inf (TIV)'
    ],
    [
      { nvc_generic_code: '7691000087100', route: 'Intranasal, intramuscular' },
      null
    ],
    [
      {
        nvc_generic_code: '7691000087100',
        generic_name: '[Inf] Influenza trivalent vaccine'
      },
      null
    ],
    [{ nvc_generic_code: '33381000087107' }, 'Inf High Dose (QIV)'],
    [{ nvc_generic_code: '21921000087108' }, 'Inf High Dose (TIV)'],
    [{ nvc_generic_code: '1119349007' }, 'COVID-19 mRNA'],
    [{ nvc_generic_code: '1162643001' }, 'COVID-19 recombinant spike protein'],
    [{ generic_name: '[COVID-19] COVID-19 vaccine' }, null],
    [
      {
        tradename: 'IXCHIQ',
        generic_name: '[Chik] Chikungunya vaccine',
        nvc_generic_code: '1345036005'
      },
      'Chik'
    ],
    [
      {
        tradename: 'IMVAMUNE',
        generic_name: '[Sma and SMV] Smallpox and monkeypox vaccine',
        nvc_generic_code: '232871000087103'
      },
      'Sma'
    ],
    [{ generic_name: '[Chik] Chikungunya vaccine' }, null],
    [
      {
        tradename: 'VAXCHORA',
        generic_name: '[Chol-O] Cholera live attenuated oral vaccine',
        nvc_generic_code: '1011000221100'
      },
      null
    ]
  ]) {
    assert.deepEqual(
      Array.from(
        context.getPanoramaAgentCandidates({
          ...resolvedProductFixture,
          ...data
        })
      ),
      expected ? [expected] : [],
      JSON.stringify(data)
    );
  }
});

test('exact Agent selection keeps parentheses and rejects nonunique option values', () => {
  const data = {
    nvc_product_status: 'resolved',
    nvc_product_source: 'gtin',
    nvc_lot_status: 'missing',
    nvc_concept_code: '21931000087105',
    nvc_generic_code: '21921000087108',
    tradename: 'FLUZONE High-Dose',
    lot: 'TEST'
  };
  const highDoseTiv = 'Influenza [Inf High Dose (TIV)]';
  const { context, select, events } = agentControls([
    'Influenza [Inf High Dose (QIV)]',
    'Influenza [Inf]',
    'Influenza [Inf (TIV)]',
    highDoseTiv
  ]);
  select.options[1].value = select.options[4].value;
  assert.equal(context.tryFillPanoramaAgent(data), false);
  assert.equal(context.fillPanoramaMultipleGridAgent(0, data), false);
  assert.deepEqual(events, []);
  select.value = '4';
  // Panorama can preselect the intended label by index even if the
  // submitted native value also belongs to a different Agent.
  Object.defineProperty(select, 'selectedIndex', { value: 4 });
  assert.equal(context.hasPanoramaAgentSelection(data), false);
  assert.equal(context.panoramaDetailAgentMatches(data), false);
  assert.equal(context.fillPanoramaMultipleGridAgent(0, data), false);
  assert.deepEqual(events, []);
  select.options[1].value = '1';
  select.value = '';
  assert.equal(context.tryFillPanoramaAgent(data), true);
  assert.equal(select.value, '4');
  assert.deepEqual(events, ['input', 'change']);
});

test('an incompatible pre-selected Agent cannot promote unresolved hepatitis evidence', () => {
  const data = { tradename: 'VAQTA', lot: 'A123', din: '02229702' };
  const { context, select, events } = agentControls(['Hepatitis A [HA]']);
  select.value = '1';
  assert.equal(context.panoramaDetailAgentMatches(data), false);
  assert.equal(context.fillPanoramaMultipleGridAgent(0, data), false);
  assert.deepEqual(events, []);
});

test('legacy input can still use an exact native Agent label', () => {
  const label = 'Staff-selected Agent';
  const { context, select } = agentControls([label]);
  const legacy = { tradename: label, lot: 'TEST' };
  assert.equal(context.panoramaAgentChoices(legacy).agent, undefined);
  assert.equal(context.tryFillPanoramaAgent(legacy), true);
  assert.equal(select.value, '1');
  assert.equal(context.hasPanoramaAgentSelection(legacy), true);
});
