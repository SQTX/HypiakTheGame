import assert from 'node:assert/strict';
import { test } from 'node:test';
import { safeNext } from '../public/js/safe-next.js';

const ORIGIN = 'https://hypiak.example';

test('safeNext przepuszcza tylko ścieżki tej samej strony', () => {
  const cases = [
    ['/', '/'],
    ['/admin.html?x=1', '/admin.html?x=1'],
    ['/admin.html#gracze', '/admin.html#gracze'],
    ['//evil.com', '/'],
    ['/\\evil.com', '/'],
    ['/\t/evil.com', '/'],
    ['/\n/evil.com', '/'],
    ['/ /evil.com', '/'],
    ['/\x00/evil.com', '/'],
    ['javascript:alert(1)', '/'],
    ['https://evil.com', '/'],
    [`${ORIGIN}/admin.html`, '/admin.html'],
    ['/login.html', '/'],
    ['/login.html?next=/admin.html', '/'],
    ['', '/'],
    [null, '/'],
    [undefined, '/'],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(safeNext(raw, ORIGIN), expected, `safeNext(${JSON.stringify(raw)})`);
  }
});

test('safeNext odrzuca wynik protokołowo-względny po normalizacji kropek w ścieżce', () => {
  const cases = [
    ['/.//evil.com', '/'],
    ['/a/..//evil.com', '/'],
    ['/%2e//evil.com', '/'],
    ['/%2E%2E//evil.com', '/'],
    ['/./\\evil.com', '/'],
    // zakodowane ukośniki zostają zwykłą ścieżką tej samej strony
    ['/%2F%2Fevil.com', '/%2F%2Fevil.com'],
  ];
  for (const [raw, expected] of cases) {
    assert.equal(safeNext(raw, ORIGIN), expected, `safeNext(${JSON.stringify(raw)})`);
  }
});

test('safeNext odrzuca zakodowany tabulator po dekodowaniu przez URLSearchParams', () => {
  const raw = new URLSearchParams('next=%2F%09%2Fevil.com').get('next');
  assert.equal(raw, '/\t/evil.com');
  assert.equal(safeNext(raw, ORIGIN), '/');
});
