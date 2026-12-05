import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareNvcReleases,
  formatNvcReleaseChanges,
  releaseChanges,
  snapshotNvcRelease
} from '../../scripts/nvc-release-changes.js';

const expiry = (valueDateTime) => ({ code: 'expiryDate', valueDateTime });
const originalExpiry = {
  code: 'originalExpiryDate',
  valueDateTime: '2026-12-31'
};
const lot = (code, ...properties) => ({
  code,
  property: [...properties, { code: 'lotNumber', valueString: 'BATCH' }]
});
const bundle = (version, concepts, ...resources) => ({
  resourceType: 'Bundle',
  entry: [
    {
      resourceType: 'CodeSystem',
      id: 'nvc-vaccine-lot-id',
      version,
      concept: concepts
    },
    ...resources
  ].map((resource) => ({ resource }))
});
const compare = (previous, current) =>
  compareNvcReleases(
    JSON.parse(JSON.stringify(snapshotNvcRelease(previous))),
    snapshotNvcRelease(current),
    current
  );

test('lot counts use concept.code and only retained concepts get expiry revisions', () => {
  const oldDate = '2026-12-31';
  const newDate = '2027-03-31';
  const changes = compare(
    bundle('1.139', [
      lot('A', expiry(oldDate)),
      lot('B', originalExpiry),
      lot('C', expiry(oldDate)),
      lot('D', originalExpiry),
      lot('E', expiry(oldDate))
    ]),
    bundle('1.140', [
      lot('A', expiry(newDate)),
      lot('B', originalExpiry, expiry(newDate)),
      lot('C'),
      lot('D', { ...originalExpiry, valueDateTime: newDate }),
      lot('F', expiry(newDate))
    ])
  );
  assert.deepEqual(changes.counts, { added: 1, removed: 1, revised: 4 });
  assert.deepEqual(changes.expiryRevisions, [
    { code: 'A', before: [oldDate], after: [newDate] },
    { code: 'B', before: [], after: [newDate] },
    { code: 'C', before: [oldDate], after: [] }
  ]);
  const report = formatNvcReleaseChanges(changes).replace(/&#45;/g, '-');
  assert.match(report, /A · 2026-12-31 → 2027-03-31/);
  assert.match(report, /B · not provided → 2027-03-31/);
  assert.match(report, /C · 2026-12-31 → not provided/);
});

test('lot revisions and structure ignore object, property, and extension ordering', () => {
  const first = lot('A', originalExpiry, expiry('2027-03-31'));
  first.extension = [
    { url: 'urn:first', valueString: 'one' },
    { url: 'urn:second', valueString: 'two' }
  ];
  const second = {
    extension: [
      { valueString: 'two', url: 'urn:second' },
      { valueString: 'one', url: 'urn:first' }
    ],
    property: first.property
      .toReversed()
      .map((item) => Object.fromEntries(Object.entries(item).reverse())),
    code: 'A'
  };
  const oldBundle = bundle('1.139', [first, lot('B')]);
  const newBundle = bundle('1.140', [lot('B'), second]);
  const delta = compare(oldBundle, newBundle);
  assert.deepEqual(delta.counts, { added: 0, removed: 0, revised: 0 });
  assert.deepEqual(delta.structureChanges, []);
  second.extension[0].valueString = 'updated';
  assert.equal(compare(oldBundle, newBundle).counts.revised, 1);
});

test('dashboard compares observed releases and identifies added lots linked to active mapping gaps', () => {
  const incoming = lot('LOT1_[new]');
  incoming.extension = [
    {
      url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-tradename-concept',
      valueCodeableConcept: { coding: [{ code: 'vaccine' }] }
    }
  ];
  const previous = bundle('1.140', [lot('retained'), lot('removed')]);
  const current = bundle('1.141', [
    lot('retained', expiry('2026-12-31')),
    incoming
  ]);
  const report = {
    catalogue: { releaseVersion: '1.141' },
    counts: { lotConcepts: 2 },
    findings: [
      { code: 'vaccine', status: 'active', label: 'Example vaccine' },
      { code: 'another', status: 'inactive', label: 'Inactive vaccine' }
    ]
  };
  assert.match(releaseChanges(report).join('\n'), /is the baseline/);
  const body = releaseChanges(report, compare(previous, current)).join('\n');
  assert.match(body, /1&#46;140 → 1&#46;141.*previous observed release/);
  assert.match(body, /1 added · 1 removed · 1 revised\*\* lot records/);
  assert.match(body, /Example vaccine \(lot BATCH\)/);
  assert.doesNotMatch(body, /Inactive vaccine|LOT1_/);
  assert.match(body, /retained · not provided → 2026/);
  assert.match(body, /observed FHIR structure changes/);
});

test('reports resource, property definitions, extension values, and field types', () => {
  const tradename = (ext, value) => ({
    resourceType: 'ValueSet',
    id: 'Tradename',
    description: value,
    compose: { include: [{ concept: [{ code: 'product', extension: [ext] }] }] }
  });
  const delta = compare(
    bundle(
      '1.139',
      [lot('A')],
      tradename({ url: 'urn:retired', valueString: 'example' }, 'before')
    ),
    bundle(
      '1.140',
      [lot('A')],
      tradename({ url: 'urn:current', valueBoolean: true }, 2),
      {
        resourceType: 'CodeSystem',
        id: 'nvc-gtin',
        property: [{ code: 'drugIdentificationNumber', type: 'Coding' }]
      }
    )
  );
  const field = (suffix) =>
    delta.structureChanges.find(({ path }) => path.endsWith(suffix));
  assert.deepEqual(field('.description')?.before, ['string']);
  assert.deepEqual(field('.description')?.after, ['number']);
  assert.deepEqual(field('.extension[urn:retired].valueString')?.before, [
    'string'
  ]);
  assert.deepEqual(field('.extension[urn:current].valueBoolean')?.after, [
    'boolean'
  ]);
  assert.deepEqual(field('resource[CodeSystem/nvc-gtin]')?.after, ['object']);
  assert.deepEqual(field('.property[drugIdentificationNumber]')?.after, [
    'Coding'
  ]);
  assert.match(
    formatNvcReleaseChanges(delta),
    /drugIdentificationNumber.*\(Coding\)/
  );
});

test('rejects duplicate lot concept codes and malformed saved snapshots', () => {
  assert.throws(
    () =>
      snapshotNvcRelease(bundle('1.140', [lot('A'), lot('A', originalExpiry)])),
    /Duplicate NVC lot concept.code A/
  );
  const valid = snapshotNvcRelease(bundle('1.139', [lot('A')]));
  assert.throws(
    () => compareNvcReleases({ ...valid, lots: [{ code: 'A' }] }, valid),
    /Invalid NVC release snapshot/
  );
});
