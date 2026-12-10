import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatDate,
  parseGS1Barcode,
  parseDateToLocal,
  getExpiryStatus
} from '../extension/popup-parser.js';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createContentHarness } from './helpers/clinic-sim.js';
import { popupExpiry } from '../extension/popup/expiry.js';

test('the tray and recent history distinguish a saved expiry flag from a past calendar date', () => {
  const today = new Date(2026, 11, 10);
  const saved = { expiry_flag: 'expired', inventory_expiry: '2099-01-01' };
  assert.deepEqual(popupExpiry(saved, today), {
    text: '2099-01-01',
    tone: 'expired',
    warning: 'Marked expired',
    trayText: 'Marked expired · Recorded expiry 2099-01-01'
  });
  assert.equal(
    popupExpiry({ expiry_flag: 'expired' }, today).warning,
    'Marked expired'
  );
  assert.equal(
    popupExpiry({ ...saved, barcode_expiry: '2026-11-01' }, today).warning,
    'Past barcode expiry'
  );
});

test('rejects impossible expiry dates and preserves GS1 month-end dates', () => {
  for (const value of ['261340', '260000', '260230', '270229']) {
    assert.equal(formatDate(value), null, value);
  }
  for (const value of [
    '02/29/2027',
    '2026-13-40',
    '2026-02-30T00:00:00Z',
    '2026-2-30',
    '02/30/26',
    '2026-02-20Tgarbage'
  ]) {
    assert.equal(parseDateToLocal(value), null, value);
    assert.equal(getExpiryStatus(value).flag, 'unknown', value);
  }
  assert.equal(formatDate('280200'), '02/29/2028');
  assert.equal(formatDate('270200'), '02/28/2027');
  assert.ok(parseDateToLocal('02/29/2028'));
  assert.ok(parseDateToLocal('2028-02-29T00:00:00Z'));
  assert.ok(parseDateToLocal('2028-02-29T23:00:00-05:00'));
  assert.throws(
    () => parseGS1Barcode('01006284510000201726134010LOT123'),
    /AI\(17\) expiry date is invalid/
  );
});

test('counts calendar days across daylight saving time', () => {
  const script = String.raw`
    import './apps/extension/shared/expiry-date.js';
    const today = new Date('2026-03-08T12:00:00-04:00');
    const values = ['2026-03-09', '2026-04-08', '2026-2-30'];
    console.log(JSON.stringify(values.map(value => globalThis.VaxLinkExpiryDate.getExpiryStatus(value, today))));
  `;
  const result = JSON.parse(
    execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: fileURLToPath(new URL('../..', import.meta.url)),
      env: { ...process.env, TZ: 'America/Toronto' },
      encoding: 'utf8'
    })
  );
  assert.deepEqual(
    result.map(({ flag, daysRemaining }) => [flag, daysRemaining]),
    [
      ['expiring_soon', 1],
      ['valid', 31],
      ['unknown', null]
    ]
  );
});

test('expiry displays use the written calendar day in every date format', () => {
  const { formatExpiryDate } = globalThis.VaxLinkExpiryDate;
  for (const [value, expected] of [
    ['04/05/2030', '2030-04-05'],
    ['2030-04-05T00:00:00+11:00', '2030-04-05'],
    [formatDate('300400'), '2030-04-30'],
    ['2030-04-30T23:59:59-08:00', '2030-04-30'],
    ['2030-04-31', ''],
    [null, '']
  ]) {
    assert.equal(formatExpiryDate(value), expected);
  }
});

test('the written expiry day remains valid until the local calendar moves past it', () => {
  const { expiredVaccineDate } = globalThis.VaxLinkExpiryDate;
  const vaccine = { nvc_lot_expiry: '2026-11-23T01:00:00Z' };
  assert.equal(expiredVaccineDate(vaccine, new Date(2026, 10, 23, 23, 59)), '');
  assert.equal(
    expiredVaccineDate(vaccine, new Date(2026, 10, 24)),
    vaccine.nvc_lot_expiry
  );
});

test('a saved dose with an elapsed catalogue date or a reference-only flag cannot write chart controls', () => {
  const notices = [];
  const { context } = createContentHarness({
    document: {
      querySelector() {
        assert.fail('Chart controls must not be read to fill this dose');
      }
    }
  });
  context.showVaxlinkToast = (notice) => notices.push(notice);
  for (const record of [
    {
      lot: 'TRAIN-EXPIRED',
      barcode_expiry: '2099-11-23',
      inventory_expiry: '2099-11-23',
      nvc_lot_expiry: '2000-11-23',
      expiry_flag: 'valid'
    },
    {
      lot: 'TRAIN-REFERENCE',
      reference_only: true,
      inventory_expiry: '2099-11-23'
    }
  ]) {
    const payload = context.buildAutofillPayloadFromQueueRecord(record);
    assert.equal(
      context.fillPanoramaImmunizationFields(payload).status,
      'expired'
    );
    assert.equal(context.fillPanoramaMultipleGridRow(0, payload), false);
  }
  assert.deepEqual(
    notices.map((notice) => notice.lot),
    ['TRAIN-EXPIRED', 'TRAIN-REFERENCE']
  );
  assert.equal(notices[0].expiry, '2000-11-23');
});
