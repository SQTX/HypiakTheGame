// Faza 3 — gracz wybiera po jednej piosence do każdej kategorii (wyszukiwarka muzyczna po stronie serwera).
// Karta bez wyboru ma otwartą wyszukiwarkę; wybrana pokazuje utwór i „Zmień”. Otwarta jest naraz tylko jedna
// wyszukiwarka. Wyszukiwanie: debounce 300 ms, min. 2 znaki, poprzednie zapytanie jest przerywane.

import { errorMessage, errorView, h, loadingView, messageCard, toast, trackCover, trackMeta } from '../ui.js';

const MIN_QUERY = 2;
const DEBOUNCE_MS = 300;

const SEARCH_ERRORS = {
  bad_query: 'Wpisz od 2 do 100 znaków.',
  music_unavailable: 'Wyszukiwarka chwilowo nie działa',
};
const PICK_ERRORS = {
  bad_category: 'Tej kategorii nie ma już w grze. Wczytano aktualną listę.',
  unknown_track: 'Nie znaleziono tego utworu. Wyszukaj go ponownie.',
  bad_body: 'Nieprawidłowe dane. Odśwież stronę i spróbuj ponownie.',
  bad_manual: 'Podaj wykonawcę i tytuł (każde do 100 znaków).',
};
const MANUAL_MAX = 100;

export function mount(container, ctx) {
  const load = () => {
    container.replaceChildren(loadingView());
    ctx
      .api('GET', '/api/songs/mine')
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
    h('h1', { class: 'intro__title' }, 'Wybierz piosenki'),
    h('p', { class: 'muted' }, 'Do każdej kategorii wybierz jedną piosenkę. Do końca fazy możesz ją zmienić.'),
  );
  if (categories.length === 0) {
    container.replaceChildren(
      h('section', { class: 'stack' }, intro, messageCard({ title: 'Brak kategorii', text: 'W tej grze nie ma jeszcze wybranych kategorii.' })),
    );
    return;
  }

  const summary = h('strong', null);
  const bar = h('progress', { class: 'progress', max: 1, value: 0 });
  const setProgress = (done, total) => {
    summary.textContent = `${done} z ${total}`;
    bar.max = Math.max(1, total);
    bar.value = done;
  };
  const total = ctx.state.progress?.total ?? categories.length;
  setProgress(ctx.state.progress?.songs ?? categories.filter((c) => c.track).length, total);

  async function refreshProgress() {
    try {
      const state = await ctx.api('GET', '/api/state', undefined, { signal: ctx.signal });
      if (ctx.signal.aborted) return;
      if (state.phase !== ctx.state.phase) ctx.refresh();
      else if (state.progress) setProgress(state.progress.songs, state.progress.total);
    } catch {
      // licznik to tylko podpowiedź
    }
  }

  const cards = [];
  const openOnly = (except) => {
    for (const c of cards) if (c !== except) c.closeSearch();
  };
  for (const cat of categories) {
    cards.push(
      createCard(cat, ctx, {
        onOpen: openOnly,
        onSaved: refreshProgress,
        onGone: reload,
      }),
    );
  }

  container.replaceChildren(
    h(
      'section',
      { class: 'stack' },
      intro,
      h('div', { class: 'progress-block' }, h('p', null, 'Wybrano ', summary), bar),
      h('ul', { class: 'card-list' }, cards.map((c) => c.el)),
    ),
  );
}

