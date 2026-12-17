// Faza 3 — gracz wybiera N piosenek do każdej kategorii (N = settings.songsPerCategory, wyszukiwarka po stronie
// serwera). Każda karta kategorii ma N miejsc („Piosenka 1 z N”); wybrane miejsce pokazuje utwór, „Zmień” i „Usuń”,
// puste — przycisk „Wybierz piosenkę”. Otwarta jest naraz tylko jedna wyszukiwarka na całej stronie (na starcie
// pierwsze puste miejsce). Wyszukiwanie: debounce 300 ms, min. 2 znaki, poprzednie zapytanie jest przerywane.

import { errorMessage, errorView, h, isSpecial, loadingView, messageCard, multiplierLabel, plural, toast, trackCover, trackMeta } from '../ui.js';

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
  bad_slot: 'Liczba piosenek w kategorii się zmieniła. Wczytano aktualną listę.',
  duplicate_pick: 'Ta piosenka jest już wybrana w tej kategorii — wybierz inną.',
};
const RELOAD_ON = new Set(['bad_category', 'bad_slot']);
const MANUAL_MAX = 100;

export function mount(container, ctx) {
  const load = () => {
    container.replaceChildren(loadingView());
    ctx
      .api('GET', '/api/songs/mine')
      .then(({ categories, hasSpecials }) => {
        if (!ctx.signal.aborted) renderList(container, ctx, categories, hasSpecials, load);
      })
      .catch((err) => {
        if (!ctx.signal.aborted && !err.handled) container.replaceChildren(errorView(err, load));
      });
  };
  load();
}

