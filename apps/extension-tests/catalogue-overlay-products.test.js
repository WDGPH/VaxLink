import assert from 'node:assert/strict';
import test from 'node:test';
import { parseInputData } from '../extension/popup-parser.js';
import {
  addTestGtin,
  createBackgroundHarness,
  loadTestCatalogueOverlay,
  makeTestCatalogueOverlay,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';

const din = '00317268';
const lotNumber = '4CA31C1';
const gtin = '00000000000017';
const productSystem = 'https://phiz.ca/fhir/CodeSystem/vaxlink-products';

// Start from the shipped Tubersol rules so the fixture tracks the real data.
function sample() {
  const shipped = loadTestCatalogueOverlay();
  const section = (overlay, id) =>
    overlay.entry.find(({ resource }) => resource.id === id).resource;
  const [product] = structuredClone(
    section(shipped, 'vaxlink-products').concept
  );
  const addition = structuredClone(
    section(shipped, 'vaxlink-lot-associations').concept.find(
      (c) => c.display === lotNumber
    )
  );
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.version = '1.142';
  const overlay = makeTestCatalogueOverlay([]);
  const products = section(overlay, 'vaxlink-products').concept;
  const additions = section(overlay, 'vaxlink-lot-associations').concept;
  products.push(product);
  additions.push(addition);
  return { bundle, overlay, product, products, addition, additions };
}

function review({ bundle, overlay }) {
  const { context } = createBackgroundHarness(bundle);
  const indexes = context.prepareNVCCatalogue(bundle);
  const official = context.resolveNvcProductAndLot(lotNumber, null, indexes);
  indexes.overlay = context.reconcileCatalogueOverlay(overlay, indexes);
  return {
    official,
    overlay: indexes.overlay,
    scans: context.VaxLinkScanData,
    agent: (data) => context.VaxLinkPanoramaAgentMapping.decide(data),
    lookup: (lot = lotNumber, barcode = null) =>
      context.resolveNvcProductAndLot(lot, barcode, indexes)
  };
}

const property = (concept, code) =>
  concept.property.find((p) => p.code === code);

test('a reviewed local product lets a lot-only scan select its Panorama Agent', () => {
  const { official, overlay, scans, agent, lookup } = review(sample());
  assert.equal(official.nvc_product_status, 'unidentified');
  assert.equal(overlay.issues.length, 0);
  assert.equal(overlay.products[0].applied, true);
  assert.equal(overlay.records.find((r) => r.kind === 'lot').applied, true);

  const result = lookup();
  assert.equal(result.nvc_product_status, 'resolved');
  assert.equal(result.nvc_product_source, 'lot_addition');
  assert.equal(result.nvc_concept_code, 'product-001');
  assert.equal(result.nvc_generic_code, '423321003');
  assert.equal(result.tradename, 'TUBERSOL');
  assert.equal(result.din, din);
  assert.equal(result.nvc_lot_source, 'lot_addition');
  assert.equal(result.nvc_lot_status, 'missing');
  assert.equal(result.lot_expiry, undefined);
  assert.equal(result.lot_number, undefined);
  assert.equal(agent(result).agent, 'PPD');
  assert.equal(scans.productUseIssue({ ...result, lot: lotNumber }), '');

  // Exact lot matching still applies, and the product alone matches no lot.
  for (const lot of [lotNumber.toLowerCase(), lotNumber + ' ', 'OTHER'])
    assert.equal(lookup(lot).nvc_product_status, 'unidentified', lot);
});

test('a local product cannot rescue an unknown or malformed GTIN', () => {
  const { lookup } = review(sample());
  for (const barcode of [gtin, 'bad', ' ']) {
    const result = lookup(lotNumber, barcode);
    assert.equal(result.nvc_product_status, 'unidentified', barcode);
    assert.equal(result.nvc_lot_source, undefined, barcode);
  }
});

test('a reviewed GTIN can name a local product and must agree with the lot', () => {
  const data = sample();
  const [pkg] = makeTestCatalogueOverlay([{ gtin, din }]).entry[0].resource
    .concept;
  pkg.extension = structuredClone(data.addition.extension);
  data.overlay.entry[0].resource.concept.push(pkg);
  const { overlay, agent, lookup } = review(data);
  assert.equal(overlay.records.find((r) => r.kind === 'gtin').applied, true);
  for (const lot of [lotNumber, 'UNLISTED']) {
    const result = lookup(lot, gtin);
    assert.equal(result.nvc_product_status, 'resolved', lot);
    assert.equal(result.nvc_product_source, 'gtin_supplement', lot);
    assert.equal(result.nvc_concept_code, 'product-001', lot);
    assert.equal(agent(result).agent, 'PPD', lot);
  }
  assert.equal(lookup(lotNumber, gtin).nvc_lot_source, 'lot_addition');
  assert.equal(lookup('UNLISTED', gtin).nvc_lot_source, undefined);
});

test('any NVC product for the DIN supersedes the local product and its rules', () => {
  const data = sample();
  const nvcProduct = {
    code: '99999',
    display: 'Upstream tuberculin',
    extension: [
      {
        url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-generic-concept',
        valueCodeableConcept: { coding: [{ code: '423321003' }] }
      }
    ]
  };
  data.bundle.entry[0].resource.compose.include[0].concept.push(nvcProduct);
  addTestGtin(data.bundle, nvcProduct, '00000000000024', din);
  const { overlay, official, lookup } = review(data);
  const [product] = overlay.products;
  assert.equal(product.applied, false);
  assert.equal(product.upstreamState, 'no_longer_requires_overlay');
  const lot = overlay.records.find((r) => r.kind === 'lot');
  assert.equal(lot.applied, false);
  assert.equal(lot.upstreamState, 'reference_missing_or_changed');
  assert.deepEqual(lookup(), official);
});

test('invalid or competing local products cannot identify a scan', () => {
  for (const change of [
    ({ product }) => {
      product.code = 'product-000';
    },
    ({ product }) => {
      product.code = 'PRODUCT-001';
    },
    ({ product }) => {
      delete product.display;
    },
    ({ product }) => {
      product.property = product.property.filter(
        (p) => p.code !== 'genericConcept'
      );
    },
    ({ product }) => {
      property(product, 'genericConcept').valueCoding.system =
        'http://snomed.info/sct/20611000087101';
    },
    ({ product }) => {
      property(product, 'drugIdentificationNumber').valueCoding.code = '123';
    },
    ({ product }) => {
      property(product, 'intent').valueCode = 'correction';
    },
    ({ product }) => {
      property(product, 'nvcVersions').valueString = '1.139';
    },
    ({ product, addition }) => {
      product.extension = structuredClone(addition.extension);
    },
    ({ product }) => {
      product.property.push({ code: 'lotNumber', valueString: lotNumber });
    },
    ({ product, products }) => {
      const duplicate = structuredClone(product);
      duplicate.code = 'product-002';
      products.push(duplicate);
    }
  ]) {
    const data = sample();
    change(data);
    const { overlay, official, lookup } = review(data);
    assert.equal(
      overlay.products.some((p) => p.applied),
      false,
      String(change)
    );
    assert.deepEqual(lookup(), official, String(change));
  }
});

test('rules that name a local product must be additions without a restated generic', () => {
  for (const change of [
    ({ addition }) => {
      addition.property.push({
        code: 'expectedGeneric',
        valueCoding: {
          system: 'http://snomed.info/sct/20611000087101',
          code: '423321003'
        }
      });
    },
    ({ addition }) => {
      addition.extension[0].valueCodeableConcept.coding[0].code = 'product-002';
    },
    ({ addition }) => {
      addition.extension[0].valueCodeableConcept.coding[0].system =
        productSystem + '-other';
    },
    ({ addition }) => {
      addition.code = lotNumber + '_[1]';
      property(addition, 'intent').valueCode = 'correction';
      addition.property.push(
        {
          code: 'sourceLot',
          valueCoding: {
            system:
              'https://nvc-cnv.canada.ca/fhir/v2/CodeSystem/nvc-vaccine-lot-id',
            code: lotNumber + '_[1]'
          }
        },
        {
          code: 'expectedTradename',
          valueCoding: {
            system: 'http://snomed.info/sct/20611000087101',
            code: '99999'
          }
        }
      );
    }
  ]) {
    const data = sample();
    change(data);
    const { overlay, official, lookup } = review(data);
    assert.equal(
      overlay.records.find((r) => r.kind === 'lot').applied,
      false,
      String(change)
    );
    assert.deepEqual(lookup(), official, String(change));
  }
});

test('the Tubersol carton scan resolves to PPD and keeps expiry on the barcode', async () => {
  const bundle = makeTestNvcBundle();
  bundle.entry[1].resource.version = '1.143';
  const { context, sendMessage } = createBackgroundHarness(bundle);
  const scan = parseInputData(']d2010069717700509117280630104CA31C1');
  assert.equal(scan.gtin, '00697177005091');
  assert.equal(scan.lot, lotNumber);
  assert.equal(scan.expiry, '06/30/2028');
  const info = await sendMessage({
    action: 'lookupVaccineInfo',
    gtin: scan.gtin,
    lot: scan.lot
  });
  assert.equal(info.nvc_product_source, 'gtin_supplement');
  assert.equal(info.nvc_lot_source, 'lot_addition');
  assert.equal(info.din, din);
  assert.equal(info.tradename, 'TUBERSOL');
  assert.equal(info.nvc_lot_status, 'missing');
  assert.equal(info.lot_expiry, undefined);
  assert.equal(context.VaxLinkPanoramaAgentMapping.decide(info).agent, 'PPD');
});
