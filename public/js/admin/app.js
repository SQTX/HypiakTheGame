// Panel admina: sprawdza /api/me (nie-admin → /), rysuje nagłówek z zakładkami i montuje moduł zakładki.
//
// Kontrakt zakładki (moduł w public/js/admin/):
//   export function mount(container, ctx)   // może być async
//     ctx.api    — api(method, path, body) z już podpiętym ctx.signal;
//     ctx.signal — AbortSignal przerwany przy zmianie zakładki (zatrzymaj timery, ignoruj spóźnione odpowiedzi);
//     ctx.me     — zalogowany użytkownik;
//     ctx.selectTab(id) — przełącza na inną zakładkę (np. 'users', 'game').

import { api } from '../api.js';
import { errorView, h, loadingView } from '../ui.js';
import * as categories from './categories.js';
import * as edition from './edition.js';
import * as game from './game.js';
import * as progress from './progress.js';
import * as results from './results.js';
import * as setup from './setup.js';
import * as songs from './songs.js';
import * as users from './users.js';

const TABS = [
  { id: 'setup', label: 'Start gry', module: setup },
  { id: 'users', label: 'Gracze', module: users },
  { id: 'game', label: 'Gra', module: game },
  { id: 'progress', label: 'Postęp', module: progress },
  { id: 'categories', label: 'Kategorie', module: categories },
  { id: 'songs', label: 'Piosenki', module: songs },
  { id: 'edition', label: 'Kolejna edycja', module: edition },
  { id: 'results', label: 'Wyniki i eksport', module: results },
];
const STORAGE_KEY = 'hypiak-admin-tab';

const root = document.getElementById('app');
let controller = null;

const DEFAULT_TAB = 'users';

function savedTab() {
  try {
    const id = localStorage.getItem(STORAGE_KEY);
    return TABS.some((t) => t.id === id) ? id : null;
  } catch {
    return null;
  }
}

// Bez zapamiętanej zakładki: przed startem gry „Start gry”, potem „Gracze”.
// Zapamiętana „Start gry” po starcie gry nie ma sensu — wtedy domyślna zakładka.
async function initialTab() {
  const saved = savedTab();
  let phase = null;
  try {
    ({ phase } = await api('GET', '/api/admin/game'));
  } catch {
    // bez fazy: zapamiętana albo domyślna
  }
  if (saved && !(saved === 'setup' && phase && phase !== 'setup')) return saved;
  return phase === 'setup' ? 'setup' : DEFAULT_TAB;
}

function remember(id) {
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // brak localStorage — zakładka po prostu nie zostanie zapamiętana
  }
}

async function start() {
  root.replaceChildren(h('main', { class: 'container' }, loadingView()));
  let me;
  try {
    ({ user: me } = await api('GET', '/api/me'));
  } catch (err) {
    if (err.handled) return;
    root.replaceChildren(h('main', { class: 'container' }, errorView(err, start)));
    return;
  }
  if (!me.isAdmin) {
    location.replace('/');
    return;
  }

  const main = h('main', { class: 'container container--wide', id: 'main' });
  const tabButtons = new Map();
  const tablist = h('div', { class: 'tabs', role: 'tablist', 'aria-label': 'Sekcje panelu' });

  function select(id, { focus = false } = {}) {
    remember(id);
    for (const [tabId, button] of tabButtons) {
      const on = tabId === id;
      button.setAttribute('aria-selected', String(on));
      button.tabIndex = on ? 0 : -1;
      if (on && focus) button.focus();
      // zakładki-pigułki przewijają się poziomo na telefonie: pokaż wybraną (bez przewijania strony)
      if (on) tablist.scrollLeft = button.offsetLeft - tablist.offsetLeft - (tablist.clientWidth - button.offsetWidth) / 2;
    }
    controller?.abort();
    controller = new AbortController();
    const { signal } = controller;
    const ctx = {
      me,
      signal,
      api: (method, path, body) => api(method, path, body, { signal }),
      selectTab: (tabId) => select(tabId, { focus: true }),
    };
    const tab = TABS.find((t) => t.id === id);
    main.setAttribute('aria-labelledby', `tab-${id}`);
    main.replaceChildren();
    Promise.resolve()
      .then(() => tab.module.mount(main, ctx))
      .catch((err) => {
        if (signal.aborted || err?.name === 'AbortError' || err?.handled) return;
        console.error('[hypiak] admin tab', err);
        main.replaceChildren(errorView(err, () => select(id)));
      });
  }

  for (const tab of TABS) {
    const button = h('button', {
      type: 'button',
      class: 'tab',
      role: 'tab',
      id: `tab-${tab.id}`,
      onclick: () => select(tab.id),
      onkeydown: (event) => {
        const step = { ArrowRight: 1, ArrowLeft: -1 }[event.key];
        if (!step) return;
        event.preventDefault();
        select(TABS[(TABS.indexOf(tab) + step + TABS.length) % TABS.length].id, { focus: true });
      },
    }, tab.label);
    tabButtons.set(tab.id, button);
    tablist.append(button);
  }
  main.setAttribute('role', 'tabpanel');

  root.replaceChildren(
    h(
      'header',
      { class: 'app-header' },
      h(
        'div',
        { class: 'app-header__inner app-header__inner--wide' },
        h(
          'div',
          { class: 'app-header__top' },
          h('div', { class: 'app-header__id' }, h('a', { href: '/admin.html', class: 'brand' }, 'Panel admina'), h('span', { class: 'app-header__user' }, me.displayName)),
          h('nav', { class: 'app-header__nav', 'aria-label': 'Nawigacja' }, h('a', { href: '/', class: 'btn btn--ghost btn--sm' }, 'Wróć do gry')),
        ),
        tablist,
      ),
    ),
    main,
  );
  select(await initialTab());
}

start();
