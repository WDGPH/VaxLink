import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { parseInputData } from '../extension/popup-parser.js';
import {
  buildVialBarcode,
  createBackgroundHarness,
  createContentHarness
} from './helpers/clinic-sim.js';

const catalogueFile =
  process.env.VAXLINK_TEST_NVC_BUNDLE ||
  new URL('../extension/nvc_bundle.json', import.meta.url);

function catalogueLots(bundle) {
  const lots = new Map();
  for (const { resource } of bundle.entry) {
    if (
      resource?.resourceType !== 'CodeSystem' ||
      resource.id !== 'nvc-vaccine-lot-id'
    )
      continue;
    for (const concept of resource.concept || []) {
      const properties = concept.property || [];
      const lotNumber = properties.findLast(
        (p) => p.code === 'lotNumber' && p.valueString
      )?.valueString;
      if (!lotNumber) continue;
      const expiryIso = properties.find(
        (p) =>
          ['expiryDate', 'originalExpiryDate'].includes(p.code) &&
          p.valueDateTime
      )?.valueDateTime;
      const tradenameRefs = (concept.extension || [])
        .filter((e) =>
          e.url?.toLowerCase().includes('linked-tradename-concept')
        )
        .map((e) => e.valueCodeableConcept?.coding?.[0])
        .filter(Boolean);
      const key = lotNumber.toLowerCase();
      const records = lots.get(key) || [];
      records.push({ lotNumber, expiryIso, tradenameRefs });
      lots.set(key, records);
    }
  }
  return lots;
}
const coreFamilies = [
  [/comirnaty|pfizer.*covid|spikevax|moderna.*covid/i, /^COVID-19 /],
  [/fluzone|flulaval|fluad|flucelvax|afluria|influvac/i, /^(?:Inf\b|LAIV)/i],
  [/gardasil/i, /^HPV-/],
  [/shingrix/i, /^Zos\b/],
  [/prevnar|pneumovax/i, /^Pneu-/i]
];
const hbCombinations = [
  [/INFANRIX hexa/i, 'DTaP-HB-IPV-Hib'],
  [/Twinrix Junior/i, 'HAHB-pediatric']
];
const hbAgents = ['HB', 'HB-pediatric', 'HB-dialysis'];
const hbFormulations = {
  6951000087100: 'HB', // Recombivax 10 mcg
  6941000087103: 'HB-dialysis', // Recombivax 40 mcg
  6911000087104: 'HB', // Engerix 20 mcg
  6921000087107: 'HB-pediatric', // Engerix 10 mcg
  6931000087109: 'HB-pediatric' // Recombivax 5 mcg
};
const adultRecombivaxLots = new Set(['Y016312', 'Y020519']);

test(
  'catalogue lots parse, resolve, and map to their expected Panorama agent families',
  {
    skip: existsSync(catalogueFile)
      ? false
      : 'Install the NVC bundle with scripts/fetch-nvc.sh'
  },
  async () => {
    const bundle = JSON.parse(readFileSync(catalogueFile, 'utf8'));
    const background = createBackgroundHarness(bundle);
    const { context } = createContentHarness();
    const lots = catalogueLots(bundle);
    assert.ok(
      lots.size > 3000,
      `Expected a full NVC catalogue, found ${lots.size} lots`
    );

    const failures = [];
    for (const records of lots.values()) {
      const [{ lotNumber, expiryIso, tradenameRefs }] = records;
      const barcode = {
        gtin: '09999000000077',
        expiryIso,
        lot: lotNumber
      };
      try {
        const parsed = parseInputData(buildVialBarcode(barcode));
        assert.equal(parsed.lot, lotNumber);
        assert.equal(parsed.serial, null);

        if (lotNumber.includes('21') || /17\d{6}/.test(lotNumber)) {
          const withSerial = parseInputData(
            buildVialBarcode({ ...barcode, serial: 'S0001' })
          );
          assert.equal(withSerial.lot, lotNumber);
          assert.equal(withSerial.serial, 'S0001');
        }

        const info = await background.sendMessage({
          action: 'lookupVaccineInfo',
          lot: parsed.lot,
          gtin: parsed.gtin
        });
        assert.ok(
          info && !info.error,
          info?.error || 'NVC lookup returned no response'
        );
        if (records.length > 1) {
          assert.ok(
            new Set(
              records.map((record) =>
                JSON.stringify([record.expiryIso, record.tradenameRefs])
              )
            ).size > 1,
            'Repeated lot rows must have distinct evidence'
          );
          assert.equal(info.nvc_lot_status, 'ambiguous');
          assert.equal(info.lot_expiry, undefined);
          continue;
        }
        assert.equal(info.nvc_lot_status, 'matched');
        assert.equal(info.lot_number.toLowerCase(), lotNumber.toLowerCase());
        if (expiryIso) assert.equal(info.lot_expiry, expiryIso);
        if (info.nvc_product_status === 'ambiguous') {
          const referenced = new Set(tradenameRefs.map(({ code }) => code));
          assert.ok(
            referenced.size > 1,
            'The source must identify several possible presentations'
          );
          assert.ok(
            info.nvc_candidate_codes.every((code) => referenced.has(code))
          );
          assert.ok(info.nvc_candidate_codes.length > 1);
          continue;
        }
        assert.equal(info.nvc_product_status, 'resolved');
        assert.ok(info.tradename?.trim(), 'NVC lookup returned no tradename');

        const agents = context.getMappedPanoramaAgents({
          ...info,
          lot: parsed.lot
        });
        const label = tradenameRefs.map(({ display }) => display).join(' ');
        const family = coreFamilies.find(([product]) => product.test(label));
        if (family) {
          assert.ok(
            agents.some((agent) => family[1].test(agent)),
            `${info.tradename} mapped to ${agents.join(', ') || 'no agents'}`
          );
        }

        const expected = adultRecombivaxLots.has(lotNumber)
          ? 'HB'
          : hbFormulations[info.nvc_concept_code];
        const standaloneHb =
          expected || /engerix|recombivax|heplisav/i.test(label);
        if (standaloneHb) {
          const actualHb = Array.from(agents).filter((agent) =>
            hbAgents.includes(agent)
          );
          assert.equal(
            actualHb.length,
            1,
            `${info.tradename} mapped to ${actualHb.join(', ')}`
          );
          if (expected) assert.equal(actualHb[0], expected);
        } else {
          const combination = hbCombinations.find(([product]) =>
            product.test(label)
          );
          if (combination) {
            assert.deepEqual(Array.from(agents), [combination[1]]);
          } else {
            assert.ok(
              !agents.some((agent) => /^HB(?:-|$)/.test(agent)),
              `${info.tradename} unexpectedly mapped to ${agents.join(', ')}`
            );
          }
        }
      } catch (error) {
        failures.push(`${lotNumber}: ${error.message.trim()}`);
      }
    }
    assert.equal(failures.length, 0, failures.slice(0, 10).join('\n'));
  }
);
