import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  loadTestCatalogueOverlay,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

function sample() {
  const bundle = makeTestNvcBundle();
  const overlay = loadTestCatalogueOverlay();
  const table = overlay.entry[0].resource;
  const addition = table.concept.find((c) =>
    c.property.some((p) => p.valueCode === 'addition')
  );
  // Exercise the minimum data-only addition against this synthetic DIN table.
  addition.property = addition.property.filter(
    (p) => p.code !== 'expectedGeneric'
  );
  table.concept = [addition];
  const din = addition.property.find(
    (p) => p.code === 'drugIdentificationNumber'
  );
  const product = bundle.entry[0].resource.compose.include[0].concept[0];
  Object.assign(product, {
    code: addition.extension[0].valueCodeableConcept.coding[0].code,
    property: [structuredClone(din)]
  });
  bundle.entry[1].resource.concept[0].extension[0].valueCodeableConcept.coding[0].code =
    product.code;
  overlay.entry[1].resource.concept = [];
  return { bundle, overlay, table, addition, product };
}

function prepare({ bundle, overlay }) {
  const { context } = createBackgroundHarness(bundle);
  const indexes = context.prepareNVCCatalogue(bundle);
  indexes.overlay = context.reconcileCatalogueOverlay(overlay, indexes);
  return {
    review: indexes.overlay,
    lookup: (gtin, lot) => context.resolveNvcProductAndLot(lot, gtin, indexes)
  };
}

test('invalid mappings never take part in resolution and leave official lots usable', () => {
  for (const change of [
    ({ addition }) => {
      addition.code = '00067055046338';
    },
    ({ addition }) => {
      addition.code = Number(addition.code);
    },
    ({ addition }) => {
      addition.extension[0].valueCodeableConcept.coding[0].system = 'urn:wrong';
    },
    ({ addition }) => {
      addition.property.find(
        (p) => p.code === 'drugIdentificationNumber'
      ).valueCoding.code = '2243676';
    },
    ({ addition }) => {
      addition.property.push({
        code: 'expiryDate',
        valueDateTime: '2030-01-01'
      });
    },
    ({ table, addition }) => {
      table.concept.push(structuredClone(addition));
    },
    ({ table }) => {
      table.url = 'https://nvc-cnv.canada.ca/fhir/v2/CodeSystem/nvc-gtin';
    },
    ({ overlay }) => {
      overlay.entry.pop();
    }
  ]) {
    const data = sample();
    change(data);
    const { review, lookup } = prepare(data);
    assert.ok(review.issues.length, String(change));
    assert.equal(review.gtins.size, 0);
    assert.equal(lookup(data.addition.code).nvc_gtin_din, null);
    assert.equal(lookup(null, 'TESTLOT').nvc_lot_status, 'matched');
  }
});

test('unreviewed mappings and missing targets abstain', () => {
  for (const pending of [true, false]) {
    const data = sample();
    if (pending)
      data.addition.property.find((p) => p.code === 'reviewStatus').valueCode =
        'pending';
    else data.product.property = [];
    const { review, lookup } = prepare(data);
    assert.equal(
      review.records[0].upstreamState,
      pending ? 'not_assessable' : 'reference_missing_or_changed'
    );
    assert.equal(
      lookup(data.addition.code).nvc_product_status,
      pending ? 'unidentified' : 'ambiguous'
    );
    if (!pending)
      assert.equal(
        lookup(data.addition.code, 'TESTLOT').nvc_lot_status,
        'conflict'
      );
  }
});

