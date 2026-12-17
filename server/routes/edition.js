// Panel admina: zakładka „Kolejna edycja” (montowana pod /api/admin/edition, tylko admin).
import { Router } from 'express';
import {
  DEFAULT_MULTIPLIER, SPECIALS_PHASES, WORDS_PHASES, addWord, listEditions, listSpecials, parseMultiplier, pastSong,
  removeEdition, removeSpecial, removeWord, setSpecial, updateSpecial, wordsWithHits,
} from '../game/edition.js';
import { advanceIfDue } from '../game/phases.js';
import { qualifiedCategories } from '../game/songs.js';
import { HttpError } from '../http-error.js';
import { manualTrack } from '../music/manual.js';

export const editionRouter = Router();

const currentPhase = (req) => advanceIfDue(req.app.locals.db, req.app.locals.clock.now());

const inPhases = (phases, code) => (req, _res, next) => next(phases.includes(currentPhase(req)) ? undefined : new HttpError(409, code));
const wordsOpen = inPhases(WORDS_PHASES, 'words_locked');
const specialsOpen = inPhases(SPECIALS_PHASES, 'specials_locked');

const paramId = (req) => {
  const id = /^\d+$/.test(req.params.id) ? Number(req.params.id) : NaN;
  if (!Number.isSafeInteger(id)) throw new HttpError(404, 'not_found');
  return id;
};

// Do wyboru: w fazie wyboru kategorii wszystkie aktywne (jeszcze nie wiadomo, które przejdą), później tylko te w grze.
const categoriesFor = (db, phase) =>
  phase === 'categories_select'
    ? db.prepare("SELECT id, name FROM categories WHERE status = 'active' ORDER BY id").all().map((r) => ({ id: r.id, name: r.name }))
    : qualifiedCategories(db).map((c) => ({ id: c.id, name: c.name }));

editionRouter.get('/', (req, res) => {
  const { db } = req.app.locals;
  const phase = currentPhase(req);
  res.json({
    phase,
    wordsEditable: WORDS_PHASES.includes(phase),
    words: wordsWithHits(db),
    specialsEditable: SPECIALS_PHASES.includes(phase),
    defaultMultiplier: DEFAULT_MULTIPLIER,
    categories: categoriesFor(db, phase).map((c) => ({ ...c, specials: listSpecials(db, c.id) })),
    editions: listEditions(db),
  });
});

editionRouter.post('/words', wordsOpen, (req, res) => {
  res.status(201).json(addWord(req.app.locals.db, req.body?.word));
});

editionRouter.delete('/words/:id', wordsOpen, (req, res) => {
  removeWord(req.app.locals.db, paramId(req));
  res.status(204).end();
});

editionRouter.get('/search', specialsOpen, async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2 || q.length > 100) throw new HttpError(400, 'bad_query');
    res.json({ tracks: await req.app.locals.music.search(q) });
  } catch (err) {
    next(err);
  }
});

// Utwór z wyszukiwarki ({ spotifyId }), wpisany ręcznie ({ manual }) albo z archiwum ({ pastSongId }).
async function requestedTrack(req) {
  const { db, music } = req.app.locals;
  const { spotifyId, manual, pastSongId } = req.body ?? {};
  if (manual !== undefined) {
    const track = manualTrack(manual);
    if (!track) throw new HttpError(400, 'bad_manual');
    return track;
  }
  if (pastSongId === undefined && (typeof spotifyId !== 'string' || spotifyId === '')) throw new HttpError(400, 'bad_body');
  const track = pastSongId !== undefined ? pastSong(db, pastSongId) : await music.getTrack(spotifyId);
  if (!track) throw new HttpError(400, 'unknown_track');
  return track;
}

editionRouter.post('/songs/:id', specialsOpen, async (req, res, next) => {
  try {
    const { db } = req.app.locals;
    const id = paramId(req);
    const multiplier = parseMultiplier(req.body?.multiplier === undefined ? DEFAULT_MULTIPLIER : req.body.multiplier);
    const track = await requestedTrack(req);
    // Po zapytaniu do Spotify faza lub lista kategorii mogły się już zmienić.
    const phase = currentPhase(req);
    if (!SPECIALS_PHASES.includes(phase)) throw new HttpError(409, 'specials_locked');
    if (!categoriesFor(db, phase).some((c) => c.id === id)) throw new HttpError(400, 'bad_category');
    res.status(201).json(setSpecial(db, id, track, multiplier));
  } catch (err) {
    next(err);
  }
});

editionRouter.patch('/specials/:id', specialsOpen, (req, res) => {
  res.json(updateSpecial(req.app.locals.db, paramId(req), parseMultiplier(req.body?.multiplier)));
});

editionRouter.delete('/specials/:id', specialsOpen, (req, res) => {
  removeSpecial(req.app.locals.db, paramId(req));
  res.status(204).end();
});

editionRouter.delete('/archive/:id', (req, res) => {
  removeEdition(req.app.locals.db, paramId(req));
  res.status(204).end();
});