function renderList(container, ctx, categories, hasSpecials, reload) {
  const perCategory = categories[0]?.tracks.length ?? ctx.state.settings?.songsPerCategory ?? 1;
  const intro = h(
    'div',
    { class: 'intro' },
    h('h1', { class: 'intro__title' }, 'Wybierz piosenki'),
    h(
      'p',
      { class: 'muted' },
      perCategory === 1
        ? 'Do każdej kategorii wybierz jedną piosenkę. Do końca fazy możesz ją zmienić.'
        : `Do każdej kategorii wybierz ${perCategory} ${plural(perCategory, 'piosenkę', 'piosenki', 'piosenek')} (każdą inną). Do końca fazy możesz je zmieniać.`,
    ),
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
  const filled = categories.reduce((n, c) => n + c.tracks.filter(Boolean).length, 0);
  setProgress(ctx.state.progress?.songs ?? filled, ctx.state.progress?.total ?? categories.length * perCategory);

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

  // Wszystkie miejsca na stronie — żeby otwarta była tylko jedna wyszukiwarka.
  const allSlots = [];
  const page = {
    open: (except) => {
      for (const s of allSlots) if (s !== except) s.close();
    },
    onSaved: refreshProgress,
    onGone: reload,
  };
  const cards = categories.map((cat) => createCard(cat, ctx, page, allSlots));

  container.replaceChildren(
    h(
      'section',
      { class: 'stack' },
      intro,
      h('div', { class: 'progress-block' }, h('p', null, 'Wybrano ', summary), bar),
      hasSpecials && h('p', { class: 'muted small' }, 'Piosenka z oznaczeniem „punkty × …” jest w tej kategorii liczona inaczej, np. dlatego, że była w poprzedniej edycji. Możesz ją wybrać, ale jej punkty zostaną przemnożone.'),
      h('ul', { class: 'card-list' }, cards),
    ),
  );
  allSlots.find((s) => s.isEmpty())?.openSearch({ focus: false });
}

function createCard(cat, ctx, page, allSlots) {
  const n = cat.tracks.length;
  const slots = [];
  // Utwory wybrane w pozostałych miejscach tej kategorii (do oznaczenia w wynikach wyszukiwania).
  const takenBy = (self) => new Set(slots.filter((s) => s !== self).map((s) => s.track()?.spotifyId).filter(Boolean));
  // Po zapisaniu piosenki otwieramy następne puste miejsce w tej samej kategorii.
  const afterPick = () => slots.find((s) => s.isEmpty())?.openSearch();
  for (let i = 0; i < n; i++) {
    const slot = createSlot(cat, i, n, ctx, { ...page, takenBy, afterPick });
    slots.push(slot);
    allSlots.push(slot);
  }
  return h(
    'li',
    { class: 'card song-card' },
    h('h2', { class: 'vote-card__title' }, cat.name),
    cat.description && h('p', { class: 'vote-card__desc muted' }, cat.description),
    slots.map((s) => s.el),
  );
}

function createSlot(cat, index, n, ctx, { open, onSaved, onGone, takenBy, afterPick }) {
  const { signal } = ctx;
  const label = n > 1 ? `Piosenka ${index + 1} z ${n}` : null;
  const where = label ? `${cat.name}, ${label.toLowerCase()}` : cat.name;
  let track = cat.tracks[index] ?? null;
  let searching = false;
  let manual = false; // formularz „Brakuje na liście”: wykonawca + tytuł wpisane ręcznie
  let query = '';
  let timer = null;
  let inflight = null;
  let busy = false;

  const body = h('div', { class: 'song-card__body' });
  const el = h(
    'div',
    { class: ['song-slot', n > 1 && 'song-slot--multi'], role: label ? 'group' : null, 'aria-label': label ? where : null },
    label && h('p', { class: 'song-slot__label' }, label),
    body,
  );

  const stopSearch = () => {
    clearTimeout(timer);
    inflight?.abort();
    inflight = null;
  };
  signal.addEventListener('abort', stopSearch, { once: true });

  const self = {
    el,
    track: () => track,
    isEmpty: () => !track,
    close() {
      if (!searching && !manual) return;
      searching = false;
      manual = false;
      stopSearch();
      render();
    },
    openSearch,
  };

  function render() {
    if (signal.aborted) return;
    if (manual) return renderManual();
    if (searching) return renderSearch();
    if (track) {
      body.replaceChildren(
        h(
          'div',
          { class: 'track-row' },
          trackCover(track),
          h('div', { class: 'track-row__text' }, h('div', { class: 'track-row__title' }, track.title), h('div', { class: 'muted small' }, trackMeta(track)), isSpecial(track.multiplier) && h('span', null, h('span', { class: 'badge badge--accent' }, multiplierLabel(track.multiplier)))),
        ),
        h(
          'div',
          { class: 'row row--end' },
          h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `Zmień: ${where}`, onclick: () => openSearch() }, 'Zmień'),
          h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `Usuń: ${where}`, onclick: remove }, 'Usuń'),
        ),
      );
      return;
    }
    body.replaceChildren(
      h('button', { type: 'button', class: 'btn btn--ghost btn--block', 'aria-label': `Wybierz piosenkę: ${where}`, onclick: () => openSearch() }, 'Wybierz piosenkę'),
    );
  }

  function failed(err, prefix) {
    if (signal.aborted || err.handled) return;
    toast(`${prefix} ${errorMessage(err, PICK_ERRORS)}`, { type: 'error', duration: 5000 });
    if (RELOAD_ON.has(err.code)) onGone();
  }

  async function save(payload, onFail) {
    if (busy) return;
    busy = true;
    stopSearch();
    try {
      const res = await ctx.api('PUT', `/api/songs/${cat.id}`, { ...payload, slot: index });
      if (signal.aborted) return;
      track = res?.track ?? track;
      searching = false;
      manual = false;
      render();
      toast(isSpecial(track?.multiplier) ? `Zapisano. Uwaga: ${multiplierLabel(track.multiplier)}` : 'Zapisano', { duration: isSpecial(track?.multiplier) ? 5000 : 3200 });
      onSaved();
      afterPick?.();
    } catch (err) {
      if (!signal.aborted && !err.handled) onFail?.();
      failed(err, 'Nie zapisano.');
    } finally {
      busy = false;
    }
  }

  async function remove(event) {
    if (busy) return;
    busy = true;
    event.currentTarget.disabled = true;
    try {
      await ctx.api('DELETE', `/api/songs/${cat.id}/${index}`);
      if (signal.aborted) return;
      track = null;
      render();
      toast('Usunięto');
      onSaved();
    } catch (err) {
      if (!signal.aborted && !err.handled) render();
      failed(err, 'Nie usunięto.');
    } finally {
      busy = false;
    }
  }

  function openSearch({ focus = true } = {}) {
    open(self);
    searching = true;
    manual = false;
    query = '';
    render();
    if (focus) body.querySelector('input')?.focus();
  }

  function renderManual() {
    const idBase = `manual-${cat.id}-${index}`;
    const field = (id, text) => {
      const input = h('input', { id, class: 'input', type: 'text', maxlength: MANUAL_MAX, autocomplete: 'off', required: true });
      return [h('div', { class: 'field' }, h('label', { for: id }, text), input), input];
    };
    const [artistField, artist] = field(`${idBase}-artist`, 'Wykonawca');
    const [titleField, title] = field(`${idBase}-title`, 'Tytuł');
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
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { manual = false; searching = true; render(); body.querySelector('input')?.focus(); } }, 'Wróć do wyszukiwarki'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => self.close() }, 'Anuluj'),
      ),
    );
    body.replaceChildren(form);
    artist.focus();
  }

  function renderSearch() {
    const results = h('ul', { class: 'result-list', 'aria-live': 'polite' });
    const status = h('p', { class: 'muted small', role: 'status' });
    const input = h('input', {
      type: 'search',
      class: 'input',
      placeholder: 'Szukaj piosenki lub wykonawcy',
      'aria-label': `Szukaj piosenki: ${where}`,
      maxlength: 100,
      autocomplete: 'off',
      value: query,
      onfocus: () => open(self),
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
        const { tracks } = await ctx.api('GET', `/api/music/search?q=${encodeURIComponent(q)}&category=${cat.id}`, undefined, { signal: controller.signal });
        if (controller.signal.aborted || signal.aborted) return;
        status.textContent = tracks.length ? '' : 'Brak wyników';
        const taken = takenBy(self);
        results.replaceChildren(
          ...tracks.map((t) => {
            const already = taken.has(t.spotifyId);
            return h(
              'li',
              null,
              h(
                'button',
                { type: 'button', class: 'result', disabled: already, onclick: () => pick(t, results) },
                trackCover(t),
                h(
                  'span',
                  { class: 'track-row__text' },
                  h('span', { class: 'track-row__title' }, t.title),
                  h('span', { class: 'muted small' }, trackMeta(t)),
                  isSpecial(t.multiplier) && h('span', null, h('span', { class: 'badge badge--accent' }, multiplierLabel(t.multiplier))),
                  already && h('span', { class: 'small' }, 'Już wybrana w tej kategorii'),
                ),
              ),
            );
          }),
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
      if (busy) return;
      list.classList.add('result-list--busy');
      await save({ spotifyId: t.spotifyId }, () => list.classList.remove('result-list--busy'));
    }

    body.replaceChildren(
      input,
      status,
      results,
      h(
        'div',
        { class: 'row' },
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { stopSearch(); manual = true; render(); } }, 'Brakuje na liście? Wpisz ręcznie'),
        h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => self.close() }, 'Anuluj'),
      ),
    );
  }

  render();
  return self;
}
