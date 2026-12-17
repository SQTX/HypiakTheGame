// Ekran gracza: wczytuje /api/state, rysuje nagłówek i montuje widok bieżącej fazy.
//
// Kontrakt widoku fazy (moduł w public/js/player/):
//   export function mount(container, ctx)
//     container — pusty <main>, widok wypełnia go sam;
//     ctx.state   — odpowiedź GET /api/state (user, phase, endsAt, serverNow, progress, settings, revealAt);
//     ctx.api     — jak api() z /js/api.js, ale błąd 409 wrong_phase sam przeładowuje stan
//                   (taki błąd ma err.handled === true — widok wtedy nic nie pokazuje);
//     ctx.refresh — ponownie wczytuje stan i przerysowuje cały ekran;
//     ctx.signal  — AbortSignal przerwany, gdy widok jest zastępowany (zatrzymaj timery, ignoruj spóźnione odpowiedzi).

import { api } from '../api.js';
import { PHASE_LABELS, countdown, errorView, formatDate, formatRemaining, h, loadingView, syncClock, toast } from '../ui.js';
import * as categories from './phase-categories.js';
import * as categoryVote from './phase-category-vote.js';
import * as ranking from './phase-ranking.js';
import { clearRankingDrafts } from './phase-ranking.js';
import * as songs from './phase-songs.js';
import * as waiting from './phase-waiting.js';

const VIEWS = {
  setup: waiting,
  categories_submit: categories,
  categories_vote: categoryVote,
  categories_select: waiting,
  songs_submit: songs,
  songs_vote: ranking,
  closed: waiting,
};

const root = document.getElementById('app');
let current = null; // { state, controller, loadedAt }
let pending = null;

async function phaseApi(method, path, body, opts) {
  try {
    return await api(method, path, body, opts);
  } catch (err) {
    if (err.code === 'wrong_phase') {
      err.handled = true;
      toast('Faza gry właśnie się zmieniła.', { type: 'info' });
      refresh();
    }
    throw err;
  }
}

function refresh() {
  pending ??= api('GET', '/api/state')
    .then(render)
    .catch((err) => {
      if (err.handled) return;
      if (current) toast('Nie udało się odświeżyć stanu gry.', { type: 'error' });
      else root.replaceChildren(h('main', { class: 'container' }, errorView(err, refresh)));
    })
    .finally(() => {
      pending = null;
    });
  return pending;
}

function render(state) {
  current?.controller.abort();
  const controller = new AbortController();
  current = { state, controller, loadedAt: Date.now() };
  syncClock(state.serverNow);

  const ctx = { state, api: phaseApi, refresh, signal: controller.signal };
  const main = h('main', { class: 'container', id: 'main' });
  root.replaceChildren(renderHeader(state, ctx), main);
  const view = VIEWS[state.phase] ?? waiting;
  try {
    view.mount(main, ctx);
  } catch (err) {
    console.error('[hypiak] view', err);
    main.replaceChildren(errorView(err, refresh));
  }
}

function renderHeader({ user, phase, endsAt }, { signal }) {
  let timeBlock = null;
  if (endsAt) {
    const left = h('strong', null);
    timeBlock = h(
      'p',
      { class: 'phase-bar__time', title: `Termin: ${formatDate(endsAt)}` },
      'Koniec za ',
      left,
      h('span', { class: 'phase-bar__date' }, formatDate(endsAt)),
    );
    countdown(left, endsAt, {
      signal,
      render: (el, ms) => {
        el.textContent = ms > 0 ? formatRemaining(ms) : 'chwilę…';
      },
      onEnd: () => refreshAfterDeadline(signal, phase, endsAt),
    });
  }

  return h(
    'header',
    { class: 'app-header' },
    h(
      'div',
      { class: 'app-header__inner' },
      h(
        'div',
        { class: 'app-header__top' },
        h(
          'div',
          { class: 'app-header__id' },
          h('a', { href: '/', class: 'brand' }, 'Hypiak The Game'),
          h('span', { class: 'app-header__user' }, user.displayName),
        ),
        h(
          'nav',
          { class: 'app-header__nav', 'aria-label': 'Konto' },
          user.isAdmin && h('a', { href: '/admin.html', class: 'btn btn--ghost btn--sm' }, 'Panel admina'),
          h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: logout }, 'Wyloguj'),
        ),
      ),
      h(
        'div',
        { class: 'phase-bar' },
        h('p', { class: 'phase-bar__label' }, PHASE_LABELS[phase] ?? phase),
        timeBlock,
      ),
    ),
  );
}

// Po upływie terminu serwer przełącza fazę przy najbliższym żądaniu: sprawdź po 1,5 s, a jeśli faza
// (i termin) się nie zmieniły — jeszcze raz po 10 s. Oba timery giną razem z widokiem (signal).
function refreshAfterDeadline(signal, phase, endsAt) {
  let timer = null;
  const attempt = (delay, last) => {
    timer = setTimeout(async () => {
      try {
        const state = await api('GET', '/api/state');
        if (signal.aborted) return;
        if (state.phase !== phase || state.endsAt !== endsAt) render(state);
        else if (!last) attempt(10_000, true);
      } catch (err) {
        if (!signal.aborted && !err.handled && !last) attempt(10_000, true);
      }
    }, delay);
  };
  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  attempt(1500, false);
}

async function logout(event) {
  event.currentTarget.disabled = true;
  try {
    await api('POST', '/api/logout');
  } catch {
    // i tak przechodzimy do logowania — sesja po stronie serwera wygaśnie sama
  }
  clearRankingDrafts();
  location.replace('/login.html');
}

// Po powrocie do karty (telefon odłożony na kilka dni) sprawdź, czy nie zmieniła się faza albo termin gali.
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState !== 'visible' || !current || pending) return;
  if (Date.now() - current.loadedAt < 60_000) return;
  try {
    const state = await api('GET', '/api/state');
    if (state.phase !== current.state.phase || state.revealAt !== current.state.revealAt) render(state);
    else {
      syncClock(state.serverNow);
      current.loadedAt = Date.now();
    }
  } catch {
    // brak sieci — spróbujemy przy następnym powrocie
  }
});

root.replaceChildren(h('main', { class: 'container' }, loadingView()));
refresh();
