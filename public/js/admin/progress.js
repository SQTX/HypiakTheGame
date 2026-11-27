// Zakładka „Postęp”: kto co zrobił; wiersze graczy, którzy jeszcze nic nie zrobili w bieżącej fazie, są podświetlone.

import { PHASE_LABELS, errorView, h, loadingView } from '../ui.js';

// Piosenek do zgłoszenia przez jednego gracza: kategorie × songsPerCategory.
const songSlots = (totals) => totals.qualified * (totals.songsPerCategory ?? 1);

// Czy aktywny gracz jeszcze nie zrobił nic wymaganego w danej fazie.
function missing(phase, p, totals) {
  switch (phase) {
    case 'categories_submit': return p.categories === 0;
    case 'categories_vote': return p.categoryVotes === 0;
    case 'songs_submit': return p.songs < songSlots(totals);
    case 'songs_vote': return p.rankings < totals.qualified;
    default: return false;
  }
}

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  async function load() {
    let data;
    try {
      data = await ctx.api('GET', '/api/admin/progress');
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      container.replaceChildren(errorView(err, load));
      return;
    }
    const { phase, players, totals } = data;
    const of = (n, total) => `${n} / ${total}`;
    const rows = players.map((p) => {
      const lacks = p.active && missing(phase, p, totals);
      return h(
        'tr',
        { class: [lacks && 'is-missing', !p.active && 'is-inactive'] },
        h('td', { 'data-label': 'Gracz' }, p.displayName, !p.active && ' (nieaktywny)', lacks && h('span', { class: 'badge badge--danger', style: { marginLeft: '8px' } }, 'brak')),
        h('td', { class: 'num', 'data-label': 'Kategorie' }, p.categories),
        h('td', { class: 'num', 'data-label': 'Oceny kategorii' }, p.categoryVotes),
        h('td', { class: 'num', 'data-label': 'Piosenki' }, of(p.songs, songSlots(totals))),
        h('td', { class: 'num', 'data-label': 'Rankingi' }, of(p.rankings, totals.qualified)),
      );
    });
    container.replaceChildren(
      h(
        'div',
        { class: 'admin-section' },
        h('h2', null, 'Postęp'),
        h('p', null, 'Faza: ', h('strong', null, PHASE_LABELS[phase] ?? phase)),
        h('p', { class: 'hint' }, `Kategorii: ${totals.categories}, zakwalifikowanych: ${totals.qualified}, aktywnych graczy: ${totals.players}. Na czerwono: aktywni gracze, którzy w bieżącej fazie jeszcze nie zrobili wymaganych rzeczy.`),
        h(
          'div',
          { class: 'table-wrap' },
          h(
            'table',
            { class: 'table table--stack' },
            h('thead', null, h('tr', null, ['Gracz', 'Kategorie', 'Oceny kategorii', 'Piosenki', 'Rankingi'].map((t) => h('th', { scope: 'col' }, t)))),
            h('tbody', null, rows),
          ),
        ),
        h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: load }, 'Odśwież')),
      ),
    );
  }
  await load();
}
