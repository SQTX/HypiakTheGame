// Gala wyników (D17): oś czasu liczona z wyników i migawka dla podanej chwili.
// Bieżący moment wynika tylko z zegara serwera, a migawka zawiera wyłącznie to, co już odsłonięto.
import { getGame } from './phases.js';
import { computeResults, withPlaces } from './results.js';

export const STEP_MS = {
  intro: 6000,
  title: 4000,
  low: 7000, // miejsca 5 i 4
  bronze: 5000,
  silver: 5000,
  gold: 7000,
  table: 7000,
  podium3: 4000,
  podium2: 4000,
  podium1: 8000,
};

// Najlepsze miejsce widoczne na danym etapie kategorii.
const BEST_PLACE = { low: 4, bronze: 3, silver: 2, gold: 1, table: 1 };
const SONG_STEPS = [['low', [4, 5]], ['bronze', [3]], ['silver', [2]], ['gold', [1]]];
const PODIUM_PLACE = { podium3: 3, podium2: 2, podium1: 1 };
const LAST_SHOWN_PLACE = 5;

const cents = (x) => Math.round(x * 100);

/** Termin gali albo null. Ręczne zamknięcie gry już po terminie nie odsłania wyników bez odliczania. */
export function galaStart(db) {
  const { reveal } = getGame(db).schedule;
  if (!reveal) return null;
  const closed = db.prepare("SELECT at, by_user_id FROM phase_log WHERE to_phase = 'closed' ORDER BY id DESC LIMIT 1").get();
  if (closed?.by_user_id != null && Date.parse(closed.at) >= Date.parse(reveal)) return null;
  return reveal;
}

const playable = (results) => results.categories.filter((c) => c.songs.length > 0).map((c) => ({ ...c, songs: withPlaces(c.songs) }));

/** Etapy gali: { type, at (ms od startu), category? (indeks wśród kategorii z piosenkami) }. Puste etapy pomijamy. */
export function buildTimeline(results) {
  const steps = [];
  let at = 0;
  const push = (type, extra) => {
    steps.push({ type, at, ...extra });
    at += STEP_MS[type];
  };
  const categories = playable(results);
  if (categories.length === 0) return { steps, duration: 0 };

  push('intro');
  categories.forEach((c, category) => {
    push('title', { category });
    for (const [type, places] of SONG_STEPS) {
      if (c.songs.some((s) => places.includes(s.place))) push(type, { category });
    }
    push('table', { category });
  });
  const players = onPodium(withPlaces(results.players));
  for (const [type, place] of Object.entries(PODIUM_PLACE)) {
    if (players.some((p) => p.place === place)) push(type);
  }
  return { steps, duration: at };
}

const publicSong = (s) => ({
  place: s.place,
  track: s.track,
  submitters: s.submitters.map((u) => u.displayName),
  basePoints: s.basePoints,
  multiplier: s.multiplier,
  points: s.points,
  pointsPerSubmitter: s.pointsPerSubmitter,
});

// Podium: miejsca 1–3, ale tylko z punktami (gdy nikt nie zagłosował, wszyscy mieliby „1. miejsce”).
const onPodium = (ranked) => ranked.filter((p) => p.place <= 3 && cents(p.points) > 0);

// Stały kolor gracza: barwy rozłożone równo na kole, w kolejności kont.
function huesFor(players) {
  const ids = players.map((p) => p.userId).sort((a, b) => a - b);
  return new Map(ids.map((id, i) => [id, Math.round((i * 360) / ids.length)]));
}

// Tabela po `count` kategoriach; `gain` = punkty z ostatniej z nich (tylko gdy `withGain`).
function boardAfter(players, hues, categories, count, withGain) {
  const points = new Map(players.map((p) => [p.userId, 0]));
  const gain = new Map(points);
  categories.slice(0, count).forEach((c, i) => {
    for (const s of c.songs) {
      for (const u of s.submitters) {
        points.set(u.id, points.get(u.id) + s.pointsPerSubmitter);
        if (withGain && i === count - 1) gain.set(u.id, gain.get(u.id) + s.pointsPerSubmitter);
      }
    }
  });
  const rows = players
    .map((p) => ({ id: p.userId, name: p.displayName, hue: hues.get(p.userId), points: points.get(p.userId), gain: gain.get(p.userId) }))
    .sort((a, b) => cents(b.points) - cents(a.points) || a.id - b.id);
  return withPlaces(rows);
}

/** Co widać w grze w chwili `now`. */
export function gameGala(db, now) {
  const startsAt = galaStart(db);
  const base = { startsAt, serverNow: now.toISOString() };
  if (!startsAt) return { status: 'none', ...base };
  const start = Date.parse(startsAt);
  const elapsed = now.getTime() - start;
  if (elapsed < 0) return { status: 'waiting', ...base };

  const results = computeResults(db);
  const { steps, duration } = buildTimeline(results);
  const categories = playable(results);
  const hues = huesFor(results.players);
  const board = (count, withGain = false) => boardAfter(results.players, hues, categories, count, withGain);
  const podium = (best) => onPodium(board(categories.length)).filter((p) => p.place >= best);

  if (elapsed >= duration) {
    return {
      status: 'done',
      ...base,
      step: steps.length,
      type: 'done',
      nextAt: null,
      category: null,
      songs: [],
      board: board(categories.length),
      podium: podium(1),
      categories: categories.map((c) => ({ name: c.name, songs: c.songs.map(publicSong) })),
    };
  }

  const index = steps.findLastIndex((s) => s.at <= elapsed);
  const { type, category } = steps[index];
  const inCategory = category !== undefined;
  const finished = inCategory ? category + (type === 'table' ? 1 : 0) : type === 'intro' ? 0 : categories.length;
  const best = BEST_PLACE[type];
  return {
    status: 'live',
    ...base,
    step: index,
    type,
    nextAt: new Date(start + (steps[index + 1]?.at ?? duration)).toISOString(),
    category: inCategory ? { number: category + 1, total: categories.length, name: categories[category].name } : null,
    songs: best ? categories[category].songs.filter((s) => s.place >= best && s.place <= LAST_SHOWN_PLACE).map(publicSong) : [],
    board: board(finished, type === 'table'),
    podium: PODIUM_PLACE[type] ? podium(PODIUM_PLACE[type]) : [],
  };
}
