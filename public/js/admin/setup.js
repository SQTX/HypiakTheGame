// Zakładka „Start gry”: lista kontrolna przed startem (faza setup) — zasady (limity), gracze, harmonogram, start.
// Każda sekcja ma znacznik ✓ / !; „Rozpocznij grę” działa dopiero, gdy sekcje 1–3 są w porządku.
// Po starcie zakładka zostaje, ale pokazuje tylko zasady (do odczytu) i „Gra już trwa”.

import { PHASE_LABELS, errorMessage, errorView, formatDate, h, loadingView, plural, toast } from '../ui.js';
import { SCHEDULE_ERRORS, SCHEDULE_KEYS } from './game.js';
import { USER_ERRORS } from './users.js';

const MIN_PLAYERS = 2;
const SHORT_DATE = { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' };

const RULES = [
  ['categoriesPerPlayer', 'Kategorii na gracza', 'Ile pomysłów na kategorie zgłasza każdy gracz w fazie 1. Przy 1 głosowanie na kategorie niczego nie zmienia — każda przechodzi automatycznie.'],
  ['songsPerCategory', 'Piosenek na kategorię', 'Ile różnych piosenek każdy gracz wybiera do każdej kategorii w fazie 3.'],
];

const SETTINGS_ERRORS = {
  bad_settings: 'Podaj liczby całkowite z dozwolonego zakresu.',
  settings_locked: 'Gra już trwa — zasad nie można już zmienić.',
  settings_conflict: 'Nie można zmniejszyć limitu — w grze są już dane ponad nowy limit. Zresetuj grę albo zostaw wyższy limit.',
};

const START_ERRORS = {
  schedule_missing: 'Brak terminu końca zgłaszania kategorii — ustaw harmonogram.',
  deadline_passed: 'Termin końca zgłaszania kategorii już minął — przesuń go w harmonogramie.',
  bad_phase: 'Nie udało się uruchomić fazy. Odśwież stronę.',
};

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  let data;
  try {
    const [rules, { users }, game] = await Promise.all([
      ctx.api('GET', '/api/admin/settings'),
      ctx.api('GET', '/api/admin/users'),
      ctx.api('GET', '/api/admin/game'),
    ]);
    data = { ...rules, users, game };
  } catch (err) {
    if (ctx.signal.aborted || err.handled) return;
    container.replaceChildren(errorView(err, () => mount(container, ctx)));
    return;
  }
  if (ctx.signal.aborted) return;
  if (!data.editable || data.game.phase !== 'setup') {
    container.replaceChildren(runningView(data));
    return;
  }
  renderChecklist(container, ctx, data);
}

// --- wspólne kawałki ---

function mark(ok, okText, badText) {
  return h('span', { class: ['setup-mark', ok ? 'setup-mark--ok' : 'setup-mark--warn'], role: 'img', 'aria-label': ok ? okText : badText }, ok ? '✓' : '!');
}

function sectionCard(number, title) {
  const status = h('span', { class: 'setup-step__status' });
  const summary = h('p', { class: 'hint setup-step__summary' });
  const content = h('div', { class: 'stack' });
  const el = h(
    'li',
    { class: 'card stack setup-step' },
    h('div', { class: 'setup-step__head' }, status, h('h3', { class: 'setup-step__title' }, `${number}. ${title}`)),
    summary,
    content,
  );
  return {
    el,
    content,
    set(ok, text) {
      status.replaceChildren(mark(ok, 'gotowe', 'wymaga uwagi'));
      summary.textContent = text;
      el.classList.toggle('setup-step--ok', ok);
    },
  };
}

function rulesList(settings) {
  return h(
    'dl',
    { class: 'setup-rules' },
    RULES.map(([key, label]) => [h('dt', null, label), h('dd', null, String(settings[key]))]),
  );
}

function runningView({ settings, game }) {
  return h(
    'div',
    { class: 'admin-section' },
    h('h2', null, 'Start gry'),
    h(
      'section',
      { class: 'card stack' },
      h('h3', null, 'Gra już trwa'),
      h('p', null, 'Bieżąca faza: ', h('strong', null, PHASE_LABELS[game.phase] ?? game.phase)),
      h('p', { class: 'hint' }, 'Zasady można zmieniać tylko przed startem gry (po resecie gry wracają do edycji).'),
      rulesList(settings),
    ),
  );
}

// --- lista kontrolna ---