test('a later official package can confirm or contradict a reviewed addition', () => {
  for (const scenario of [
    'same',
    'different DIN',
    'no DIN',
    'foreign DIN',
    'different tradename',
    'conflicting package fields'
  ]) {
    const data = sample();
    const din = structuredClone(data.product.property[0]);
    const concept = { code: data.addition.code, property: [din] };
    data.bundle.entry.push({
      resource: {
        resourceType: 'CodeSystem',
        id: 'nvc-gtin',
        concept: [concept]
      }
    });
    if (scenario === 'different DIN') din.valueCoding.code = '11111111';
    if (scenario === 'no DIN') concept.property = [];
    if (scenario === 'foreign DIN') din.valueCoding.system = 'urn:foreign';
    if (scenario === 'different tradename')
      concept.property.push({
        code: 'tradename',
        valueCoding: { code: '12345' }
      });
    if (scenario === 'conflicting package fields') {
      data.addition.property.push({ code: 'packageLevel', valueString: 'EA' });
      concept.property.push(
        { code: 'packageLevel', valueString: 'EA' },
        { code: 'packageLevel', valueString: 'CA' }
      );
    }
    const { review, lookup } = prepare(data);
    assert.equal(review.issues.length, 0);
    const confirmed = scenario === 'same';
    assert.equal(
      review.records[0].upstreamState,
      confirmed ? 'no_longer_requires_overlay' : 'contradictory_evidence',
      scenario
    );
    assert.equal(
      lookup(concept.code).nvc_product_status,
      confirmed ? 'resolved' : 'ambiguous',
      scenario
    );
  }
});

test('a shared DIN needs a reviewed presentation while each GTIN keeps its own package', () => {
  const data = sample();
  const second = {
    ...data.product,
    code: '123456',
    display: 'Second presentation'
  };
  data.bundle.entry[0].resource.compose.include[0].concept.push(second);
  const carton = structuredClone(data.addition);
  carton.code = '00000000000017';
  carton.property.push({ code: 'packageLevel', valueString: 'CA' });
  data.table.concept.push(carton);
  const unspecified = structuredClone(carton);
  unspecified.code = '00000000000024';
  delete unspecified.extension;
  data.table.concept.push(unspecified);
  const { review, lookup } = prepare(data);
  assert.equal(review.issues.length, 0);
  assert.equal(lookup(carton.code).nvc_concept_code, data.product.code);
  assert.equal(lookup(carton.code).nvc_lot_status, 'missing');
  assert.equal(review.gtins.get(carton.code).packageLevel, 'CA');
  assert.equal(lookup(unspecified.code).nvc_product_status, 'ambiguous');
  data.bundle.entry[0].resource.compose.include[0].concept.pop();
  assert.equal(
    prepare(data).lookup(unspecified.code).nvc_concept_code,
    data.product.code
  );
});

test('official passive immunization evidence survives scan lookup and queue saves', async () => {
  const passiveExtension = (valueBoolean) => ({
    url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-passive-immunizing-agent',
    valueBoolean
  });
  for (const [flags, expected] of [
    [[true], true],
    [[false], false],
    [[], null],
    [[true, false], null],
    [['true'], null]
  ]) {
    const { bundle, overlay, product, addition } = sample();
    const genericCode = '12345';
    product.extension = [
      {
        url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
        valueCodeableConcept: { coding: [{ code: genericCode }] }
      },
      ...flags.map(passiveExtension)
    ];
    const worker = createBackgroundHarness(bundle, {
      catalogueOverlay: overlay
    });
    const { record } = await worker.context.prepareScannerQueueRecord(
      { rawText: `01${addition.code}1729123110TESTLOT` },
      'inventory',
      {}
    );
    assert.equal(record.nvc_product_status, 'resolved');
    assert.equal(record.nvc_generic_code, genericCode);
    assert.equal(record.nvc_passive_immunizing_agent, expected);
    const snapshot =
      worker.context.VaxLinkScanData.scannerLookupSnapshot(record);
    assert.equal(snapshot.nvc_passive_immunizing_agent, expected);
    const legacy = { ...record };
    delete legacy.nvc_passive_immunizing_agent;
    assert.equal(
      Object.hasOwn(
        worker.context.VaxLinkScanData.queueRecordVaccineFields(legacy),
        'nvc_passive_immunizing_agent'
      ),
      false
    );
  }
});
