/**
 * Real-scanner output formats seen in clinics (issues #16/#9 "vaccine did not
 * scan"). Hardware 2D scanners commonly prepend an AIM symbology identifier
 * ("]" + letter + digit: ]C1 GS1-128, ]d2 GS1 DataMatrix, ]Q3 GS1 QR, ]e0
 * GS1 DataBar) and append CR/LF. GS1 AI(17) dates may use day "00" meaning
 * "last day of the month".
 *
 * GTIN-led payloads used to survive AIM prefixes only by accident (the parser
 * re-anchors on the first "01"); lot-only payloads — the HB lot-only clinic
 * flow — have no "01" and threw outright until the prefix strip was
 * generalized beyond ]C1.
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseGS1Barcode,
  parseInputData,
  formatDate
} from '../extension/popup-parser.js';

const GS = String.fromCharCode(0x1d);
// 01 + GTIN, 17 + expiry, 10 + lot (lot last, no GS needed).
const GTIN_LED = `01006284510000201726123110ABCD34`;

test('AIM prefixes on GTIN-led barcodes parse identically', () => {
  const plain = parseGS1Barcode(GTIN_LED);
  for (const prefix of [']C1', ']d2', ']Q3', ']e0']) {
    const parsed = parseGS1Barcode(`${prefix}${GTIN_LED}`);
    assert.deepEqual(
      parsed,
      plain,
      `prefix ${prefix} must not change the parse`
    );
  }
  assert.equal(plain.gtin, '00628451000020');
  assert.equal(plain.lot, 'ABCD34');
});

test('a GTIN can stand alone or precede a separator and expiry', () => {
  const gtin = '0100012345678905';
  assert.equal(parseGS1Barcode(gtin).gtin, '00012345678905');
  assert.equal(parseGS1Barcode(`${gtin}${GS}17251201`).expiry, '12/01/2025');
});

test('a scan with conflicting product identifiers is rejected', () => {
  for (const scan of [
    '(01)00012345600012(01)00012345600029(10)LOT',
    '0100012345600012010001234560002910LOT'
  ]) {
    assert.throws(() => parseGS1Barcode(scan), {
      barcodeReason: 'invalid_gtin'
    });
  }
});

test('lot-only scans parse even when the lot contains "01"', () => {
  // The 01 re-anchor heuristic used to fire on the "01" inside Y016312 and
  // truncate the payload to "016312" → "AI(01) GTIN incomplete".
  assert.equal(parseGS1Barcode('10Y016312').lot, 'Y016312');
  assert.equal(parseGS1Barcode('10AB01CD').lot, 'AB01CD');
});

test('AI-like text inside a final lot does not create serial or expiry fields', () => {
  for (const lot of ['AHAVC219AC', 'Z012217', 'LOT17270827X']) {
    for (const prefix of ['', ']d2', '010062845100002017280531']) {
      for (const suffix of ['', GS, '\r\n']) {
        const parsed = parseInputData(`${prefix}10${lot}${suffix}`);
        assert.equal(parsed.lot, lot);
        assert.equal(parsed.serial, null);
        assert.equal(
          parsed.expiry,
          prefix.startsWith('01') ? '05/31/2028' : null
        );
      }
    }
  }
});

test('a separator terminates an AI-like lot before a real serial or expiry', () => {
  for (const lot of ['AHAVC219AC', 'Z012217']) {
    for (const separator of [GS, '\t']) {
      const parsed = parseInputData(
        `010062845100002010${lot}${separator}17280827${separator}21SER123`
      );
      assert.equal(parsed.lot, lot);
      assert.equal(parsed.expiry, '08/27/2028');
      assert.equal(parsed.serial, 'SER123');
    }
  }
});

test('a packaging component number never supplies lot, serial, or expiry', () => {
  for (const component of [
    'PART10LOT',
    'PART17280827',
    'PART21SERIAL',
    'PART(10)LOT',
    'PART(243)MORE(10)LOT'
  ]) {
    const parsed = parseInputData(`]d20100628451000020243${component}`);
    assert.equal(parsed.gtin, '00628451000020');
    assert.equal(parsed.packagingComponent, true);
    assert.equal(parsed.lot, null);
    assert.equal(parsed.serial, null);
    assert.equal(parsed.expiry, null);
  }
});

test('an unsupported field cannot supply a lot after packaging data', () => {
  const parser = globalThis.VaxLinkGS1Parser;
  for (const input of [
    '(243)A(99)10FALSE',
    '(01)00628451000020(243)A(99)10FALSE',
    '243A' + GS + '9910FALSE',
    '0100628451000020243A' + GS + '9910FALSE'
  ]) {
    for (const prefix of ['', ']d2']) {
      const raw = prefix + input;
      const parsed = parseInputData(raw);
      assert.equal(parsed.lot, null, raw);
      assert.equal(parsed.packagingComponent, true, raw);
      assert.equal(parser.missingLotReason(raw, parsed), 'packaging_component');
    }
  }
});

test('lot and serial use their actual field boundaries', () => {
  for (const [raw, lot, serial] of [
    ['(10)LOT(21)SERIAL', 'LOT', 'SERIAL'],
    ['(21)SERIAL10FALSE', null, 'SERIAL10FALSE'],
    ['21SERIAL10FALSE', null, 'SERIAL10FALSE'],
    ['21SERIAL10FALSE' + GS + '10REALLOT', 'REALLOT', 'SERIAL10FALSE'],
    ['(100)10FALSE(21)SERIAL', null, 'SERIAL'],
    ['(99)10FALSE=(10)REALLOT', 'REALLOT', null],
    ['010062845100002099TEXT10FALSE', null, null]
  ]) {
    const parsed = parseInputData(raw);
    assert.equal(parsed.lot, lot, raw);
    assert.equal(parsed.serial, serial, raw);
  }
});

test('explicit GS1 field boundaries preserve a real lot after packaging data', () => {
  const inputs = [
    '0100628451000020243PART' + GS + '9910FALSE' + GS + '10REALLOT',
    '(01)00628451000020(243)PART(99)10FALSE(10)REALLOT',
    `010062845100002021SERIAL${GS}243PART10FALSE${GS}10REALLOT`,
    `0100628451000020240OTHER${GS}243PART10FALSE${GS}10REALLOT`,
    '(01)00628451000020(21)SERIAL(243)PART10FALSE(10)REALLOT',
    ']d2(01)00628451000020(243)PART10FALSE(10)REALLOT',
    '(01)00628451000020(240)OTHER(243)PART10FALSE(10)REALLOT'
  ];
  for (const input of inputs) {
    const parsed = parseInputData(input);
    assert.equal(parsed.packagingComponent, true);
    assert.equal(parsed.lot, 'REALLOT');
  }
});

test('AIM-prefixed lot-only barcode parses (HB lot-only flow)', () => {
  for (const prefix of [']d2', ']Q3', ']C1']) {
    const parsed = parseGS1Barcode(`${prefix}10Y016312`);
    assert.equal(
      parsed.lot,
      'Y016312',
      `lot-only scan with ${prefix} prefix must parse`
    );
  }
});

test('AIM-prefixed expiry+lot barcode parses', () => {
  const parsed = parseGS1Barcode(`]d217271200${GS}10Y020519`);
  assert.equal(parsed.lot, 'Y020519');
  assert.equal(parsed.expiry, '12/31/2027');
});

test('trailing CR/LF scanner suffix does not corrupt the lot', () => {
  const parsed = parseGS1Barcode(`${GTIN_LED}\r\n`);
  assert.equal(parsed.lot, 'ABCD34');
});

test('garbage prefix before a full GTIN still re-anchors', () => {
  const parsed = parseGS1Barcode(`XX${GTIN_LED}`);
  assert.equal(parsed.gtin, '00628451000020');
  assert.equal(parsed.lot, 'ABCD34');
});

test('GS1 day-00 expiry resolves to the last day of the month', () => {
  assert.equal(formatDate('270200'), '02/28/2027');
  assert.equal(formatDate('280200'), '02/29/2028'); // leap year
  assert.equal(formatDate('261100'), '11/30/2026');
  const parsed = parseGS1Barcode(`010062845100002017270200${GS}10ABC123`);
  assert.equal(parsed.expiry, '02/28/2027');
});

test('parseInputData routes an AIM-prefixed scan to the GS1 parser', () => {
  const parsed = parseInputData(`]d2${GTIN_LED}`);
  assert.equal(parsed.gtin, '00628451000020');
  assert.equal(parsed.lot, 'ABCD34');
});
