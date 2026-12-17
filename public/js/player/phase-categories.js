// Faza 1 — gracz zgłasza do N kategorii (N = settings.categoriesPerPlayer z /api/state, domyślnie 3;
// nazwa + opcjonalny opis). Jeden przycisk „Zapisz” zapisuje wszystkie.
// Wyczyszczenie nazwy zapisanej kategorii = jej usunięcie przy zapisie.

import { errorMessage, errorView, h, loadingView, plural, toast } from '../ui.js';

const DEFAULT_SLOTS = 3;
const MAX_NAME = 80;
const MAX_DESCRIPTION = 200;

const ERRORS = {
  bad_name: `Nazwa kategorii musi mieć od 1 do ${MAX_NAME} znaków.`,
  bad_description: `Opis może mieć najwyżej ${MAX_DESCRIPTION} znaków.`,
  bad_body: 'Nieprawidłowe dane formularza. Odśwież stronę i spróbuj ponownie.',
  bad_category: 'Jedna z Twoich kategorii została w międzyczasie usunięta. Wczytano aktualną listę — sprawdź i zapisz ponownie.',
};

export function mount(container, ctx) {
  const load = () => {
    container.replaceChildren(loadingView());
    ctx
      .api('GET', '/api/categories/mine')
      .then(({ categories, blockedWords }) => {
        if (!ctx.signal.aborted) renderForm(container, ctx, categories, blockedWords ?? [], load);
      })
      .catch((err) => {
        if (!ctx.signal.aborted && !err.handled) container.replaceChildren(errorView(err, load));
      });
  };
  load();
}

function renderForm(container, ctx, initial, blockedWords, reload) {
  const blockedBox = h('div', { class: 'stack' });
  const showBlocked = (words) =>
    blockedBox.replaceChildren(
      ...(words.length
        ? [
            h('p', { class: 'muted small' }, 'Te tematy są w tej edycji zablokowane. Nazwa kategorii nie może zawierać:'),
            h('ul', { class: 'chip-list', 'aria-label': 'Zablokowane słowa' }, words.map((w) => h('li', { class: 'chip' }, w))),
          ]
        : []),
    );
  showBlocked(blockedWords);
  const limit = ctx.state.settings?.categoriesPerPlayer ?? DEFAULT_SLOTS;
  // Więcej zapisanych niż limit (limit zmieniony po zgłoszeniu) — pokazujemy wszystkie, żeby nic nie zniknęło po cichu.
  const slots = Array.from({ length: Math.max(limit, initial.length) }, (_, i) => createSlot(i));
  const messages = { ...ERRORS, too_many: `Możesz zgłosić najwyżej ${limit} ${plural(limit, 'kategorię', 'kategorie', 'kategorii')}.` };
  const savedCount = h('strong', null);
  const dirtyNote = h('span', { class: 'action-bar__note', 'aria-live': 'polite' });
  const submit = h('button', { type: 'submit', class: 'btn btn--primary btn--block' }, 'Zapisz');
  let snapshot = '';

  const serialize = () => JSON.stringify(slots.map((s) => [s.name.value.trim(), s.description.value.trim()]));
  const updateDirty = () => {
    const dirty = serialize() !== snapshot;
    dirtyNote.textContent = dirty ? 'Masz niezapisane zmiany' : '';
    return dirty;
  };
  const fill = (categories) => {
    slots.forEach((slot, i) => slot.set(categories[i]));
    savedCount.textContent = String(categories.length);
    snapshot = serialize();
    updateDirty();
  };

  const form = h(
    'form',
    { class: 'stack', novalidate: true, oninput: updateDirty, onsubmit: (e) => save(e) },
    slots.map((s) => s.el),
    h('div', { class: 'action-bar' }, dirtyNote, submit),
  );

  async function save(event) {
    event.preventDefault();
    const payload = [];
    let firstInvalid = null;
    for (const slot of slots) {
      const problem = slot.validate();
      if (problem) firstInvalid ??= problem;
      else if (slot.name.value.trim()) payload.push(slot.payload());
    }
    if (firstInvalid) {
      firstInvalid.focus();
      toast('Popraw zaznaczone pola.', { type: 'error' });
      return;
    }

    submit.disabled = true;
    submit.textContent = 'Zapisywanie…';
    try {
      const { categories, blockedWords: words } = await ctx.api('PUT', '/api/categories/mine', { categories: payload });
      if (ctx.signal.aborted) return;
      fill(categories);
      showBlocked(words ?? []);
      toast('Zapisano');
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      if (err.code === 'blocked_word') {
        const slot = slots.find((s) => s.name.value.trim() === err.body?.name);
        const message = `Słowo „${err.body?.word}” jest zablokowane w tej edycji. Wymyśl inną nazwę.`;
        slot?.showError(message);
        slot?.name.focus();
        toast(slot ? 'Nie zapisano. Popraw zaznaczone pole.' : message, { type: 'error', duration: 5000 });
        return;
      }
      toast(errorMessage(err, messages), { type: 'error', duration: 5000 });
      if (err.code === 'bad_category') reload();
    } finally {
      submit.disabled = false;
      submit.textContent = 'Zapisz';
    }
  }

  const beforeUnload = (e) => {
    if (updateDirty()) e.preventDefault();
  };
  window.addEventListener('beforeunload', beforeUnload);
  ctx.signal.addEventListener('abort', () => window.removeEventListener('beforeunload', beforeUnload), { once: true });

  container.replaceChildren(
    h(
      'section',
      { class: 'stack' },
      h(
        'div',
        { class: 'intro' },
        h('h1', { class: 'intro__title' }, 'Twoje kategorie'),
        h(
          'p',
          { class: 'muted' },
          limit === 1
            ? 'Zgłoś jeden pomysł na kategorię muzyczną, np. „Piosenki na długą drogę”. '
            : `Zgłoś do ${limit} ${plural(limit, 'pomysłu', 'pomysłów', 'pomysłów')} na kategorie muzyczne, np. „Piosenki na długą drogę”. `,
          'Inni gracze ocenią je anonimowo. Do końca fazy możesz je zmieniać.',
        ),
        h('p', { class: 'intro__progress' }, 'Zapisane: ', savedCount, ` z ${limit}`),
        blockedBox,
      ),
      form,
    ),
  );
  fill(initial);
}

