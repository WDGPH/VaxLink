import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';
import {
  formatNVCRefreshMessage,
  formatPopupTimestamp,
  renderNVCStatus
} from '../extension/popup-ui.js';

const officialUrl = 'https://nvc-cnv.canada.ca/fhir/v2/Bundle/NVC';
function catalogue(codes = ['A'], version = '1.137', date = '2026-11-05') {
  const data = makeTestNvcBundle(codes[0]);
  const lots = data.entry[1].resource;
  lots.concept = codes.map((code) => ({
    ...structuredClone(lots.concept[0]),
    code,
    property: [{ code: 'lotNumber', valueString: code }]
  }));
  Object.assign(lots, { version, date });
  return data;
}
function harness(cached, next) {
  return createBackgroundHarness(cached, {
    fetch: async (url) => {
      if (url !== officialUrl) throw new Error('icon unavailable');
      const data = next();
      if (data instanceof Error) throw data;
      return {
        url,
        status: data === 304 ? 304 : 200,
        ok: true,
        headers: { get: () => null },
        json: async () => data
      };
    }
  });
}
const refresh = (bg) => bg.sendMessage({ action: 'refreshNVCBundle' });
const status = (bg) => bg.sendMessage({ action: 'getNVCUpdateStatus' });

test('catalogue counts use distinct normalized lot codes and count only newly added codes', async () => {
  const bg = harness(catalogue(['A', 'REMOVED']), () =>
    catalogue(['A', ' b ', 'B', 'C', '', ' ', 'BAD CODE', '\u0001'])
  );
  const result = await refresh(bg);
  assert.equal(result.success, true);
  assert.equal(result.lotCount, 3);
  assert.equal(result.addedLotCount, 2);
  assert.equal(result.firstRefresh, false);
  assert.equal(
    formatNVCRefreshMessage(result),
    'NVC catalogue updated — 2 new lot codes; 3 total.'
  );
  assert.equal((await status(bg)).lotCount, 3);
});

test('refresh feedback separates first download, changed data, and confirmed unchanged data', async () => {
  const data = catalogue();
  const changed = catalogue(['A'], '1.138');
  const replies = [data, data, changed, 304];
  const bg = harness(null, () => replies.shift());
  for (const [firstRefresh, unchanged, message] of [
    [true, false, 'NVC catalogue loaded successfully — 1 distinct lot code.'],
    [false, true, 'NVC catalogue checked — no changes detected.'],
    [false, false, 'NVC catalogue updated — no new lot codes.'],
    [false, true, 'NVC catalogue checked — no changes detected.']
  ]) {
    const result = await refresh(bg);
    assert.equal(result.success, true);
    assert.equal(result.firstRefresh, firstRefresh);
    assert.equal(result.unchanged, unchanged);
    assert.equal(formatNVCRefreshMessage(result), message);
  }
  assert.equal((await status(bg)).releaseVersion, '1.138');
});

test('accepted publication metadata survives reopening and popup renders upstream metadata as text', async () => {
  const bg = harness(catalogue(), () =>
    catalogue(['A', 'B'], '<img src=x onerror=alert(1)>')
  );
  assert.equal((await refresh(bg)).success, true);
  const accepted = await status(bg);
  const reopened = createBackgroundHarness(
    bg.storageData.get('nvc_bundle_override'),
    {
      storage: Object.fromEntries(bg.storageData)
    }
  );
  const restored = await status(reopened);
  assert.equal(restored.releaseVersion, accepted.releaseVersion);
  assert.equal(restored.releaseDate, '2026-11-05');
  assert.equal(restored.lotCount, 2);
  assert.notEqual(restored.updatedAt, restored.releaseDate);
  const details = {};
  const container = {
    ownerDocument: {
      getElementById: (id) => (id === 'nvcCatalogueDetails' ? details : null)
    }
  };
  renderNVCStatus(restored, container);
  assert.equal(
    details.textContent,
    'Version <img src=x onerror=alert(1)> · 2026-11-05'
  );
  assert.equal(details.hidden, false);
  renderNVCStatus(
    { ...restored, releaseDate: '2026-11-05T23:30:00-05:00' },
    container
  );
  assert.match(details.textContent, /2026-11-05$/);
  assert.equal(container.textContent, '');
  assert.equal(container.hidden, true);
  const missing = await status(
    createBackgroundHarness(catalogue(['A'], null, null))
  );
  assert.equal(missing.releaseDate, null);
  assert.equal(missing.releaseVersion, null);
  renderNVCStatus(missing, container);
  assert.equal(details.hidden, true);
  assert.equal(container.hidden, true);
});

