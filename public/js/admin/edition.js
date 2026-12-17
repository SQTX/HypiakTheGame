// Zakładka „Kolejna edycja”: słowa blokujące kategorie, piosenki inaczej punktowane w wybranych kategoriach
// i archiwum zakończonych gier (źródło piosenek „z poprzedniej edycji”).

import { errorMessage, errorView, formatDate, formatPoints, h, loadingView, multiplierLabel, plural, toast, trackCover, trackMeta } from '../ui.js';

const MIN_QUERY = 2;
const DEBOUNCE_MS = 300;
const MAX_PAST = 30;

const ERRORS = {
  bad_word: 'Słowo musi mieć od 3 do 40 znaków (liczą się litery i cyfry).',
  word_exists: 'To słowo jest już na liście.',
  words_locked: 'Słowa można zmieniać tylko przed startem i podczas zgłaszania kategorii.',
  specials_locked: 'Piosenki można oznaczać tylko od wyboru kategorii do końca zgłaszania piosenek.',
  bad_multiplier: 'Mnożnik musi być liczbą od 0 do 2, np. 0,5.',
  bad_category: 'Tej kategorii nie ma już w grze.',
  bad_manual: 'Podaj wykonawcę i tytuł (każde do 100 znaków).',
  unknown_track: 'Nie znaleziono tego utworu. Wyszukaj go ponownie.',
  bad_query: 'Wpisz od 2 do 100 znaków.',
  not_found: 'Tego wpisu już nie ma. Wczytano aktualną listę.',
};
const RELOAD_ON = new Set(['not_found', 'bad_category', 'words_locked', 'specials_locked']);

