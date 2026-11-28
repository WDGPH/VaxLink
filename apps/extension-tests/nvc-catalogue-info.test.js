import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createBackgroundHarness,
  makeTestNvcBundle
} from './helpers/clinic-sim.js';
import {
  formatNVCRefreshMessage,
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
    'Version <img src=x onerror=alert(1)> · Nov 5, 2026'
  );
  assert.equal(details.hidden, false);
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

test('lot-agent mappings enrich lookups from CodeSystem and both ValueSet forms', async () => {
  const text = (code, valueString) => ({ code, valueString });
  const mapping = (code, property) => ({ code, property });
  const bundle = makeTestNvcBundle('first-code');
  const [first] = bundle.entry[1].resource.concept;
  first.property[0].valueString = 'LOT-ONE';
  bundle.entry[1].resource.concept.push(
    mapping('second-code', [text('lotNumber', 'LOT-TWO')])
  );
  const composed = mapping('LOTONE', [
    { code: 'Generic name', valueCodeableConcept: { text: 'Generic name' } },
    text('DIN', '10000002'),
    text('route', 'first route')
  ]);
  const expanded = mapping('LOT-ONE', [
    text('route', 'second route'),
    { code: 'dose quantity', valueDecimal: 0.5 },
    text('dose UOM', 'mL')
  ]);
  bundle.entry.push(
    {
      resource: {
        resourceType: 'CodeSystem',
        name: 'LotAgentMapping',
        concept: [
          mapping('mapping-one', [
            { code: 'Source Lot', valueCode: 'lot one' },
            { code: 'manufacturer', valueCoding: { display: 'Maker' } },
            text('Drug Identification Number', '10000001')
          ]),
          mapping('first-code', [text('manufacturer', 'Other maker')]),
          {
            code: 'second-code',
            display: 'Default name',
            property: [text('target tradename', 'Mapped name')]
          }
        ]
      }
    },
    {
      resource: {
        resourceType: 'ValueSet',
        url: 'https://example.test/LotAgentMapping',
        compose: { include: [{ concept: [composed] }] },
        expansion: { contains: [expanded] }
      }
    }
  );

  const bg = createBackgroundHarness(bundle);
  const lookup = (lot) => bg.sendMessage({ action: 'lookupVaccineInfo', lot });
  const result = await lookup('LOT-ONE');
  for (const [field, value] of Object.entries({
    tradename: 'Test vaccine',
    generic_name: 'Generic name',
    manufacturer: 'Maker',
    din: '10000001',
    route: 'second route',
    dose_value: '0.5',
    dose_unit: 'mL'
  })) {
    assert.equal(result[field], value, field);
  }
  assert.equal((await lookup('LOT-TWO')).tradename, 'Mapped name');
});
