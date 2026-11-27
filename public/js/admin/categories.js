// Zakładka „Kategorie”: lista (edycja, odrzucanie) oraz — w fazie „Wybór kategorii” — tabela wyników,
// rozstrzyganie remisów, kategorie dodatkowe i zatwierdzenie z uruchomieniem fazy 3.

import { errorMessage, errorView, formatDate, h, loadingView, toast } from '../ui.js';
import { fromLocalInput, toLocalInput } from './game.js';

const EDIT_ERRORS = {
  bad_name: 'Nazwa musi mieć od 1 do 80 znaków.',
  bad_description: 'Opis może mieć najwyżej 200 znaków.',
  not_found: 'Nie znaleziono takiej kategorii.',
};

const CONFIRM_ERRORS = {
  tie_unresolved: 'Rozstrzygnij każdy remis — wybierz po jednej kategorii dla autora.',
  bad_tie: 'Nieprawidłowy wybór w remisie. Odśwież zakładkę i spróbuj ponownie.',
  bad_extra: 'Nieprawidłowa kategoria dodatkowa. Odśwież zakładkę i spróbuj ponownie.',
  bad_date: 'Termin zgłaszania piosenek jest nieprawidłowy.',
  schedule_order: 'Termin musi być po końcu głosowania na kategorie i przed końcem głosowania na piosenki — popraw datę lub harmonogram w zakładce Gra.',
  needs_new_deadline: 'Podaj termin zgłaszania piosenek odległy o co najmniej godzinę od teraz.',
  bad_body: 'Nieprawidłowe dane.',
  wrong_phase: 'Gra nie jest już w fazie wyboru kategorii.',
};

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  const selectBox = h('div');
  const listBox = h('div');
  let categories = [];
  let game = null;
  let editingId = null;
  let sort = { key: 'total', dir: -1 };
  let deadlineValue = null; // wartość pola terminu; null = jeszcze nie ustawiona z harmonogramu
  const extras = new Set();
  const tieChoice = new Map(); // authorId → categoryId

  async function load() {
    try {
      [{ categories }, game] = await Promise.all([ctx.api('GET', '/api/admin/categories'), ctx.api('GET', '/api/admin/game')]);
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      container.replaceChildren(errorView(err, () => mount(container, ctx)));
      return;
    }
    // wyczyść wybory dotyczące kategorii, których już nie ma / nie są aktywne
    const activeIds = new Set(categories.filter((c) => c.status === 'active').map((c) => c.id));
    for (const id of [...extras]) if (!activeIds.has(id)) extras.delete(id);
    for (const [author, id] of tieChoice) if (!activeIds.has(id)) tieChoice.delete(author);
    if (deadlineValue === null) deadlineValue = toLocalInput(game.schedule?.songs_submit);
    renderSelect();
    renderList();
  }

  // ---------- lista z edycją ----------

  function renderList() {
    const items = categories.map((c) => {
      if (editingId === c.id) return editCard(c);
      const rejected = c.status !== 'active';
      return h(
        'li',
        { class: ['card', 'cat-card'] },
        h(
          'div',
          { class: 'cat-card__head' },
          h('span', { class: 'cat-card__name' }, c.name),
          h('span', { class: 'row' }, rejected && h('span', { class: 'badge badge--danger' }, 'odrzucona'), c.qualified && h('span', { class: 'badge badge--ok' }, 'w grze')),
        ),
        c.description && h('p', { class: 'muted' }, c.description),
        h('p', { class: 'hint' }, `Autor: ${c.author.displayName}`),
        !rejected &&
          h(
            'div',
            { class: 'row' },
            h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { editingId = c.id; renderList(); } }, 'Edytuj'),
            h('button', { type: 'button', class: 'btn btn--danger btn--sm', onclick: () => reject(c) }, 'Odrzuć'),
          ),
      );
    });
    listBox.replaceChildren(
      h('h2', null, `Wszystkie kategorie (${categories.length})`),
      items.length ? h('ul', { class: 'card-list' }, items) : h('p', { class: 'muted' }, 'Nikt jeszcze nie zgłosił kategorii.'),
    );
  }

  function editCard(c) {
    const name = h('input', { class: 'input', id: `ce-name-${c.id}`, value: c.name, maxlength: 80, required: true });
    const desc = h('textarea', { class: 'input textarea', id: `ce-desc-${c.id}`, maxlength: 200, rows: 3 }, c.description ?? '');
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const save = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, 'Zapisz');
    return h(
      'li',
      { class: 'card' },
      h(
        'form',
        {
          class: 'stack',
          onsubmit: async (event) => {
            event.preventDefault();
            save.disabled = true;
            try {
              await ctx.api('PATCH', `/api/admin/categories/${c.id}`, { name: name.value, description: desc.value });
              editingId = null;
              toast('Zapisano kategorię.');
              await load();
            } catch (err) {
              if (ctx.signal.aborted || err.handled) return;
              error.textContent = errorMessage(err, EDIT_ERRORS);
              error.hidden = false;
              save.disabled = false;
            }
          },
        },
        h('div', { class: 'field' }, h('label', { for: `ce-name-${c.id}` }, 'Nazwa'), name),
        h('div', { class: 'field' }, h('label', { for: `ce-desc-${c.id}` }, 'Opis'), desc),
        error,
        h('div', { class: 'row' }, save, h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { editingId = null; renderList(); } }, 'Anuluj')),
      ),
    );
  }

  async function reject(c) {
    if (!confirm(`Odrzucić kategorię „${c.name}” (autor: ${c.author.displayName})?\n\nKategoria wypadnie z gry; zgłoszenie zostaje w bazie jako odrzucone.`)) return;
    try {
      await ctx.api('DELETE', `/api/admin/categories/${c.id}`);
      toast('Kategoria odrzucona.');
      await load();
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      toast(errorMessage(err, EDIT_ERRORS), { type: 'error' });
    }
  }

  // ---------- wybór kategorii (faza 2) ----------

  function renderSelect() {
    const focusKey = document.activeElement?.dataset?.key;
    draw();
    if (focusKey) selectBox.querySelector(`[data-key="${focusKey}"]`)?.focus();
  }

  function draw() {
    if (game?.phase !== 'categories_select') {
      selectBox.replaceChildren();
      return;
    }
    const active = categories.filter((c) => c.status === 'active');
    const tied = active.filter((c) => c.qualification === 'tie');
    const authors = new Map();
    for (const c of tied) authors.set(c.author.id, [...(authors.get(c.author.id) ?? []), c]);
    const autos = active.filter((c) => c.qualification === 'auto').length;
    const resolved = [...authors.keys()].filter((a) => tieChoice.has(a)).length;
    const unresolved = authors.size - resolved;
    const winnerIds = new Set(tieChoice.values());
    const total = autos + resolved + [...extras].filter((id) => !winnerIds.has(id)).length;

    const sorted = [...active].sort((a, b) => {
      const va = sort.key === 'name' ? a.name.toLowerCase() : a[sort.key] ?? 0;
      const vb = sort.key === 'name' ? b.name.toLowerCase() : b[sort.key] ?? 0;
      const cmp = typeof va === 'string' ? va.localeCompare(vb, 'pl') : va - vb;
      return cmp * sort.dir || (b.total ?? 0) - (a.total ?? 0) || a.id - b.id;
    });
    const sortTh = (key, label, num) =>
      h(
        'th',
        { scope: 'col', class: num && 'num', 'aria-sort': sort.key === key ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none' },
        h('button', { type: 'button', class: 'th-btn', onclick: () => { sort = { key, dir: sort.key === key ? -sort.dir : key === 'name' ? 1 : -1 }; renderSelect(); } }, label, sort.key === key ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''),
      );

    const extraBox = (c, disabled) =>
      h(
        'label',
        { class: 'check' },
        h('input', {
          type: 'checkbox',
          dataset: { key: `extra-${c.id}` },
          checked: extras.has(c.id),
          disabled,
          onchange: (event) => { event.target.checked ? extras.add(c.id) : extras.delete(c.id); renderSelect(); },
        }),
        'Dodaj jako dodatkową',
      );
    const decision = (c) => {
      if (c.qualification === 'auto') return h('span', { class: 'badge badge--ok' }, 'przechodzi');
      if (c.qualification === 'tie') {
        const isWinner = tieChoice.get(c.author.id) === c.id;
        return h(
          'div',
          { class: 'stack', style: { gap: '0' } },
          h(
            'label',
            { class: 'check' },
            h('input', {
              type: 'radio',
              name: `tie-${c.author.id}`,
              dataset: { key: `tie-${c.id}` },
              checked: isWinner,
              onchange: () => { tieChoice.set(c.author.id, c.id); extras.delete(c.id); renderSelect(); },
            }),
            `Wybierz (remis: ${c.author.displayName})`,
          ),
          extraBox(c, isWinner),
        );
      }
      return extraBox(c, false);
    };

    const rows = sorted.map((c) =>
      h(
        'tr',
        null,
        h('td', { 'data-label': 'Kategoria' }, h('strong', null, c.name), h('br'), h('span', { class: 'muted small' }, c.author.displayName)),
        h('td', { class: 'num', 'data-label': 'Suma' }, c.total ?? 0),
        h('td', { class: 'num', 'data-label': 'Trójki' }, c.threes ?? 0),
        h('td', { class: 'num', 'data-label': 'Jedynki' }, c.ones ?? 0),
        h('td', { 'data-label': 'Status' }, c.qualification === 'auto' ? h('span', { class: 'badge badge--ok' }, 'auto') : c.qualification === 'tie' ? h('span', { class: 'badge badge--accent' }, 'remis') : h('span', { class: 'badge' }, '—')),
        h('td', { 'data-label': 'Decyzja' }, decision(c)),
      ),
    );

    const deadline = h('input', { class: 'input', type: 'datetime-local', id: 'songs-deadline', value: deadlineValue, dataset: { key: 'deadline' }, oninput: (event) => { deadlineValue = event.target.value; } });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const submit = h('button', { type: 'submit', class: 'btn btn--primary', disabled: unresolved > 0 }, 'Zatwierdź i uruchom fazę 3');

    selectBox.replaceChildren(
      h(
        'form',
        {
          class: 'admin-section',
          onsubmit: async (event) => {
            event.preventDefault();
            error.hidden = true;
            const iso = fromLocalInput(deadline.value);
            if (iso === undefined) {
              error.textContent = CONFIRM_ERRORS.bad_date;
              error.hidden = false;
              return;
            }
            if (!confirm(`Zatwierdzić wybór i uruchomić fazę 3?\n\nDo gry przejdzie ${total} ${plural(total)}. Można to później cofnąć w zakładce Gra.`)) return;
            submit.disabled = true;
            const winners = [...tieChoice.values()];
            const body = { extraIds: [...extras].filter((id) => !winners.includes(id)), tieWinners: winners };
            if (iso) body.songsSubmitEndsAt = iso;
            try {
              await ctx.api('POST', '/api/admin/categories/confirm', body);
              toast('Faza 3 uruchomiona.');
              extras.clear();
              tieChoice.clear();
              await load();
            } catch (err) {
              if (ctx.signal.aborted || err.handled) return;
              error.textContent = errorMessage(err, CONFIRM_ERRORS);
              error.hidden = false;
              submit.disabled = unresolved > 0;
            }
          },
        },
        h('h2', null, 'Wybór kategorii do fazy 3'),
        h('p', { class: 'hint' }, 'Kategorie „auto” przechodzą same. Przy remisie tego samego autora wybierz jedną kategorię. Możesz też dodać kategorie dodatkowe (np. gdy autor zgłosił mniej kategorii niż limit).'),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table table--stack' },
            h('thead', null, h('tr', null, sortTh('name', 'Kategoria'), sortTh('total', 'Suma', true), sortTh('threes', 'Trójki', true), sortTh('ones', 'Jedynki', true), h('th', { scope: 'col' }, 'Status'), h('th', { scope: 'col' }, 'Decyzja'))),
            h('tbody', null, rows),
          ),
        ),
        h('p', { class: 'summary-box', role: 'status' }, `Przejdzie ${total} ${plural(total)}`, unresolved > 0 && ` — nierozstrzygnięte remisy: ${unresolved}`),
        h(
          'div',
          { class: 'field' },
          h('label', { for: 'songs-deadline' }, 'Termin zakończenia zgłaszania piosenek'),
          deadline,
          h('p', { class: 'hint' }, game.schedule?.songs_submit ? `W harmonogramie: ${formatDate(game.schedule.songs_submit)}. Musi być co najmniej godzinę w przyszłości.` : 'W harmonogramie brak terminu — podaj go (co najmniej godzinę w przyszłości).'),
        ),
        error,
        h('div', { class: 'row' }, submit),
      ),
    );
  }

  container.replaceChildren(
    h('div', { class: 'admin-section' }, h('h2', null, 'Kategorie'), selectBox, listBox),
  );
  listBox.replaceChildren(loadingView());
  await load();
}

function plural(n) {
  if (n === 1) return 'kategoria';
  const last = n % 10;
  const teen = n % 100 >= 12 && n % 100 <= 14;
  return last >= 2 && last <= 4 && !teen ? 'kategorie' : 'kategorii';
}