// „0,5” i „0.5” → 0.5; inaczej null.
function readMultiplier(text) {
  const t = text.trim().replace(',', '.');
  const value = /^\d+(\.\d+)?$/.test(t) ? Number(t) : NaN;
  return value >= 0 && value <= 2 ? value : null;
}

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  let data;
  let openPicker = null; // id kategorii z otwartym wyborem piosenki
  let shownPicker = null; // ten, który jest teraz na ekranie

  // Każda zmiana rysuje zakładkę od nowa — to, co admin właśnie wpisuje, musi przetrwać.
  const DRAFTS = ['blocked-word', 'special-mult', 'special-search', 'special-artist', 'special-title'];
  function render(view) {
    const drafts = DRAFTS.map((id) => [id, container.querySelector(`#${id}`)?.value]);
    const manualOpen = container.querySelector('.picker details')?.open;
    const focused = container.contains(document.activeElement) ? document.activeElement.id : '';
    const samePicker = openPicker === shownPicker;
    container.replaceChildren(view);
    shownPicker = openPicker;
    for (const [id, value] of drafts) {
      const input = container.querySelector(`#${id}`);
      if (!input || value === undefined || (id !== 'blocked-word' && !samePicker)) continue;
      input.value = value;
      if (id === 'special-search' && value) input.dispatchEvent(new Event('input'));
    }
    const manual = container.querySelector('.picker details');
    if (manual && samePicker) manual.open = Boolean(manualOpen);
    if (focused) container.querySelector(`#${focused}`)?.focus({ preventScroll: true });
  }

  async function load() {
    try {
      data = await ctx.api('GET', '/api/admin/edition');
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      container.replaceChildren(errorView(err, () => mount(container, ctx)));
      return;
    }
    if (ctx.signal.aborted) return;
    render(
      h(
        'div',
        { class: 'admin-section' },
        h('h2', null, 'Kolejna edycja'),
        h('p', { class: 'muted' }, 'Żeby następna gra nie powtarzała poprzedniej.'),
        wordsCard(),
        specialsCard(),
        archiveCard(),
      ),
    );
  }

  /** Wykonuje zmianę, pokazuje komunikat i wczytuje zakładkę od nowa. Zwraca true, gdy się udało. */
  async function change(method, path, body, done, onSaved) {
    try {
      await ctx.api(method, `/api/admin/edition${path}`, body);
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return false;
      toast(errorMessage(err, ERRORS), { type: 'error', duration: 5000 });
      if (RELOAD_ON.has(err.code)) await load();
      return false;
    }
    if (ctx.signal.aborted) return false;
    toast(done);
    onSaved?.();
    await load();
    return true;
  }

  /** Przycisk usuwania: blokuje się na czas zapytania, po błędzie działa znowu. */
  const removeOnClick = (path, done) => async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    if (!(await change('DELETE', path, undefined, done))) button.disabled = false;
  };

  // ---------- zablokowane kategorie ----------

  function wordsCard() {
    const { words, wordsEditable } = data;
    const input = h('input', { class: 'input', id: 'blocked-word', type: 'text', maxlength: 40, autocomplete: 'off', placeholder: 'np. wesel' });
    const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, 'Zablokuj');
    const form = h(
      'form',
      {
        class: 'field',
        onsubmit: async (event) => {
          event.preventDefault();
          if (!input.value.trim()) return input.focus();
          submit.disabled = true;
          if (await change('POST', '/words', { word: input.value }, 'Słowo zablokowane.', () => { input.value = ''; })) container.querySelector('#blocked-word')?.focus();
          else submit.disabled = false;
        },
      },
      h('label', { for: 'blocked-word' }, 'Nowe słowo'),
      h('div', { class: 'input-row' }, input, submit),
      h('p', { class: 'hint' }, 'Najlepiej sam rdzeń: „wesel” zatrzyma „Na wesele” i „Weselne hity”. Wielkość liter i polskie znaki nie mają znaczenia.'),
    );
    const chips = words.map((w) =>
      h(
        'li',
        { class: 'chip' },
        h('span', null, w.word),
        wordsEditable && h('button', { type: 'button', class: 'chip__remove', 'aria-label': `Odblokuj: ${w.word}`, onclick: removeOnClick(`/words/${w.id}`, 'Słowo odblokowane.') }, '×'),
      ),
    );
    // Tylko dopóki kategorie się ustalają: później odrzucenie kategorii zabrałoby jej punkty z wyników.
    const settling = ['categories_submit', 'categories_vote', 'categories_select'].includes(data.phase);
    const hits = settling ? words.filter((w) => w.hits.length) : [];
    return h(
      'section',
      { class: 'card stack' },
      h('h2', null, 'Zablokowane kategorie'),
      h('p', { class: 'hint' }, 'Gracz nie zgłosi kategorii, która ma w nazwie któreś z tych słów. Widzi listę przy zgłaszaniu. Słowa zostają też na następną grę.'),
      wordsEditable ? form : h('p', { class: 'muted' }, ERRORS.words_locked),
      chips.length ? h('ul', { class: 'chip-list', 'aria-label': 'Zablokowane słowa' }, chips) : h('p', { class: 'muted' }, 'Nic nie jest zablokowane.'),
      hits.length > 0 &&
        h(
          'div',
          { class: 'notice stack' },
          h('p', null, 'Te kategorie są już zgłoszone, mimo że zawierają zablokowane słowo. Jeśli mają wypaść, odrzuć je ręcznie.'),
          h('ul', { class: 'plain-list' }, hits.flatMap((w) => w.hits.map((name) => h('li', null, h('strong', null, name), ` (${w.word})`)))),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => ctx.selectTab('categories') }, 'Przejdź do kategorii')),
        ),
    );
  }

  // ---------- piosenki inaczej punktowane ----------

  function specialsCard() {
    const { phase, specialsEditable, categories } = data;
    const early = ['setup', 'categories_submit', 'categories_vote'].includes(phase);
    let body;
    if (early) body = h('p', { class: 'muted' }, 'Tę część ustawisz, gdy skończy się głosowanie na kategorie i będzie wiadomo, które są w grze.');
    else if (!categories.length) body = h('p', { class: 'muted' }, 'W tej grze nie ma wybranych kategorii.');
    else {
      body = [
        phase === 'categories_select' && h('p', { class: 'muted' }, 'Wybór kategorii jeszcze trwa. Oznaczenia w kategoriach, które nie przejdą, po prostu nie zadziałają.'),
        !specialsEditable && h('p', { class: 'muted' }, 'Zgłaszanie piosenek się skończyło, więc oznaczeń nie można już zmieniać.'),
        h('ul', { class: 'edition-cats' }, categories.map(categoryItem)),
      ];
    }
    return h(
      'section',
      { class: 'card stack' },
      h('h2', null, 'Piosenki inaczej punktowane'),
      h(
        'p',
        { class: 'hint' },
        'Oznacz np. piosenki z poprzedniej gry. Punkty takiej piosenki są mnożone, zanim ustalą się miejsca: 0,5 to połowa, 0 to brak punktów, 2 to podwójne. ',
        'Oznaczenie działa tylko w tej kategorii i nie dodaje piosenki do gry. Gracz widzi je przy wybieraniu piosenki, a w głosowaniu już nie.',
      ),
      body,
    );
  }

  function categoryItem(cat) {
    const editable = data.specialsEditable;
    return h(
      'li',
      { class: 'edition-cat stack' },
      h('h3', { class: 'edition-cat__name' }, cat.name),
      cat.specials.map((s) => specialRow(s, editable)),
      !cat.specials.length && !editable && h('p', { class: 'muted small' }, 'Brak oznaczonych piosenek.'),
      editable &&
        (openPicker === cat.id
          ? picker(cat)
          : h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `Oznacz piosenkę: ${cat.name}`, onclick: () => togglePicker(cat.id) }, 'Oznacz piosenkę'))),
    );
  }

  async function togglePicker(id) {
    openPicker = id;
    await load();
    const search = container.querySelector('#special-search');
    search?.closest('.edition-cat').scrollIntoView({ block: 'start' });
    search?.focus({ preventScroll: true });
  }

  function specialRow(s, editable) {
    const input = h('input', { class: 'input input--mult', type: 'text', inputmode: 'decimal', value: formatPoints(s.multiplier), 'aria-label': `Mnożnik: ${s.track.title}` });
    input.addEventListener('change', async () => {
      const multiplier = readMultiplier(input.value);
      if (multiplier === null) {
        toast(ERRORS.bad_multiplier, { type: 'error' });
        input.value = formatPoints(s.multiplier);
        return;
      }
      if (multiplier === s.multiplier) return;
      if (!(await change('PATCH', `/specials/${s.id}`, { multiplier }, 'Zapisano mnożnik.'))) input.value = formatPoints(s.multiplier);
    });
    return h(
      'div',
      { class: 'song-line' },
      trackCover(s.track),
      h('div', { class: 'song-line__body' }, h('strong', null, s.track.title), h('span', { class: 'muted small' }, trackMeta(s.track))),
      editable
        ? h(
            'div',
            { class: 'row' },
            h('label', { class: 'mult' }, h('span', { 'aria-hidden': 'true' }, '×'), input),
            h('button', { type: 'button', class: 'btn btn--ghost btn--sm', 'aria-label': `Usuń oznaczenie: ${s.track.title}`, onclick: removeOnClick(`/specials/${s.id}`, 'Usunięto oznaczenie.') }, 'Usuń'),
          )
        : h('span', { class: 'badge badge--accent' }, multiplierLabel(s.multiplier)),
    );
  }

  // Jedno pole: filtruje piosenki z poprzednich edycji i szuka w serwisie muzycznym. Na dole wpis ręczny.
  function picker(cat) {
    const past = [...data.editions].reverse().flatMap((e) => e.songs.map((song) => ({ ...song, edition: e.number })));
    const mult = h('input', { class: 'input input--mult', id: 'special-mult', type: 'text', inputmode: 'decimal', value: formatPoints(data.defaultMultiplier) });
    const pastBox = h('div', { class: 'stack' });
    const found = h('ul', { class: 'result-list' });
    const status = h('p', { class: 'muted small', role: 'status' });
    const search = h('input', { class: 'input', id: 'special-search', type: 'search', maxlength: 100, autocomplete: 'off', placeholder: 'Szukaj piosenki lub wykonawcy' });
    let timer = null;
    let turn = 0;
    let busy = false;
    ctx.signal.addEventListener('abort', () => clearTimeout(timer), { once: true });

    async function mark(source) {
      const multiplier = readMultiplier(mult.value);
      if (multiplier === null) {
        toast(ERRORS.bad_multiplier, { type: 'error' });
        mult.focus();
        return;
      }
      if (busy) return;
      busy = true;
      await change('POST', `/songs/${cat.id}`, { ...source, multiplier }, 'Piosenka oznaczona.', () => { openPicker = null; });
      busy = false;
    }
    const row = (track, note, source) =>
      h(
        'li',
        null,
        h(
          'button',
          { type: 'button', class: 'result', onclick: () => mark(source) },
          trackCover(track),
          h('span', { class: 'track-row__text' }, h('span', { class: 'track-row__title' }, track.title), h('span', { class: 'muted small' }, trackMeta(track)), note && h('span', { class: 'small' }, note)),
        ),
      );

    function showPast(q) {
      if (!past.length) return;
      const needle = q.toLocaleLowerCase('pl');
      const list = past.filter((s) => [s.track.title, s.track.artists, s.category, s.submitters].some((v) => v.toLocaleLowerCase('pl').includes(needle)));
      pastBox.replaceChildren(
        h('h4', { class: 'label' }, 'Z poprzednich edycji'),
        list.length
          ? h('ul', { class: 'result-list result-list--scroll' }, list.slice(0, MAX_PAST).map((s) => row(s.track, `Edycja ${s.edition}: ${s.category}, miejsce ${s.place} (${s.submitters})`, { pastSongId: s.id })))
          : h('p', { class: 'muted small' }, 'Żadna nie pasuje.'),
        ...(list.length > MAX_PAST ? [h('p', { class: 'muted small' }, `Pokazano ${MAX_PAST} z ${list.length}. Wpisz coś, żeby zawęzić listę.`)] : []),
      );
    }

    async function searchMusic(q, mine) {
      try {
        const { tracks } = await ctx.api('GET', `/api/admin/edition/search?q=${encodeURIComponent(q)}`);
        if (mine !== turn || ctx.signal.aborted) return;
        status.textContent = tracks.length ? 'Wyniki wyszukiwania' : 'Brak wyników w wyszukiwarce.';
        found.replaceChildren(...tracks.map((t) => row(t, null, { spotifyId: t.spotifyId })));
      } catch (err) {
        if (mine !== turn || ctx.signal.aborted || err.handled) return;
        status.textContent = errorMessage(err, ERRORS);
      }
    }
    search.addEventListener('input', () => {
      const q = search.value.trim();
      const mine = ++turn;
      clearTimeout(timer);
      showPast(q);
      found.replaceChildren();
      status.textContent = q.length >= MIN_QUERY ? 'Szukam…' : '';
      if (q.length >= MIN_QUERY) timer = setTimeout(() => searchMusic(q, mine), DEBOUNCE_MS);
    });
    showPast('');

    const artist = h('input', { class: 'input', id: 'special-artist', type: 'text', maxlength: 100, autocomplete: 'off', required: true });
    const title = h('input', { class: 'input', id: 'special-title', type: 'text', maxlength: 100, autocomplete: 'off', required: true });
    return h(
      'div',
      { class: 'picker stack' },
      h('div', { class: 'field' }, h('label', { for: 'special-mult' }, 'Mnożnik punktów (0–2)'), mult),
      h('div', { class: 'field' }, h('label', { for: 'special-search' }, 'Piosenka'), search),
      pastBox,
      status,
      found,
      h(
        'details',
        null,
        h('summary', null, 'Nie ma jej na liście? Wpisz ręcznie'),
        h(
          'form',
          { class: 'stack manual-form', onsubmit: (e) => { e.preventDefault(); mark({ manual: { artist: artist.value, title: title.value } }); } },
          h('div', { class: 'field' }, h('label', { for: 'special-artist' }, 'Wykonawca'), artist),
          h('div', { class: 'field' }, h('label', { for: 'special-title' }, 'Tytuł'), title),
          h('div', { class: 'row' }, h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, 'Oznacz')),
        ),
      ),
      h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { openPicker = null; load(); } }, 'Anuluj')),
    );
  }

  // ---------- archiwum ----------

  function archiveCard() {
    const { editions } = data;
    return h(
      'section',
      { class: 'card stack' },
      h('h2', null, 'Poprzednie edycje'),
      h('p', { class: 'hint' }, 'Gdy zresetujesz zakończoną grę, jej piosenki trafią tutaj i będzie można je oznaczać z listy. Widzą to tylko admini.'),
      editions.length
        ? [...editions].reverse().map((e) =>
            h(
              'details',
              { class: 'edition-past' },
              h('summary', null, h('strong', null, `Edycja ${e.number}`), ` z ${formatDate(e.finishedAt, { day: 'numeric', month: 'long', year: 'numeric' })}, ${e.songs.length} ${plural(e.songs.length, 'piosenka', 'piosenki', 'piosenek')}`),
              e.songs.map((s) =>
                h(
                  'div',
                  { class: 'song-line' },
                  trackCover(s.track),
                  h('div', { class: 'song-line__body' }, h('strong', null, s.track.title), h('span', { class: 'muted small' }, trackMeta(s.track))),
                  h('span', { class: 'small' }, `${s.category}, miejsce ${s.place} (${s.submitters})`),
                ),
              ),
              h(
                'div',
                { class: 'row' },
                h(
                  'button',
                  {
                    type: 'button',
                    class: 'btn btn--danger btn--sm',
                    onclick: () => {
                      if (confirm(`Usunąć edycję ${e.number} z archiwum? Tego nie da się cofnąć. Oznaczenia w bieżącej grze zostaną.`)) change('DELETE', `/archive/${e.id}`, undefined, 'Usunięto edycję z archiwum.');
                    },
                  },
                  'Usuń z archiwum',
                ),
              ),
            ),
          )
        : h('p', { class: 'muted' }, 'Archiwum jest jeszcze puste.'),
    );
  }

  await load();
}
