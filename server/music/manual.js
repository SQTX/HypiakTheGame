import { createHash } from 'node:crypto';

// Piosenka wpisana ręcznie (gdy nie ma jej w wyszukiwarce): wykonawca + tytuł.
// Identyfikator jest wyliczany z znormalizowanych pól, więc dwie osoby wpisujące tę samą
// piosenkę (wielkość liter i spacje bez znaczenia) dostają ten sam utwór — działa podział punktów (D7).

export const MANUAL_MAX = 100;

const clean = (value) => (typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/g, ' ') : '');

export function manualTrack(input) {
  const { artist, title } = input && typeof input === 'object' ? input : {};
  const a = clean(artist);
  const t = clean(title);
  if (!a || a.length > MANUAL_MAX || !t || t.length > MANUAL_MAX) return null;
  const key = `${a.toLocaleLowerCase('pl')}\n${t.toLocaleLowerCase('pl')}`;
  const id = `manual-${createHash('sha256').update(key).digest('hex').slice(0, 20)}`;
  return { spotifyId: id, title: t, artists: a, album: null, year: null, coverUrl: null };
}
