import { test } from 'node:test';
import assert from 'node:assert/strict';
import { toCsv, formatNumber } from '../server/csv.js';

const cols = [{ key: 'a', header: 'A' }, { key: 'b', header: 'B' }];

test('toCsv: BOM, semicolons, CRLF, plain fields unquoted', () => {
  assert.equal(toCsv([{ a: 'x', b: 2 }, { a: null, b: undefined }], cols), '﻿A;B\r\nx;2\r\n;\r\n');
});

test('toCsv: quotes fields with ; " CR LF and doubles inner quotes (B8)', () => {
  const out = toCsv([{ a: 'Zażółć; "gęślą"\njaźń', b: 'a\rb' }, { a: 'say "hi"', b: 'ok' }], cols);
  assert.equal(out, '﻿A;B\r\n"Zażółć; ""gęślą""\njaźń";"a\rb"\r\n"say ""hi""";ok\r\n');
});

test('toCsv: header is quoted when needed, empty rows give header only', () => {
  assert.equal(toCsv([], [{ key: 'a', header: 'x;y' }]), '﻿"x;y"\r\n');
});

test('formatNumber: integers as-is, fractions to 2 decimals with comma', () => {
  assert.equal(formatNumber(7), '7');
  assert.equal(formatNumber(0), '0');
  assert.equal(formatNumber(3.5), '3,5');
  assert.equal(formatNumber(4 / 3), '1,33');
  assert.equal(formatNumber(2.999), '3');
});

test('toCsv: formula injection guard prefixes strings only', () => {
  const one = (a) => toCsv([{ a }], [{ key: 'a', header: 'A' }]).split('\r\n')[1];
  assert.equal(one('=1+1'), "'=1+1");
  assert.equal(one('-x'), "'-x");
  for (const c of ['+', '@', '\t']) assert.equal(one(`${c}x`), `'${c}x`);
  assert.equal(one('=a;b'), '"\'=a;b"');
  assert.equal(one('plain'), 'plain');
  assert.equal(one(-5), '-5');
  assert.equal(one('a=b'), 'a=b');
});
