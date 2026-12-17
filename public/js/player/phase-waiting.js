// Fazy bez akcji gracza: setup i categories_select (komunikat oczekiwania) oraz closed (odliczanie do gali, potem gala).

import { countdown, formatDate, h, messageCard, serverNow, splitDuration } from '../ui.js';
import { mountGala } from './gala.js';

const WAITING = {
  setup: {
    title: 'Czekamy na start gry',
    text: 'Organizatorzy przygotowują grę. Gdy ruszy zgłaszanie kategorii, zobaczysz je tutaj.',
  },
  categories_select: {
    title: 'Admini wybierają kategorie',
    text: 'Głosowanie na kategorie zakończone. Gdy lista zakwalifikowanych kategorii będzie gotowa, ruszy zgłaszanie piosenek.',
  },
};

export function mount(container, ctx) {
  if (ctx.state.phase === 'closed') return mountClosed(container, ctx);
  const copy = WAITING[ctx.state.phase] ?? WAITING.setup;
  container.replaceChildren(
    messageCard({
      ...copy,
      children: h('p', { class: 'muted small' }, 'Nie musisz nic robić — zajrzyj tu później.'),
    }),
  );
}

const UNITS = [
  ['days', 'dni'],
  ['hours', 'godz.'],
  ['minutes', 'min'],
  ['seconds', 's'],
];

// Termin gali może się zmienić, gdy gracze czekają, oglądają galę albo mają otwarte wyniki (powtórka) —
// sprawdzamy co 30 s, żeby nikt nie przegapił startu.
const RECHECK_MS = 30_000;

function watchRevealDate({ state, api, refresh, signal }) {
  const timer = setInterval(async () => {
    try {
      const fresh = await api('GET', '/api/state');
      if (!signal.aborted && (fresh.phase !== state.phase || fresh.revealAt !== state.revealAt)) refresh();
    } catch {
      // brak sieci — spróbujemy za chwilę
    }
  }, RECHECK_MS);
  signal.addEventListener('abort', () => clearInterval(timer), { once: true });
}

function mountClosed(container, ctx) {
  const { state, signal } = ctx;
  const { revealAt } = state;
  watchRevealDate(ctx);
  if (revealAt && Date.parse(revealAt) <= serverNow()) return mountGala(container, ctx);
  if (!revealAt) {
    container.replaceChildren(
      messageCard({
        title: 'Głosowanie zakończone',
        text: 'Data gali z wynikami zostanie podana wkrótce.',
      }),
    );
    return;
  }

  const values = Object.fromEntries(UNITS.map(([key]) => [key, h('span', { class: 'countdown__value' }, '0')]));
  const timer = h(
    'div',
    { class: 'countdown', role: 'timer', 'aria-live': 'off' },
    UNITS.map(([key, label]) => h('div', { class: 'countdown__unit' }, values[key], h('span', { class: 'countdown__label' }, label))),
  );
  container.replaceChildren(
    h(
      'section',
      { class: 'card reveal' },
      h('p', { class: 'reveal__lead' }, 'Głosowanie zakończone. Gala z wynikami zacznie się za:'),
      timer,
      h('p', { class: 'muted small' }, `Start gali: ${formatDate(revealAt)}`),
      h('p', { class: 'hint' }, 'Gala leci na żywo, dla wszystkich w tym samym momencie. Zostaw tę stronę otwartą — ruszy sama.'),
    ),
  );
  countdown(timer, revealAt, {
    signal,
    render: (_el, ms) => {
      const parts = splitDuration(ms);
      for (const [key] of UNITS) values[key].textContent = String(parts[key]).padStart(key === 'days' ? 1 : 2, '0');
      timer.setAttribute('aria-label', `${parts.days} dni, ${parts.hours} godz., ${parts.minutes} min`);
    },
    onEnd: () => mountGala(container, ctx),
  });
}
