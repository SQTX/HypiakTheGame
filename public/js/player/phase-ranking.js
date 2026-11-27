// Faza 4 — gracz układa ranking cudzych piosenek w każdej kategorii (własne są już wykluczone przez serwer).
// Punkty za miejsce wg D8: 1. = X+2, potem X−1 … 1 (X = długość listy). Zmiana kolejności: przeciąganie
// (SortableJS, uchwyt .drag) albo przyciski ▲/▼. „Zapisz ranking” wysyła kolejność; niezapisane zmiany ostrzegają przy wyjściu.
//
// Każda kategoria ma osobną podstronę (#kategoria/<id>); bez hasha widać listę kategorii. Niezapisany ranking
// zostaje w pamięci przy przechodzeniu między podstronami. Podstrona kategorii ustawia na <body>
// data-category="<id>" i data-category-slug="<slug nazwy>" — hak pod tematyczne tło danej kategorii w CSS.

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

const ROUTE = /^#kategoria\/(\d+)$/;

/** „Lorem na lato #1” → „lorem-na-lato-1” (polskie znaki bez ogonków). */
export function slugify(name) {
  return name
    .toLocaleLowerCase('pl')
    .replace(/ł/g, 'l')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

function setBodyTheme(cat) {
  const b = document.body.dataset;
  if (cat) {
    b.category = String(cat.id);
    b.categorySlug = slugify(cat.name);
  } else {
    delete b.category;
    delete b.categorySlug;
  }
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
  const sections = [];
  let stepper = null; // pasek kroków bieżącej strony (odmalowywany przy każdej zmianie)
  const updateSummary = () => {
    const done = sections.filter((s) => s.isSaved()).length;
    summary.textContent = `${done} z ${sections.length}`;
    stepper?.paint();
  };

  const beforeUnload = (e) => {
    if (sections.some((s) => s.isDirty())) {
      e.preventDefault();
      e.returnValue = '';
    }
  };
  window.addEventListener('beforeunload', beforeUnload);
  ctx.signal.addEventListener('abort', () => window.removeEventListener('beforeunload', beforeUnload), { once: true });

  // Po „Zapisz i dalej”: następna niezapisana kategoria (dalej na liście, potem od początku), a gdy wszystko gotowe — lista.
  const goNext = (cat) => {
    const i = sections.findIndex((s) => s.cat === cat);
    const rest = [...sections.slice(i + 1), ...sections.slice(0, i)];
    const next = rest.find((s) => !s.isSaved());
    location.hash = next ? `#kategoria/${next.cat.id}` : '';
    if (!next) toast('Wszystkie rankingi zapisane!');
  };
  const userId = ctx.state?.user?.id;
  for (const cat of categories) {
    // bez znanego gracza nie zapisujemy szkicu wcale
    const draftKey = userId ? `${DRAFT_PREFIX}${userId}:${cat.id}` : null;
    sections.push(createSection(cat, ctx, { onChange: updateSummary, onGone: reload, onNext: goNext, draftKey }));
  }
  updateSummary();

  const overviewItems = sections.map((s, i) =>
    h(
      'li',
      null,
      h(
        'a',
        { class: 'card rank-link', href: `#kategoria/${s.cat.id}` },
        h('span', { class: 'rank-link__num muted small' }, `${i + 1}.`),
        h('span', { class: 'rank-link__name' }, s.cat.name),
        s.statusBadges('list'),
        h('span', { class: 'rank-link__arrow', 'aria-hidden': 'true' }, '›'),
      ),
    ),
  );
  const stepperSlot = h('div');
  const overview = h(
    'section',
    { class: 'stack' },
    intro,
    h('div', { class: 'progress-block' }, h('p', null, 'Zapisano ', summary), stepperSlot),
    h('ul', { class: 'card-list' }, overviewItems),
  );

  // Pasek kroków: kółko na kategorię — ✓ zapisana, obwódka = bieżąca, linia wypełnia się za zapisanymi.
  function buildStepper(current) {
    const items = sections.map((s, i) =>
      h(
        'li',
        { class: 'step' },
        h(
          'a',
          {
            class: 'step__dot',
            href: `#kategoria/${s.cat.id}`,
            'aria-label': `Kategoria ${i + 1}: ${s.cat.name}`,
            'aria-current': i === current ? 'step' : null,
          },
          String(i + 1),
        ),
      ),
    );
    const list = h('ol', { class: 'stepper', 'aria-label': 'Postęp rankingów' }, items);
    const paint = () => {
      sections.forEach((s, i) => {
        const done = s.isSaved();
        const li = items[i];
        li.classList.toggle('step--done', done);
        li.classList.toggle('step--current', i === current);
        li.classList.toggle('step--dirty', s.isDirty());
        li.firstChild.textContent = done ? '✓' : String(i + 1);
      });
    };
    paint();
    const wrap = h('div', { class: 'stepper-wrap' }, list);
    // przewiń pasek tak, by bieżące kółko było widoczne (bez przewijania strony)
    requestAnimationFrame(() => {
      const dot = items[current]?.firstChild;
      if (dot) wrap.scrollLeft = dot.offsetLeft - wrap.clientWidth / 2 + dot.offsetWidth / 2;
    });
    return { el: wrap, paint };
  }

  // Spis treści: rozwijana lista wszystkich kategorii ze statusem (szybkie przełączanie).
  function buildToc(current) {
    return h(
      'details',
      { class: 'toc' },
      h('summary', { class: 'btn btn--ghost btn--sm toc__toggle' }, 'Spis treści'),
      h(
        'ol',
        { class: 'toc__list card' },
        sections.map((s, i) =>
          h(
            'li',
            null,
            h(
              'a',
              { class: `toc__link${i === current ? ' toc__link--current' : ''}`, href: `#kategoria/${s.cat.id}`, 'aria-current': i === current ? 'page' : null },
              h('span', { class: 'toc__mark', 'aria-hidden': 'true' }, s.isSaved() ? '✓' : s.isDirty() ? '•' : String(i + 1)),
              h('span', { class: 'toc__name' }, s.cat.name),
              h('span', { class: 'muted small' }, s.isSaved() ? 'zapisano' : s.isDirty() ? 'niezapisane' : 'do zrobienia'),
            ),
          ),
        ),
      ),
    );
  }

  function categoryPage(index) {
    const s = sections[index];
    const prev = sections[index - 1];
    const next = sections[index + 1];
    const navLink = (target, label, cls) =>
      target ? h('a', { class: `btn btn--ghost btn--sm ${cls}`, href: `#kategoria/${target.cat.id}` }, label) : h('span');
    return h(
      'section',
      { class: 'stack category-page', dataset: { category: String(s.cat.id), categorySlug: slugify(s.cat.name) } },
      h(
        'nav',
        { class: 'category-page__top' },
        h('a', { class: 'btn btn--ghost btn--sm', href: '#' }, '‹ Wszystkie'),
        h('span', { class: 'muted small' }, `${index + 1} z ${sections.length}`),
        buildToc(index),
      ),
      stepper.el,
      h(
        'header',
        { class: 'category-page__head' },
        h('h1', { class: 'category-page__title' }, s.cat.name),
        s.cat.description && h('p', { class: 'muted' }, s.cat.description),
        s.statusBadges('page'),
      ),
      s.el,
      h('nav', { class: 'category-page__nav' }, navLink(prev, '‹ Poprzednia', 'category-page__prev'), navLink(next, 'Następna ›', 'category-page__next')),
    );
  }

  function route() {
    if (ctx.signal.aborted) return;
    const m = ROUTE.exec(location.hash);
    const index = m ? sections.findIndex((s) => s.cat.id === Number(m[1])) : -1;
    stepper = buildStepper(index);
    if (index >= 0) {
      setBodyTheme(sections[index].cat);
      container.replaceChildren(categoryPage(index));
    } else {
      setBodyTheme(null);
      stepperSlot.replaceChildren(stepper.el);
      container.replaceChildren(overview);
    }
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);
  ctx.signal.addEventListener(
    'abort',
    () => {
      window.removeEventListener('hashchange', route);
      setBodyTheme(null);
    },
    { once: true },
  );
  route();
}

// Szkic niezapisanej kolejności trzymany w przeglądarce (localStorage) — wraca po ponownym wejściu,
// ale nie liczy się jako głos, dopóki gracz nie kliknie „Zapisz”.
const DRAFT_PREFIX = 'hypiak:ranking-draft:';

/** Usuwa wszystkie szkice rankingów z tej przeglądarki (wywoływane przy wylogowaniu). */
export function clearRankingDrafts() {
  try {
    for (const key of Object.keys(localStorage)) if (key.startsWith(DRAFT_PREFIX)) localStorage.removeItem(key);
  } catch {
    // brak dostępu do localStorage — nic do sprzątania
  }
}

const draft = {
  read(key, ids) {
    if (!key) return null;
    try {
      const v = JSON.parse(localStorage.getItem(key) ?? 'null');
      const ok = Array.isArray(v) && v.length === ids.length && new Set(v).size === v.length && v.every((id) => ids.includes(id));
      return ok ? v : null;
    } catch {
      return null;
    }
  },
  write(key, order) {
    if (!key) return;
    try {
      localStorage.setItem(key, JSON.stringify(order));
    } catch {
      // brak miejsca / tryb prywatny — szkic to tylko wygoda
    }
  },
  clear(key) {
    if (!key) return;
    try {
      localStorage.removeItem(key);
    } catch {
      // jw.
    }
  },
};

function createSection(cat, ctx, { onChange, onGone, onNext, draftKey }) {
  const { signal } = ctx;
  const songs = new Map(cat.songs.map((t) => [t.spotifyId, t]));
  let saved = Boolean(cat.saved);
  const serverOrder = cat.songs.map((t) => t.spotifyId);
  let savedOrder = serverOrder.join('\n'); // kolejność z serwera (zapisana albo startowa)
  let order = draft.read(draftKey, serverOrder) ?? serverOrder;
  let saving = false;

  const badgeSets = []; // [badge, dirtyBadge] na liście kategorii i na podstronie
  const list = h('ol', { class: 'rank-list' });
  const saveBtn = h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => save(false) }, 'Zapisz');
  const nextBtn = h('button', { type: 'button', class: 'btn btn--primary', onclick: () => save(true) }, 'Zapisz i dalej ›');

  const isDirty = () => order.join('\n') !== savedOrder;
  const isSaved = () => saved && !isDirty();

  function paintBadges() {
    for (const [badge, dirtyBadge] of badgeSets) {
      badge.textContent = saved ? 'zapisano' : 'do zrobienia';
      badge.className = saved ? 'badge badge--ok' : 'badge badge--danger';
      dirtyBadge.hidden = !isDirty();
    }
    saveBtn.disabled = saving || (saved && !isDirty());
    nextBtn.disabled = saving;
    nextBtn.textContent = saving ? 'Zapisywanie…' : saved && !isDirty() ? 'Dalej ›' : 'Zapisz i dalej ›';
  }

  // Jeden komplet znaczków na miejsce (lista / podstrona) — tworzony raz, potem tylko odmalowywany.
  const badgeEls = new Map();
  function statusBadges(where) {
    if (!badgeEls.has(where)) {
      const pair = [h('span', { class: 'badge' }), h('span', { class: 'badge badge--accent', hidden: true }, 'niezapisane zmiany')];
      badgeSets.push(pair);
      badgeEls.set(where, h('span', { class: 'rank-status' }, pair[1], pair[0]));
      paintBadges();
    }
    return badgeEls.get(where);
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
    if (isDirty()) draft.write(draftKey, order);
    else draft.clear(draftKey);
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

  async function save(thenNext) {
    if (saving) return;
    if (thenNext && saved && !isDirty()) return onNext(cat); // nic do zapisania — tylko przejdź dalej
    saving = true;
    const sent = [...order];
    saveBtn.textContent = 'Zapisywanie…';
    paintBadges();
    try {
      await ctx.api('PUT', `/api/rankings/${cat.id}`, { order: sent });
      if (signal.aborted) return;
      saved = true;
      savedOrder = sent.join('\n');
      draft.clear(draftKey);
      toast('Zapisano ranking');
      if (thenNext) queueMicrotask(() => onNext(cat));
    } catch (err) {
      if (signal.aborted || err.handled) return;
      toast(`Nie zapisano rankingu. ${errorMessage(err, ERRORS)}`, { type: 'error', duration: 5000 });
      if (err.code === 'bad_ranking' || err.code === 'bad_category') onGone();
    } finally {
      saving = false;
      if (!signal.aborted) {
        saveBtn.textContent = 'Zapisz';
        changed();
      }
    }
  }

  paintRows();
  paintBadges();

  const el = h(
    'div',
    { class: 'card rank-section' },
    cat.songs.length === 0 ? h('p', { class: 'muted' }, 'Brak cudzych piosenek w tej kategorii.') : list,
    cat.songs.length > 0 && h('div', { class: 'rank-actions' }, saveBtn, nextBtn),
    cat.songs.length > 0 && h('p', { class: 'muted small' }, 'Niezapisaną kolejność pamięta ta przeglądarka — możesz wrócić później. Głos liczy się dopiero po zapisaniu.'),
  );
  return { cat, el, isSaved, isDirty, statusBadges };
}
