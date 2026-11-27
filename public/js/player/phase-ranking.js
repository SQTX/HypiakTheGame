// Faza 4 — gracz układa ranking cudzych piosenek w każdej kategorii (własne są już wykluczone przez serwer).
// Punkty za miejsce wg D8: 1. = X+2, potem X−1 … 1 (X = długość listy). Zmiana kolejności: przeciąganie
// (SortableJS, uchwyt .drag) albo przyciski ▲/▼. „Zapisz ranking” wysyła kolejność; niezapisane zmiany ostrzegają przy wyjściu.

import Sortable from '/vendor/sortable.esm.js';
import { errorMessage, errorView, h, loadingView, messageCard, toast, trackCover, trackMeta } from '../ui.js';

const ERRORS = {
  bad_ranking: 'Ranking jest nieprawidłowy (lista piosenek mogła się zmienić). Wczytano aktualną listę.',
  bad_category: 'Tej kategorii nie ma już w grze. Wczytano aktualną listę.',
};

/** Kopia rankPoints z serwera (D8). */
const rankPoints = (x) => Array.from({ length: x }, (_, i) => (i === 0 ? x + 2 : x - i));

export function mount(container, ctx) {
  let render = null; // AbortController bieżącego rysowania (sprząta Sortable i beforeunload przy przeładowaniu)
  const load = () => {
    render?.abort();
    render = new AbortController();
    const local = render;
    const onAbort = () => local.abort();
    ctx.signal.addEventListener('abort', onAbort, { once: true });
    local.signal.addEventListener('abort', () => ctx.signal.removeEventListener('abort', onAbort), { once: true });
    container.replaceChildren(loadingView());
    ctx
      .api('GET', '/api/rankings')
      .then(({ categories }) => {
        if (!local.signal.aborted) renderList(container, { ...ctx, signal: local.signal }, categories, load);
      })
      .catch((err) => {
        if (!local.signal.aborted && !err.handled) container.replaceChildren(errorView(err, load));
      });
  };
  load();
}