test('popup scan times use the local calendar day and a 24-hour clock', () => {
  const instant = new Date(2026, 0, 5, 19, 4, 3).toISOString();
  assert.equal(formatPopupTimestamp(instant), '2026-01-05 19:04:03');
  assert.equal(formatPopupTimestamp('invalid'), 'Unknown time');
});

test('lookups follow accepted updates and failed refreshes keep accepted metadata', async () => {
  const changed = catalogue(['A'], '1.138', '2026-11-06');
  changed.entry[0].resource.compose.include[0].concept[0].display =
    'Updated vaccine name';
  const replies = [changed, new Error('offline')];
  const bg = harness(catalogue(), () => replies.shift());
  const lookup = () =>
    bg.sendMessage({ action: 'lookupVaccineInfo', lot: 'A' });
  assert.equal((await lookup()).tradename, 'Test vaccine');
  assert.equal((await refresh(bg)).success, true);
  assert.equal((await lookup()).tradename, 'Updated vaccine name');
  const accepted = await status(bg);
  const failed = await refresh(bg);
  assert.equal(
    formatNVCRefreshMessage(failed),
    'Could not check for updates. You can still use the previous catalogue.'
  );
  const after = await status(bg);
  for (const key of [
    'lotCount',
    'releaseVersion',
    'releaseDate',
    'updatedAt',
    'sha256'
  ]) {
    assert.equal(after[key], accepted[key]);
  }
  const container = {};
  renderNVCStatus(after, container);
  assert.match(
    container.textContent,
    /You can still use the previous catalogue/
  );
  assert.equal(container.hidden, false);
  assert.equal(
    formatNVCRefreshMessage({ success: false, usable: false }),
    'Could not check for updates. The catalogue is unavailable.'
  );
});

test('exact lot-agent mappings support legacy DIN associations without merging fields', async () => {
  const text = (code, valueString) => ({ code, valueString });
  const mapping = (code, property) => ({ code, property });
  const bundle = makeTestNvcBundle();
  const names = bundle.entry[0].resource.compose.include[0].concept;
  names.push({
    code: '6951000087100',
    display: 'RECOMBIVAX HB',
    property: [text('DIN', '02243676')]
  });
  const lots = bundle.entry[1].resource.concept;
  for (const lot of ['A123', 'LOT-ONE', 'LOT-TWO', 'LOT-THREE', 'CONFLICT']) {
    lots.push(mapping(lot + '-code', [text('lotNumber', lot)]));
  }
  lots[1].extension = [
    {
      url: 'https://nvc-cnv.canada.ca/fhir/v2/StructureDefinition/nvc-linked-tradename-concept',
      valueCodeableConcept: { coding: [{ code: '6951000087100' }] }
    }
  ];
  bundle.entry.push(
    {
      resource: {
        resourceType: 'CodeSystem',
        name: 'LotAgentMapping',
        concept: [
          mapping('mapping-one', [
            text('Source Lot', 'LOT-ONE'),
            text('DIN', '02243676')
          ]),
          mapping('A-123', [text('DIN', '02561476'), text('strength', '5')]),
          mapping('A123-code', [
            text('generic name', 'Hepatitis B pediatric'),
            text('strength', '5')
          ]),
          mapping('CONFLICT', [text('DIN', '02243676')])
        ]
      }
    },
    {
      resource: {
        resourceType: 'ValueSet',
        url: 'https://example.test/LotAgentMapping',
        compose: {
          include: [
            {
              concept: [
                mapping('LOT-TWO', [text('DIN', '02243676')]),
                mapping('CONFLICT', [text('DIN', '02561476')])
              ]
            }
          ]
        },
        expansion: {
          contains: [mapping('LOT-THREE-code', [text('DIN', '02243676')])]
        }
      }
    }
  );
  const worker = createBackgroundHarness(bundle);
  const lookup = (lot) =>
    worker.sendMessage({ action: 'lookupVaccineInfo', lot });
  for (const lot of ['LOT-ONE', 'LOT-TWO', 'LOT-THREE']) {
    const info = await lookup(lot);
    assert.equal(info.nvc_concept_code, '6951000087100', lot);
    assert.equal(info.din, '02243676');
    assert.equal(info.nvc_lot_status, 'matched');
  }
  const adult = await lookup('A123');
  assert.equal(adult.nvc_concept_code, '6951000087100');
  assert.equal(adult.din, null);
  assert.equal(adult.generic_name, null);
  assert.equal(adult.strength, null);
  const conflict = await lookup('CONFLICT');
  assert.equal(conflict.nvc_lot_status, 'conflict');
  assert.equal(conflict.lot_expiry, undefined);
});
