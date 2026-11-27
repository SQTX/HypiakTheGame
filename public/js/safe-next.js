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
    return url.pathname + url.search + url.hash;
  } catch {
    return '/';
  }
}
