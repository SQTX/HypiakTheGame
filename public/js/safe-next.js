// Bezpieczny cel przekierowania po logowaniu (?next=). Czysta funkcja — testowana w test/safe-next.test.js.
// Przepuszcza tylko ścieżki tej samej strony; wszystko inne (obce domeny, „//host”, „/\host”, znaki sterujące
// i białe znaki, które przeglądarka po cichu usuwa, schematy typu javascript:, sama strona logowania) → '/'.

// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\x00-\x20\\]/;

export function safeNext(raw, origin) {
  if (typeof raw !== 'string' || raw === '' || FORBIDDEN.test(raw)) return '/';
  try {
    const url = new URL(raw, origin);
    if (url.origin !== origin || url.pathname.startsWith('/login.html')) return '/';
    const out = url.pathname + url.search + url.hash;
    // Normalizacja kropek („/.//x”, „/a/..//x”, „/%2e//x”) potrafi dać „//host” — to adres protokołowo-względny.
    if (out[0] !== '/' || out[1] === '/' || out[1] === '\\') return '/';
    return out;
  } catch {
    return '/';
  }
}