function renderList(container, ctx, categories, reload) {
  const intro = h(
    'div',
    { class: 'intro' },
    h('h1', { class: 'intro__title' }, 'Ułóż rankingi'),
    h('p', { class: 'muted' }, 'W każdej kategorii ustaw piosenki od najlepszej. Twoich własnych piosenek tu nie ma. Ranking zapisz osobno dla każdej kategorii.'),
  );
  if (categories.length === 0) {
    container.replaceChildren(
      h('section', { class: 'stack' }, intro, messageCard({ title: 'Nie ma nic do oceny', text: 'W żadnej kategorii nie ma cudzych piosenek.' })),
    );
    return;
  }

  const summary = h('strong', null);
  const bar = h('progress', { class: 'progress', max: 1, value: 0 });
  const sections = [];
  const updateSummary = () => {
    const done = sections.filter((s) => s.isSaved()).length;
    summary.textContent = `${done} z ${sections.length}`;
    bar.max = Math.max(1, sections.length);
    bar.value = done;
  };

  const beforeUnload = (e) => {
    if (sections.some((s) => s.isDirty())) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', beforeUnload);
  ctx.signal.addEventListener('abort', () => window.removeEventListener('beforeunload', beforeUnload), { once: true });

  for (const cat of categories) sections.push(createSection(cat, ctx, { onChange: updateSummary, onGone: reload }));
  updateSummary();

  container.replaceChildren(
    h(
      'section',
      { class: 'stack' },
      intro,
      h('div', { class: 'progress-block' }, h('p', null, 'Zapisano ', summary), bar),
      h('div', { class: 'stack' }, sections.map((s) => s.el)),
    ),
  );
}

function createSection(cat, ctx, { onChange, onGone }) {
  const { signal } = ctx;
  const songs = new Map(cat.songs.map((t) => [t.spotifyId, t]));
  let saved = Boolean(cat.saved);
  let order = cat.songs.map((t) => t.spotifyId);
  let savedOrder = order.join('\n');
  let saving = false;

  const badge = h('span', { class: 'badge' });
  const dirtyBadge = h('span', { class: 'badge badge--accent', hidden: true }, 'niezapisane zmiany');
  const list = h('ol', { class: 'rank-list' });
  const saveBtn = h('button', { type: 'button', class: 'btn btn--primary btn--block', onclick: save }, 'Zapisz ranking');

  const isDirty = () => order.join('\n') !== savedOrder;
  const isSaved = () => saved && !isDirty();

  function paintBadges() {
    const ok = saved;
    badge.textContent = ok ? 'zapisano' : 'do zrobienia';
    badge.className = ok ? 'badge badge--ok' : 'badge badge--danger';
    dirtyBadge.hidden = !isDirty();
    saveBtn.disabled = saving || (saved && !isDirty());
  }

  function paintRows() {
    const pts = rankPoints(order.length);
    order.forEach((id, i) => {
      const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
      row.querySelector('.rank-row__pos').textContent = `${i + 1}.`;
      row.querySelector('.rank-row__pts').textContent = `${pts[i]} pkt`;
      row.querySelector('.move-up').disabled = i === 0;
      row.querySelector('.move-down').disabled = i === order.length - 1;
    });
  }

  function changed() {
    paintRows();
    paintBadges();
    onChange();
  }

  function move(id, delta) {
    const i = order.indexOf(id);
    const j = i + delta;
    if (j < 0 || j >= order.length) return;
    [order[i], order[j]] = [order[j], order[i]];
    const row = list.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (delta < 0) row.previousElementSibling.before(row);
    else row.nextElementSibling.after(row);
    changed();
    const same = row.querySelector(delta < 0 ? '.move-up' : '.move-down');
    (same.disabled ? row.querySelector(delta < 0 ? '.move-down' : '.move-up') : same).focus();
  }

  for (const id of order) {
    const t = songs.get(id);
    list.append(
      h(
        'li',
        { class: 'rank-row', dataset: { id } },
        h('button', { type: 'button', class: 'drag', 'aria-label': 'Przeciągnij' }, '⠿'),
        h('span', { class: 'rank-row__pos' }),
        trackCover(t),
        h('span', { class: 'track-row__text' }, h('span', { class: 'track-row__title' }, t.title), h('span', { class: 'muted small' }, trackMeta(t))),
        h(
          'span',
          { class: 'rank-row__side' },
          h('span', { class: 'rank-row__pts badge badge--accent' }),
          h(
            'span',
            { class: 'rank-row__moves' },
            h('button', { type: 'button', class: 'move move-up', 'aria-label': `Przesuń „${t.title}” wyżej`, onclick: () => move(id, -1) }, '▲'),
            h('button', { type: 'button', class: 'move move-down', 'aria-label': `Przesuń „${t.title}” niżej`, onclick: () => move(id, 1) }, '▼'),
          ),
        ),
      ),
    );
  }

  const sortable = Sortable.create(list, {
    handle: '.drag',
    animation: 150,
    delay: 120,
    delayOnTouchOnly: true,
    touchStartThreshold: 4,
    ghostClass: 'rank-row--ghost',
    onEnd: () => {
      order = [...list.children].map((li) => li.dataset.id);
      changed();
    },
  });
  signal.addEventListener('abort', () => sortable.destroy(), { once: true });

  async function save() {
    if (saving) return;
    saving = true;
    const sent = [...order];
    saveBtn.textContent = 'Zapisywanie…';
    paintBadges();
    try {
      await ctx.api('PUT', `/api/rankings/${cat.id}`, { order: sent });
      if (signal.aborted) return;
      saved = true;
      savedOrder = sent.join('\n');
      toast('Zapisano ranking');
    } catch (err) {
      if (signal.aborted || err.handled) return;
      toast(`Nie zapisano rankingu. ${errorMessage(err, ERRORS)}`, { type: 'error', duration: 5000 });
      if (err.code === 'bad_ranking' || err.code === 'bad_category') onGone();
    } finally {
      saving = false;
      if (!signal.aborted) {
        saveBtn.textContent = 'Zapisz ranking';
        changed();
      }
    }
  }

  paintRows();
  paintBadges();

  const el = h(
    'details',
    { class: 'card rank-section', open: !saved },
    h('summary', { class: 'rank-section__head' }, h('span', { class: 'rank-section__name' }, cat.name), dirtyBadge, badge),
    cat.description && h('p', { class: 'vote-card__desc muted' }, cat.description),
    cat.songs.length === 0 ? h('p', { class: 'muted' }, 'Brak cudzych piosenek w tej kategorii.') : list,
    cat.songs.length > 0 && saveBtn,
  );
  return { el, isSaved, isDirty };
}