function createCard(cat, ctx, { onOpen, onSaved, onGone }) {
  const { signal } = ctx;
  let track = cat.track ?? null;
  let searching = !track;
  let query = '';
  let timer = null;
  let inflight = null;
  let saving = false;
  let manual = false; // formularz „Brakuje na liście”: wykonawca + tytuł wpisane ręcznie

  const body = h('div', { class: 'song-card__body' });
  const card = {
    el: h(
      'li',
      { class: 'card song-card' },
      h('h2', { class: 'vote-card__title' }, cat.name),
      cat.description && h('p', { class: 'vote-card__desc muted' }, cat.description),
      body,
    ),
    closeSearch() {
      if (track && searching) {
        searching = false;
        manual = false;
        stopSearch();
        render();
      }
    },
  };

  const stopSearch = () => {
    clearTimeout(timer);
    inflight?.abort();
    inflight = null;
  };
  signal.addEventListener('abort', stopSearch, { once: true });

  function render() {
    if (signal.aborted) return;
    if (track && !searching) {
      body.replaceChildren(
        h(
          'div',
          { class: 'track-row' },
          trackCover(track),
          h('div', { class: 'track-row__text' }, h('div', { class: 'track-row__title' }, track.title), h('div', { class: 'muted small' }, trackMeta(track))),
          h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: openSearch }, 'Zmień'),
        ),
      );
      return;
    }
    if (manual) renderManual();
    else renderSearch();
  }

  async function save(payload, onFail) {
    if (saving) return;
    saving = true;
    stopSearch();
    try {
      const res = await ctx.api('PUT', `/api/songs/${cat.id}`, payload);
      if (signal.aborted) return;
      track = res?.track ?? track;
      searching = false;
      manual = false;
      render();
      toast('Zapisano');
      onSaved();
    } catch (err) {
      if (signal.aborted || err.handled) return;
      onFail?.();
      toast(`Nie zapisano. ${errorMessage(err, PICK_ERRORS)}`, { type: 'error', duration: 5000 });
      if (err.code === 'bad_category') onGone();
    } finally {
      saving = false;
    }
  }

  function renderManual() {
    const field = (id, label, value) => {
      const input = h('input', { id, class: 'input', type: 'text', maxlength: MANUAL_MAX, autocomplete: 'off', required: true, value });
      return [h('div', { class: 'field' }, h('label', { for: id }, label), input), input];
    };
    const [artistField, artist] = field(`manual-artist-${cat.id}`, 'Wykonawca', '');
    const [titleField, title] = field(`manual-title-${cat.id}`, 'Tytuł', '');
    const submit = h('button', { type: 'submit', class: 'btn btn--primary btn--block' }, 'Zapisz piosenkę');
    const form = h(
      'form',
      {
        class: 'stack manual-form',
        onsubmit: (e) => {
          e.preventDefault();
          const a = artist.value.trim();
          const t = title.value.trim();
          if (!a || !t) {
            toast(PICK_ERRORS.bad_manual, { type: 'error' });
            (a ? title : artist).focus();
            return;
          }
          submit.disabled = true;
          save({ manual: { artist: a, title: t } }, () => { submit.disabled = false; });
        },
      },
      h('p', { class: 'muted small' }, 'Nie ma jej w wyszukiwarce? Wpisz wykonawcę i tytuł.'),
      artistField,
      titleField,
      submit,
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { manual = false; render(); body.querySelector('input')?.focus(); } }, 'Wróć do wyszukiwarki'),
    );
    body.replaceChildren(form);
    artist.focus();
  }

  function openSearch() {
    onOpen(card);
    searching = true;
    manual = false;
    query = '';
    render();
    body.querySelector('input')?.focus();
  }

  function renderSearch() {
    const results = h('ul', { class: 'result-list', 'aria-live': 'polite' });
    const status = h('p', { class: 'muted small', role: 'status' });
    const input = h('input', {
      type: 'search',
      class: 'input',
      placeholder: 'Szukaj piosenki lub wykonawcy',
      'aria-label': `Szukaj piosenki do kategorii ${cat.name}`,
      maxlength: 100,
      autocomplete: 'off',
      value: query,
      onfocus: () => onOpen(card),
      oninput: () => {
        query = input.value;
        clearTimeout(timer);
        inflight?.abort();
        inflight = null;
        const q = query.trim();
        if (q.length < MIN_QUERY) {
          results.replaceChildren();
          status.textContent = q.length ? `Wpisz co najmniej ${MIN_QUERY} znaki.` : '';
          return;
        }
        status.textContent = 'Szukam…';
        results.replaceChildren();
        timer = setTimeout(() => search(q), DEBOUNCE_MS);
      },
    });

    async function search(q) {
      const controller = new AbortController();
      inflight = controller;
      const onAbort = () => controller.abort();
      signal.addEventListener('abort', onAbort, { once: true });
      try {
        const { tracks } = await ctx.api('GET', `/api/music/search?q=${encodeURIComponent(q)}`, undefined, { signal: controller.signal });
        if (controller.signal.aborted || signal.aborted) return;
        status.textContent = tracks.length ? '' : 'Brak wyników';
        results.replaceChildren(
          ...tracks.map((t) =>
            h(
              'li',
              null,
              h(
                'button',
                { type: 'button', class: 'result', onclick: () => pick(t, results) },
                trackCover(t),
                h('span', { class: 'track-row__text' }, h('span', { class: 'track-row__title' }, t.title), h('span', { class: 'muted small' }, trackMeta(t))),
              ),
            ),
          ),
        );
      } catch (err) {
        if (err?.name === 'AbortError' || controller.signal.aborted || signal.aborted || err.handled) return;
        results.replaceChildren();
        status.textContent = errorMessage(err, SEARCH_ERRORS);
      } finally {
        signal.removeEventListener('abort', onAbort);
        if (inflight === controller) inflight = null;
      }
    }

    async function pick(t, list) {
      if (saving) return;
      list.classList.add('result-list--busy');
      await save({ spotifyId: t.spotifyId }, () => list.classList.remove('result-list--busy'));
    }

    const missing = h(
      'button',
      { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { stopSearch(); manual = true; render(); } },
      'Brakuje na liście? Wpisz ręcznie',
    );
    body.replaceChildren(input, status, results, missing);
    if (track) {
      body.append(h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { searching = false; stopSearch(); render(); } }, 'Anuluj'));
    }
  }

  render();
  return card;
}