function renderChecklist(container, ctx, data) {
  const { limits } = data;
  let { settings, users, game } = data;
  const steps = [];
  const update = () => {
    for (const s of steps) s.update();
    start.update();
  };

  // 1. Zasady
  const rules = sectionCard(1, 'Zasady');
  const inputs = new Map(
    RULES.map(([key]) => [key, h('input', { class: 'input input--inline', type: 'number', id: `rule-${key}`, min: limits[key][0], max: limits[key][1], step: 1, inputmode: 'numeric', required: true, value: String(settings[key]) })]),
  );
  const rulesError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const rulesSave = h('button', { type: 'submit', class: 'btn btn--primary' }, 'Zapisz zasady');
  const rulesDirty = () => RULES.some(([key]) => inputs.get(key).value.trim() !== String(settings[key]));
  rules.content.append(
    h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        oninput: () => {
          rulesError.hidden = true;
          update();
        },
        onsubmit: async (event) => {
          event.preventDefault();
          const body = {};
          for (const [key] of RULES) {
            const raw = inputs.get(key).value.trim();
            const value = /^\d+$/.test(raw) ? Number(raw) : NaN;
            if (!(value >= limits[key][0] && value <= limits[key][1])) {
              rulesError.textContent = `${RULES.find((r) => r[0] === key)[1]}: podaj liczbę od ${limits[key][0]} do ${limits[key][1]}.`;
              rulesError.hidden = false;
              inputs.get(key).focus();
              return;
            }
            body[key] = value;
          }
          rulesSave.disabled = true;
          try {
            ({ settings } = await ctx.api('PUT', '/api/admin/settings', body));
            if (ctx.signal.aborted) return;
            for (const [key, input] of inputs) input.value = String(settings[key]);
            toast('Zasady zapisane.');
            update();
          } catch (err) {
            if (ctx.signal.aborted || err.handled) return;
            rulesError.textContent = errorMessage(err, SETTINGS_ERRORS);
            rulesError.hidden = false;
            if (err.code === 'settings_locked') mount(container, ctx);
          } finally {
            rulesSave.disabled = false;
          }
        },
      },
      RULES.map(([key, label, hint]) =>
        h(
          'div',
          { class: 'field' },
          h('label', { for: `rule-${key}` }, `${label} (${limits[key][0]}–${limits[key][1]})`),
          inputs.get(key),
          h('p', { class: 'hint' }, hint),
        ),
      ),
      rulesError,
      h('div', { class: 'row' }, rulesSave),
    ),
  );
  steps.push({
    ok: () => !rulesDirty(),
    update() {
      const c = settings.categoriesPerPlayer;
      const s = settings.songsPerCategory;
      rules.set(
        this.ok(),
        rulesDirty()
          ? 'Masz niezapisane zmiany — zapisz zasady.'
          : `${c} ${plural(c, 'kategoria', 'kategorie', 'kategorii')} na gracza, ${s} ${plural(s, 'piosenka', 'piosenki', 'piosenek')} na kategorię.`,
      );
    },
  });

  // 2. Gracze
  const players = sectionCard(2, 'Gracze');
  const loginList = h('ul', { class: 'chip-list', 'aria-label': 'Aktywni gracze' });
  const createdBox = h('div');
  const addLogin = h('input', { class: 'input', id: 'setup-login', autocomplete: 'off', autocapitalize: 'none', maxlength: 32, required: true });
  const addName = h('input', { class: 'input', id: 'setup-name', autocomplete: 'off', maxlength: 40, placeholder: 'domyślnie jak login' });
  const addPin = h('input', { class: 'input', id: 'setup-pin', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', placeholder: 'losowy' });
  const addError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const addSubmit = h('button', { type: 'submit', class: 'btn btn--primary' }, 'Dodaj gracza');
  players.content.append(
    loginList,
    createdBox,
    h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          addError.hidden = true;
          const body = { login: addLogin.value.trim().toLowerCase() };
          if (addName.value.trim()) body.displayName = addName.value.trim();
          if (addPin.value.trim()) body.pin = addPin.value.trim();
          addSubmit.disabled = true;
          try {
            const created = await ctx.api('POST', '/api/admin/users', body);
            ({ users } = await ctx.api('GET', '/api/admin/users'));
            if (ctx.signal.aborted) return;
            createdBox.replaceChildren(
              h(
                'div',
                { class: 'summary-box', role: 'status' },
                h('p', null, 'Dodano: ', h('strong', null, created.login ?? body.login), '. PIN do przekazania graczowi:'),
                h('p', { class: 'new-pin' }, created.pin),
              ),
            );
            event.target.reset();
            update();
          } catch (err) {
            if (ctx.signal.aborted || err.handled) return;
            addError.textContent = errorMessage(err, USER_ERRORS);
            addError.hidden = false;
          } finally {
            addSubmit.disabled = false;
          }
        },
      },
      h('h4', { class: 'setup-step__sub' }, 'Dodaj gracza'),
      h(
        'div',
        { class: 'grid-form' },
        h('div', { class: 'field' }, h('label', { for: 'setup-login' }, 'Login'), addLogin),
        h('div', { class: 'field' }, h('label', { for: 'setup-name' }, 'Nazwa wyświetlana'), addName),
        h('div', { class: 'field' }, h('label', { for: 'setup-pin' }, 'PIN (4 cyfry, opcjonalnie)'), addPin),
      ),
      addError,
      h(
        'div',
        { class: 'row' },
        addSubmit,
        h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => ctx.selectTab?.('users') }, 'PIN-y i edycja — zakładka Gracze'),
      ),
    ),
  );
  steps.push({
    ok: () => users.filter((u) => u.active).length >= MIN_PLAYERS,
    update() {
      const active = users.filter((u) => u.active);
      const n = active.length;
      loginList.replaceChildren(...active.map((u) => h('li', { class: 'badge' }, u.login)));
      players.set(
        this.ok(),
        `${n} ${plural(n, 'aktywny gracz', 'aktywnych graczy', 'aktywnych graczy')} (razem z adminami).` +
          (this.ok() ? '' : ` Do gry potrzeba co najmniej ${MIN_PLAYERS}.`),
      );
    },
  });

  // 3. Harmonogram
  const schedule = sectionCard(3, 'Harmonogram');
  const dates = h('dl', { class: 'setup-dates' });
  const scheduleError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const defaultsBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--primary',
      onclick: async () => {
        const anySet = SCHEDULE_KEYS.some(([key]) => game.schedule?.[key]);
        if (anySet && !confirm('Nadpisać obecne terminy? Każdy kolejny termin będzie 7 dni po poprzednim, licząc od teraz.')) return;
        scheduleError.hidden = true;
        defaultsBtn.disabled = true;
        try {
          const fresh = await ctx.api('GET', '/api/admin/game'); // świeże „teraz + 7 dni”
          await ctx.api('PUT', '/api/admin/game/schedule', fresh.defaults);
          game = await ctx.api('GET', '/api/admin/game');
          if (ctx.signal.aborted) return;
          toast('Harmonogram ustawiony.');
          update();
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return;
          scheduleError.textContent = errorMessage(err, SCHEDULE_ERRORS);
          scheduleError.hidden = false;
        } finally {
          defaultsBtn.disabled = false;
        }
      },
    },
    'Ustaw co 7 dni od teraz',
  );
  schedule.content.append(
    dates,
    scheduleError,
    h('div', { class: 'row' }, defaultsBtn, h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => ctx.selectTab?.('game') }, 'Edytuj ręcznie — zakładka Gra')),
  );
  const isFuture = (iso) => Boolean(iso) && Date.parse(iso) > Date.now();
  steps.push({
    ok: () => SCHEDULE_KEYS.every(([key]) => isFuture(game.schedule?.[key])),
    update() {
      dates.replaceChildren(
        ...SCHEDULE_KEYS.map(([key, label]) => {
          const at = game.schedule?.[key];
          return [
            h('dt', null, label),
            h('dd', { class: !isFuture(at) && 'setup-dates__bad' }, at ? formatDate(at, SHORT_DATE) : 'brak', at && !isFuture(at) && ' (minął)'),
          ];
        }).flat(),
      );
      const missing = SCHEDULE_KEYS.filter(([key]) => !game.schedule?.[key]).length;
      const past = SCHEDULE_KEYS.filter(([key]) => game.schedule?.[key] && !isFuture(game.schedule[key])).length;
      schedule.set(
        this.ok(),
        this.ok()
          ? 'Wszystkie terminy ustawione.'
          : [missing && `Brakuje terminów: ${missing}.`, past && `Terminy w przeszłości: ${past}.`].filter(Boolean).join(' '),
      );
    },
  });

  // 4. Start
  const startCard = sectionCard(4, 'Start');
  const startError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const startBtn = h(
    'button',
    {
      type: 'button',
      class: 'btn btn--primary btn--block',
      onclick: async () => {
        if (!steps.every((s) => s.ok())) return;
        if (!confirm('Rozpocząć grę?\n\nGracze od razu zobaczą fazę zgłaszania kategorii. Zasad (limitów) nie będzie już można zmienić.')) return;
        startError.hidden = true;
        startBtn.disabled = true;
        try {
          await ctx.api('POST', '/api/admin/game/phase', { phase: 'categories_submit' });
          if (ctx.signal.aborted) return;
          toast('Gra rozpoczęta!');
          mount(container, ctx);
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return;
          startError.textContent = errorMessage(err, START_ERRORS);
          startError.hidden = false;
          start.update();
        }
      },
    },
    'Rozpocznij grę',
  );
  startCard.content.append(startError, startBtn);
  const start = {
    update() {
      const ready = steps.every((s) => s.ok());
      startBtn.disabled = !ready;
      startCard.set(ready, ready ? 'Wszystko gotowe — możesz zaczynać.' : 'Najpierw popraw sekcje oznaczone „!”.');
    },
  };

  container.replaceChildren(
    h(
      'div',
      { class: 'admin-section' },
      h('h2', null, 'Start gry'),
      h('p', { class: 'hint' }, 'Przed startem ustaw zasady, dodaj graczy i harmonogram. Gra zaczyna się fazą zgłaszania kategorii.'),
      h('ol', { class: 'setup-list' }, rules.el, players.el, schedule.el, startCard.el),
    ),
  );
  update();
}
