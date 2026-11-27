// Fazy bez akcji gracza: setup i categories_select (komunikat oczekiwania) oraz closed (duży timer do ogłoszenia wyników).

import { countdown, formatDate, h, messageCard, splitDuration } from '../ui.js';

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

function mountClosed(container, { state, signal }) {
  const { revealAt } = state;
  if (!revealAt) {
    container.replaceChildren(
      messageCard({
        title: 'Głosowanie zakończone',
        text: 'Data ogłoszenia wyników zostanie podana wkrótce.',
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
  const pendingView = h(
    'section',
    { class: 'card reveal' },
    h('p', { class: 'reveal__lead' }, 'Głosowanie zakończone. Wyniki zostaną ogłoszone za:'),
    timer,
    h('p', { class: 'muted small' }, `Ogłoszenie: ${formatDate(revealAt)}`),
  );
  const doneView = () =>
    h(
      'section',
      { class: 'card reveal reveal--done' },
      h('h2', { class: 'reveal__title' }, 'Wyniki ogłoszone'),
      h('p', { class: 'muted' }, 'Wyniki poznacie od organizatorów gry. Dziękujemy za wspólną zabawę!'),
    );

  container.replaceChildren(pendingView);
  countdown(timer, revealAt, {
    signal,
    render: (_el, ms) => {
      const parts = splitDuration(ms);
      for (const [key] of UNITS) values[key].textContent = String(parts[key]).padStart(key === 'days' ? 1 : 2, '0');
      timer.setAttribute('aria-label', `${parts.days} dni, ${parts.hours} godz., ${parts.minutes} min`);
      if (ms <= 0) container.replaceChildren(doneView());
    },
  });
}
