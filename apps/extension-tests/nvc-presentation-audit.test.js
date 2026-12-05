import assert from 'node:assert/strict';
import test from 'node:test';
import { auditBundle } from '../../scripts/nvc-agent-audit.js';
import { qualityFindings } from '../../scripts/nvc-dashboard-findings.js';
import { makeTestNvcBundle } from './helpers/clinic-sim.js';

const run = { ref: 'alpha', commit: 'alpha-head', date: '2026-12-04' };
const extensionUrl = 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/';
const yfvaxGtin = '00697177005022';
const intanzaGtin = '00697177004759';
const spikevaxGtin = '00380777713243';

function packageFixture() {
  const bundle = makeTestNvcBundle();
  bundle.meta = { lastUpdated: '2026-12-04T15:35:05Z' };
  Object.assign(bundle.entry[1].resource, {
    version: '1.141',
    date: '2026-12-04'
  });
  const products = bundle.entry[0].resource.compose.include[0].concept;
  for (const [code, din, display] of [
    [
      'trade-1',
      '00428833',
      'YF-VAX powder and diluent for suspension for injection'
    ],
    [
      'intanza-9',
      '02348756',
      'Intanza 9 micrograms per 0.1 milliliter suspension for injection'
    ],
    [
      'spikevax',
      '02541270',
      'SPIKEVAX 0.10 milligrams per 1 milliliter dispersion for injection'
    ],
    [
      'spikevax-xbb',
      '02541270',
      'SPIKEVAX XBB.1.5 0.10 milligrams per 1 milliliter dispersion for injection'
    ]
  ]) {
    const concept = {
      code,
      display,
      designation: [
        {
          language: 'en',
          use: { system: 'http://snomed.info/sct', code: '900000000000003001' },
          value: display
        }
      ],
      extension: [
        { url: extensionUrl + 'nvc-concept-status', valueString: 'active' },
        {
          url: extensionUrl + 'nvc-din',
          valueCodeableConcept: { coding: [{ code: din }] }
        }
      ]
    };
    if (code === 'trade-1') products[0] = concept;
    else products.push(concept);
  }
  products[0].extension.push({
    url: extensionUrl + 'nvc-linked-generic-concept',
    valueCodeableConcept: {
      coding: [{ code: '871717007', display: '[YF] Yellow fever vaccine' }]
    }
  });
  const packages = [
    [yfvaxGtin, '00428833', 'YF-VAX', 'Yellow Fever Vaccine Diluent'],
    [
      '00697177005008',
      '00428833',
      'YF-VAX',
      'Yellow Fever Vaccine and Diluent'
    ],
    [intanzaGtin, '02348756', 'Intanza', 'Intanza 15 mcg Microinjection'],
    [spikevaxGtin, '02541270', 'Spikevax', 'Spikevax COVID-19 mRNA vaccine']
  ].map(([code, din, brand, shortDescriptionEnglish]) => ({
    code,
    property: [
      { code: 'drugIdentificationNumber', valueCoding: { code: din } },
      { code: 'brand', valueString: brand },
      { code: 'shortDescriptionEnglish', valueString: shortDescriptionEnglish },
      ...(code === intanzaGtin
        ? [
            { code: 'size', valueString: '0.1' },
            { code: 'sizeUOM', valueString: 'ML' },
            { code: 'rxDosageForm', valueString: 'SOLN' }
          ]
        : [])
    ]
  }));
  bundle.entry.push({
    resource: { id: 'nvc-gtin', resourceType: 'CodeSystem', concept: packages }
  });
  return { bundle, packages };
}

test('package audit reports the distinct source discrepancies without changing the bundle', () => {
  const { bundle } = packageFixture();
  const before = structuredClone(bundle);
  const { presentations, productCoverage } = auditBundle(bundle, run);
  assert.equal(presentations.status, 'complete');
  assert.equal(presentations.coverage.distinctGtins, 4);
  const byGtin = new Map(
    presentations.findings.map((item) => [item.gtin, item])
  );
  for (const [gtin, check, evidence, result] of [
    [yfvaxGtin, 'Package component', /diluent/i, /\bYF\b/],
    [intanzaGtin, 'Labelled amount and strength', /15 mcg/i, /9 mcg/i],
    [spikevaxGtin, 'Strain ambiguity', /strain/i, /XBB\.1\.5/i]
  ]) {
    assert.equal(byGtin.get(gtin)?.check, check, gtin);
    assert.match(byGtin.get(gtin).evidence, evidence);
    assert.match(byGtin.get(gtin).result, result);
  }
  assert.equal(presentations.findings.length, 3);
  assert.equal(presentations.dosageFormDifferences, 1);
  assert.equal(productCoverage.withGtin, 4);
  assert.equal(productCoverage.withLot, 1);
  assert.deepEqual(bundle, before);
});

test('an incomplete or missing GS1 table does not turn unreadable official links into absence', () => {
  const { bundle, packages } = packageFixture();
  const baseline = auditBundle(bundle, run);
  packages[0].property.shift();
  const partial = auditBundle(bundle, run);
  assert.notEqual(partial.presentations.status, 'complete');
  assert.equal(partial.productCoverage.withGtin, null);
  assert.equal(
    partial.productCoverage.withLot,
    baseline.productCoverage.withLot
  );
  assert.equal(partial.complete, true);
  assert.deepEqual(partial.findings, baseline.findings);

  bundle.entry.pop();
  assert.equal(auditBundle(bundle, run).productCoverage.withGtin, null);
  bundle.entry[1].resource.version = '1.139';
  const legacy = auditBundle(bundle, run);
  assert.equal(legacy.productCoverage.withGtin, 0);
  assert.equal(legacy.presentations.status, 'unavailable');
  const legacyDashboard = qualityFindings(legacy).join('\n');
  assert.match(legacyDashboard, /GS1 audit coverage: unavailable/);
  assert.doesNotMatch(legacyDashboard, /Flagged discrepancies: 0/);
});

test('missing descriptions or candidate designations leave package comparisons incomplete', () => {
  const { bundle, packages } = packageFixture();
  const before = auditBundle(bundle, run);
  const products = bundle.entry[0].resource.compose.include[0].concept;
  products.find(({ code }) => code === 'intanza-9').designation = [];
  const missingDesignation = auditBundle(bundle, run);
  assert.equal(missingDesignation.presentations.status, 'incomplete');
  assert.equal(
    missingDesignation.presentations.coverage.missingDesignations,
    1
  );
  assert.equal(
    missingDesignation.productCoverage.withGtin,
    before.productCoverage.withGtin
  );
  assert.deepEqual(
    missingDesignation.presentations.findings.map(({ gtin }) => gtin),
    [yfvaxGtin, spikevaxGtin]
  );

  for (const record of packages) {
    record.property = record.property.filter(
      ({ code }) => !code.startsWith('shortDescription')
    );
  }
  const missingDescriptions = auditBundle(bundle, run);
  assert.equal(missingDescriptions.presentations.status, 'incomplete');
  assert.equal(
    missingDescriptions.presentations.coverage.missingDescriptions,
    packages.length
  );
  assert.equal(
    missingDescriptions.productCoverage.withGtin,
    before.productCoverage.withGtin
  );
  const partialDashboard = qualityFindings(missingDescriptions).join('\n');
  assert.match(partialDashboard, /GS1 audit coverage: incomplete/);
  assert.doesNotMatch(partialDashboard, /Flagged discrepancies: 0/);
});
