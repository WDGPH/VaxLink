import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parsePresentation } from '../../scripts/nvc-presentation-parser.js';

const values = (result, attribute) =>
  result
    .filter((item) => item.attribute === attribute)
    .map((item) => item.value);

test('keeps named strength ratios distinct from concentration, fill, and clinical dose', () => {
  const source = 'NVC fully specified name';
  const adult = parsePresentation(
    'VAQTA 50 units per milliliter suspension for injection',
    source
  );
  const raw = 'VAQTA 25 units per 0.5 milliliter suspension for injection';
  const pediatric = parsePresentation(raw, source);
  assert.deepEqual(values(adult, 'ratio'), []);
  assert.deepEqual(values(adult, 'concentration'), ['50 U/mL']);
  assert.deepEqual(values(pediatric, 'ratio'), ['25 U/0.5 mL']);
  assert.deepEqual(
    pediatric.find((item) => item.attribute === 'concentration'),
    {
      attribute: 'concentration',
      value: '50 U/mL',
      source,
      raw,
      derived: true
    }
  );
  assert.deepEqual(values(pediatric, 'volume'), []);
  assert.deepEqual(values(pediatric, 'clinicalDoseVolume'), []);
  assert.deepEqual(
    values(
      parsePresentation('VAQTA 0.5mL pediatric/adolesc', 'GS1'),
      'formulation'
    ),
    ['pediatric']
  );
});

test('parses decimal commas and preserves the separately stated volume and package count', () => {
  const french = parsePresentation(
    'COMIRNATY 0,1mg/ml 1x0,418ml SPR',
    'GS1 French'
  );
  assert.deepEqual(values(french, 'concentration'), ['100 mcg/mL']);
  assert.deepEqual(values(french, 'volume'), ['0.418 mL']);
  assert.deepEqual(values(french, 'container'), ['prefilled syringe']);
  assert.deepEqual(values(french, 'packageQuantity'), ['1']);
  assert.deepEqual(values(french, 'doseCount'), []);

  const pack = parsePresentation('VAXNEUVANCE 10x0.5mL syringe', 'GS1');
  assert.deepEqual(values(pack, 'volume'), ['0.5 mL']);
  assert.deepEqual(values(pack, 'packageQuantity'), ['10']);
  assert.deepEqual(values(pack, 'doseCount'), []);
  const doses = parsePresentation('SHINGRIX VACCINE - 10 DOSE', 'GS1');
  assert.equal(
    doses.find((item) => item.attribute === 'packageQuantity').scope,
    'doses'
  );
  assert.deepEqual(values(doses, 'doseCount'), []);
});

test('preserves multi-ingredient and ranged strengths without extracting a scalar', () => {
  for (const raw of [
    'Twinrix 360 ELISA units HAV and 10 micrograms HBV per 0.5 milliliter',
    'ACAM2000 250000 to 1250000 plaque forming units per 2.5 microliter',
    'VARILRIX not less than 1995 plaque forming units per 0.5 milliliter'
  ]) {
    assert.deepEqual(parsePresentation(raw, 'NVC'), [
      { attribute: 'complexStrength', value: raw, source: 'NVC', raw }
    ]);
  }
  assert.deepEqual(
    values(parsePresentation('2.5 IU/mL', 'NVC'), 'concentration'),
    ['2.5 IU/mL']
  );
  assert.deepEqual(
    values(parsePresentation('2.5 U/mL', 'NVC'), 'concentration'),
    ['2.5 U/mL']
  );
});

test('uses explicit formulation and component evidence', () => {
  assert.deepEqual(
    values(
      parsePresentation('RECOMBIVAX HB adult dialysis', 'GS1'),
      'formulation'
    ),
    ['dialysis']
  );
  assert.deepEqual(
    values(parsePresentation('VAQTA 1.0mL Adulte', 'GS1'), 'formulation'),
    ['adult']
  );
  assert.deepEqual(
    values(
      parsePresentation('Yellow Fever Vaccine Diluent', 'GS1'),
      'component'
    ),
    ['diluent']
  );
  assert.deepEqual(
    values(
      parsePresentation(
        'YF-VAX powder and diluent for suspension for injection',
        'NVC'
      ),
      'component'
    ),
    []
  );
  assert.deepEqual(
    values(parsePresentation('COMIRNATY Omicron BA.4/BA.5', 'NVC'), 'variant'),
    ['BA.4/BA.5']
  );
});

test('abstains on ambiguous numeric grouping and negated formulations', () => {
  for (const raw of ['1,000 mcg / 0.5 mL', '1 mcg / 1.000 mL']) {
    const result = parsePresentation(raw, 'GS1');
    assert.deepEqual(values(result, 'complexStrength'), [raw]);
    for (const attribute of ['quantity', 'ratio', 'concentration', 'volume'])
      assert.deepEqual(values(result, attribute), []);
  }
  for (const raw of [
    'VAQTA not for use in pediatric and adults',
    'VAQTA not recommended for adults',
    'VAQTA contre-indiqué chez les adultes'
  ]) {
    assert.deepEqual(values(parsePresentation(raw, 'GS1'), 'formulation'), []);
  }
});
