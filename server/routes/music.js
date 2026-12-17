import { Router } from 'express';
import { requireUser } from '../auth.js';
import { withMultipliers } from '../game/edition.js';
import { requirePhase } from '../game/phases.js';
import { HttpError } from '../http-error.js';

export const musicRouter = Router();

musicRouter.get('/music/search', requireUser, requirePhase('songs_submit'), async (req, res, next) => {
  try {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    if (q.length < 2 || q.length > 100) throw new HttpError(400, 'bad_query');
    const tracks = await req.app.locals.music.search(q);
    // Z podaną kategorią: oznaczenie piosenek, które admin punktuje w niej inaczej.
    const category = Number(req.query.category);
    res.json({ tracks: Number.isInteger(category) ? withMultipliers(req.app.locals.db, category, tracks) : tracks });
  } catch (err) {
    next(err);
  }
});