let uid = 0;

function createSlot(index) {
  const id = `cat-${++uid}`;
  let categoryId = null;

  const name = h('input', {
    id: `${id}-name`,
    class: 'input',
    type: 'text',
    maxlength: MAX_NAME,
    autocomplete: 'off',
    enterkeyhint: 'next',
    placeholder: 'np. Piosenki na długą drogę',
    'aria-describedby': `${id}-name-count ${id}-error`,
  });
  const description = h('textarea', {
    id: `${id}-desc`,
    class: 'input textarea',
    rows: 3,
    maxlength: MAX_DESCRIPTION,
    placeholder: 'Krótko: o co chodzi w tej kategorii?',
    'aria-describedby': `${id}-desc-count`,
  });
  const nameCount = h('span', { id: `${id}-name-count`, class: 'counter' });
  const descCount = h('span', { id: `${id}-desc-count`, class: 'counter' });
  const error = h('p', { id: `${id}-error`, class: 'field-error', hidden: true });
  const status = h('span', { class: 'badge' });
  const clear = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--ghost btn--sm',
      onclick: () => {
        name.value = '';
        description.value = '';
        name.dispatchEvent(new Event('input', { bubbles: true }));
        name.focus();
      },
    },
    'Wyczyść',
  );

  const refreshUi = () => {
    nameCount.textContent = `${name.value.length}/${MAX_NAME}`;
    descCount.textContent = `${description.value.length}/${MAX_DESCRIPTION}`;
    nameCount.classList.toggle('counter--full', name.value.length >= MAX_NAME);
    descCount.classList.toggle('counter--full', description.value.length >= MAX_DESCRIPTION);
    clear.hidden = !name.value && !description.value;
  };
  const showError = (message) => {
    error.textContent = message ?? '';
    error.hidden = !message;
    name.toggleAttribute('aria-invalid', Boolean(message));
  };

  const el = h(
    'fieldset',
    { class: 'card slot' },
    h('legend', { class: 'slot__legend' }, `Kategoria ${index + 1}`, status),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field__head' }, h('label', { for: name.id }, 'Nazwa'), nameCount),
      name,
      error,
    ),
    h(
      'div',
      { class: 'field' },
      h('div', { class: 'field__head' }, h('label', { for: description.id }, 'Opis (opcjonalnie)'), descCount),
      description,
    ),
    h('div', { class: 'slot__actions' }, clear),
  );
  el.addEventListener('input', () => {
    refreshUi();
    if (!error.hidden) showError(null);
  });

  return {
    el,
    name,
    description,
    showError,
    set(category) {
      categoryId = category?.id ?? null;
      name.value = category?.name ?? '';
      description.value = category?.description ?? '';
      status.textContent = categoryId ? 'zapisana' : '';
      status.hidden = !categoryId;
      status.className = categoryId ? 'badge badge--ok' : 'badge';
      showError(null);
      refreshUi();
    },
    validate() {
      const n = name.value.trim();
      const d = description.value.trim();
      if (!n && d) {
        showError('Podaj nazwę albo wyczyść opis.');
        return name;
      }
      if (n.length > MAX_NAME) {
        showError(ERRORS.bad_name);
        return name;
      }
      if (d.length > MAX_DESCRIPTION) {
        showError(ERRORS.bad_description);
        return description;
      }
      showError(null);
      return null;
    },
    payload() {
      const item = { name: name.value.trim() };
      const d = description.value.trim();
      if (d) item.description = d;
      if (categoryId) item.id = categoryId;
      return item;
    },
  };
}
