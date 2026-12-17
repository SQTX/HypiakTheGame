// Porównywanie nazw i utworów „na oko”: bez wielkości liter, polskich znaków i interpunkcji.

/** „Na WESELE!” → „na wesele”, „Łódź” → „lodz”. Litery innych alfabetów zostają. */
export function fold(text) {
  return String(text ?? '')
    .toLocaleLowerCase('pl')
    .replaceAll('ł', 'l')
    .normalize('NFD')
    .replace(/\p{M}+/gu, '')
    .normalize('NFC')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Dopisek w nawiasie albo po myślniku: inne wydanie tego samego utworu czy coś innego (remiks, część tytułu)?
const OTHER_SONG = /\b(remix\w*|remiks\w*|rework\w*|bootleg|mashup)\b/;
const PLAIN_MIX = /\b(original|album|single|radio|mono|stereo) mix\b/;
const RELEASE = /\b(remaster\w*|version|wersja|edit|extended|mono|stereo|acoustic|akustyczn\w*|unplugged|deluxe|anniversary|feat|ft|featuring|na zywo|koncert\w*)\b/;
const LIVE = /^((recorded )?live( (at|in|from|on|w|z|\d{4})\b.*)?|\d{4} live)$/; // nie „Live and Let Die”

function isRelease(note) {
  const t = fold(note);
  if (OTHER_SONG.test(t)) return false;
  if (/\bmix\b/.test(t)) return PLAIN_MIX.test(t);
  return RELEASE.test(t) || LIVE.test(t);
}

// Porównujemy bez spacji („R.E.M.” = „REM”); tytuł z samych symboli zostaje, jaki jest.
const compact = (text) => fold(text).replaceAll(' ', '') || String(text ?? '').trim();

/** Klucz utworu: tytuł bez dopisków wydania i gości + pierwszy wykonawca. */
export function songKey({ title, artists }) {
  let t = String(title ?? '').replace(/\s*[([]([^()[\]]*)[)\]]/g, (whole, note) => (isRelease(note) ? '' : whole));
  for (;;) {
    const suffix = /^(.*\S)\s+[-–—]\s+(.*)$/.exec(t);
    if (!suffix || !isRelease(suffix[2])) break;
    t = suffix[1];
  }
  t = t.replace(/\s(feat|ft|featuring)\b\.?\s.*?(?=\s[-–—([]|$)/i, '');
  const [artist] = String(artists ?? '').split(/,|&|;|\s(?:feat|ft|featuring)\b\.?\s/i);
  return `${compact(t) || compact(title)}|${compact(artist) || compact(artists)}`;
}
