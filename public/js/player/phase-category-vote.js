// Faza 2 — gracz ocenia cudze kategorie: 0 / 1 / 3 pkt. Każde stuknięcie zapisuje się od razu
// (optymistycznie; przy błędzie wracamy do poprzedniej wartości). Licznik „Oceniono X z Y” pochodzi
// z serwera (progress w /api/state), więc liczy też świadomie dane „0” i zgadza się po przeładowaniu.

import { errorMessage, errorView, h, loadingView, messageCard, toast } from '../ui.js';

const POINTS = [0, 1, 3];

const ERRORS = {
  bad_category: 'Tej kategorii nie ma już w grze. Wczytano aktualną listę.',
  bad_points: 'Nieprawidłowa liczba punktów.',
};

export function mount(container, ctx) {
  const load = () => {
    container.replaceChildren(loadingView());
    ctx
      .api('GET', '/api/category-votes')
      .then(({ categories }) => {
        if (!ctx.signal.aborted) renderList(container, ctx, categories, load);
      })
      .catch((err) => {
        if (!ctx.signal.aborted && !err.handled) container.replaceChildren(errorView(err, load));
      });
  };
  load();
}

function renderList(container, ctx, categories, reload) {
  const intro = h(
    'div',
    { class: 'intro' },
    h('h1', { class: 'intro__title' }, 'Oceń kategorie'),
    h(
      'p',
      { class: 'muted' },
      'Przyznaj każdej kategorii 0, 1 lub 3 punkty. Autorzy są ukryci, a Twoich kategorii tu nie ma. ',
      'Wybór zapisuje się od razu i do końca fazy możesz go zmieniać.',
    ),
  );

  if (categories.length === 0) {
    container.replaceChildren(
      h('section', { class: 'stack' }, intro, messageCard({ title: 'Nie ma kategorii do oceny', text: 'Inni gracze nie zgłosili jeszcze żadnej kategorii.' })),
    );
    return;
  }

  const progress = createProgress(ctx.state.progress);
  const syncProgress = debounce(async () => {
    try {
      const state = await ctx.api('GET', '/api/state');
      if (ctx.signal.aborted) return;
      if (state.phase !== ctx.state.phase) ctx.refresh();
      else progress.set(state.progress);
    } catch {
      // licznik to tylko podpowiedź — przy błędzie sieci zostaje poprzednia wartość
    }
  }, 400);

  const list = h(
    'ul',
    { class: 'card-list' },
    categories.map((cat) =>
      createCard(cat, ctx.signal, async (points) => {
        try {
          await ctx.api('PUT', `/api/category-votes/${cat.id}`, { points });
          if (!ctx.signal.aborted) syncProgress();
          return true;
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return false;
          toast(`Nie zapisano oceny. ${errorMessage(err, ERRORS)}`, { type: 'error', duration: 5000 });
          if (err.code === 'bad_category') reload();
          return false;
        }
      }),
    ),
  );

  container.replaceChildren(h('section', { class: 'stack' }, intro, progress.el, list));
}

function createProgress(initial) {
  const count = h('strong', null);
  const bar = h('progress', { class: 'progress', max: 1, value: 0 });
  const el = h('div', { class: 'progress-block' }, h('p', null, 'Oceniono ', count), bar);
  const set = (p) => {
    if (!p) return;
    count.textContent = `${p.voted} z ${p.total}`;
    bar.max = Math.max(1, p.total);
    bar.value = p.voted;
  };
  set(initial);
  return { el, set };
}

let uid = 0;

function createCard(cat, signal, save) {
  const titleId = `cv-${++uid}`;
  // null = jeszcze nie ocenione (0 pkt to też ocena — liczy się dopiero po kliknięciu).
  let confirmed = POINTS.includes(cat.myPoints) ? cat.myPoints : null;
  let shown = confirmed;
  let queue = Promise.resolve();

  const buttons = POINTS.map((points) =>
    h(
      'button',
      { type: 'button', class: 'segmented__option', role: 'radio', dataset: { points }, onclick: () => choose(points) },
      h('span', { class: 'segmented__value' }, String(points)),
      h('span', { class: 'segmented__unit' }, 'pkt'),
    ),
  );
  let card = null;
  const paint = () => {
    buttons.forEach((b, i) => {
      const on = Number(b.dataset.points) === shown;
      b.setAttribute('aria-checked', String(on));
      b.tabIndex = on || (shown === null && i === 0) ? 0 : -1;
    });
    card?.classList.toggle('vote-card--unrated', shown === null);
  };

  // Zapisy jednej karty idą po kolei, więc szybkie stuknięcia nie zapiszą się w złej kolejności.
  // Po zastąpieniu widoku (signal przerwany) nic już nie kolejkujemy ani nie wysyłamy.
  function choose(points) {
    if (signal.aborted) return;
    shown = points;
    paint();
    queue = queue.then(async () => {
      if (signal.aborted) return;
      const ok = await save(points);
      if (ok) confirmed = points;
      else if (shown === points) {
        shown = confirmed;
        paint();
      }
    });
  }

  const group = h('div', { class: 'segmented', role: 'radiogroup', 'aria-labelledby': titleId, onkeydown: onKey }, buttons);
  function onKey(e) {
    const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!step) return;
    e.preventDefault();
    const from = shown === null ? (step > 0 ? -1 : 0) : POINTS.indexOf(shown);
    const next = POINTS[(from + step + POINTS.length) % POINTS.length];
    choose(next);
    buttons[POINTS.indexOf(next)].focus();
  }

  card = h(
    'li',
    { class: 'card vote-card' },
    h('h2', { id: titleId, class: 'vote-card__title' }, cat.name),
    cat.description && h('p', { class: 'vote-card__desc muted' }, cat.description),
    group,
    h('p', { class: 'vote-card__hint muted small' }, 'Nie oceniono — wybierz 0, 1 lub 3 pkt'),
  );
  paint();
  return card;
}

function debounce(fn, ms) {
  let t = null;
  return () => {
    clearTimeout(t);
    t = setTimeout(fn, ms);
  };
}
