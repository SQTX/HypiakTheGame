// Zakładka „Wyniki i eksport”: wyniki widoczne dla admina dopiero po własnych rankingach (albo po fazie końcowej),
// plus pliki CSV do pobrania.

import { PHASE_LABELS, errorView, formatPoints as fmt, h, isSpecial, loadingView, toast, trackMeta } from '../ui.js';

const EXPORTS = [
  ['categories', 'Kategorie (wyniki głosowania)'],
  ['category-votes', 'Głosy na kategorie'],
  ['songs', 'Piosenki (wyniki)'],
  ['players', 'Ranking graczy'],
  ['song-rankings', 'Rankingi piosenek (każdy głosujący)'],
];

/** Miejsca z remisami: równe punkty → to samo miejsce (1, 2, 2, 4). */
function withPlaces(rows) {
  const cents = (x) => Math.round(Number(x) * 100); // jak na serwerze: remis = te same grosze punktów
  const sorted = [...rows].sort((a, b) => cents(b.points) - cents(a.points));
  let place = 0;
  return sorted.map((row, i) => {
    if (i === 0 || cents(row.points) !== cents(sorted[i - 1].points)) place = i + 1;
    return { ...row, place };
  });
}

async function download(event, kind) {
  event.preventDefault();
  const link = event.currentTarget;
  try {
    const res = await fetch(link.href, { credentials: 'same-origin' });
    if (res.status === 409) {
      toast('Ten eksport będzie dostępny później (po zakończeniu głosowania lub po Twoich rankingach).', { type: 'info' });
      return;
    }
    if (!res.ok) throw new Error(String(res.status));
    const url = URL.createObjectURL(await res.blob());
    const a = h('a', { href: url, download: `hypiak-${kind}.csv` });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  } catch {
    toast('Nie udało się pobrać pliku.', { type: 'error' });
  }
}

function exportSection() {
  return h(
    'section',
    { class: 'card stack' },
    h('h2', null, 'Eksport CSV'),
    h('p', { class: 'hint' }, 'Pliki w UTF-8 (polskie znaki), do otwarcia w arkuszu kalkulacyjnym. Część eksportów odblokowuje się dopiero później: wyniki piosenek i graczy — po zapisaniu własnych rankingów lub po zakończeniu gry.'),
    h(
      'ul',
      { class: 'export-list' },
      EXPORTS.map(([kind, label]) =>
        h('li', null, h('a', { class: 'btn btn--ghost btn--block', href: `/api/admin/export/${kind}.csv`, download: `hypiak-${kind}.csv`, onclick: (e) => download(e, kind) }, label)),
      ),
    ),
  );
}

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  let data;
  let phase;
  try {
    [data, { phase }] = await Promise.all([ctx.api('GET', '/api/admin/results'), ctx.api('GET', '/api/admin/game')]);
  } catch (err) {
    if (ctx.signal.aborted || err.handled) return;
    container.replaceChildren(errorView(err, () => mount(container, ctx)));
    return;
  }

  const body = [];
  if (data.locked) {
    const early = ['setup', 'categories_submit', 'categories_vote', 'categories_select', 'songs_submit'].includes(phase);
    body.push(
      h(
        'section',
        { class: 'card stack' },
        h('p', null, early ? 'Wyniki będą dostępne od fazy głosowania na piosenki.' : 'Wyniki zobaczysz po zapisaniu własnych rankingów we wszystkich kategoriach.'),
        h('p', { class: 'hint' }, `Bieżąca faza: ${PHASE_LABELS[phase] ?? phase}. Admin też jest graczem — wyniki odkrywają się dopiero po jego własnym głosowaniu.`),
        data.voted?.length
          ? [
              h('h2', null, 'Kto już zagłosował'),
              h('ul', { class: 'voted-list' }, data.voted.map((v) => h('li', { class: ['badge', v.done && 'badge--ok'] }, v.displayName, v.done ? ' ✓' : ' …'))),
            ]
          : null,
      ),
    );
  } else {
    for (const cat of data.categories) {
      const rows = withPlaces(cat.songs).map((s) =>
        h(
          'tr',
          null,
          h('td', { class: 'num', 'data-label': 'Miejsce' }, s.place),
          h('td', { 'data-label': 'Piosenka' }, h('div', null, h('strong', null, s.track.title), h('br'), h('span', { class: 'muted small' }, trackMeta(s.track)), isSpecial(s.multiplier) && [' ', h('span', { class: 'badge badge--accent' }, `${fmt(s.basePoints)} pkt × ${fmt(s.multiplier)}`)])),
          h('td', { 'data-label': 'Zgłaszający' }, s.submitters.map((x) => x.displayName).join(', '), s.submitters.length > 1 && [' ', h('span', { class: 'badge badge--accent' }, 'wspólna')]),
          h('td', { class: 'num', 'data-label': 'Punkty' }, fmt(s.points), s.submitters.length > 1 && h('span', { class: 'muted small' }, ` (${fmt(s.pointsPerSubmitter)} na osobę)`)),
        ),
      );
      body.push(
        h(
          'section',
          { class: 'stack' },
          h('h2', null, cat.name),
          rows.length
            ? h('div', { class: 'table-wrap' }, h('table', { class: 'table table--stack' }, h('thead', null, h('tr', null, ['Miejsce', 'Piosenka', 'Zgłaszający', 'Punkty'].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', null, rows)))
            : h('p', { class: 'muted' }, 'Brak piosenek.'),
        ),
      );
    }
    const players = withPlaces(data.players).map((p) => h('tr', null, h('td', { class: 'num', 'data-label': 'Miejsce' }, p.place), h('td', { 'data-label': 'Gracz' }, p.displayName), h('td', { class: 'num', 'data-label': 'Punkty' }, fmt(p.points))));
    body.push(
      h(
        'section',
        { class: 'stack' },
        h('h2', null, 'Ranking graczy'),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table table--stack' }, h('thead', null, h('tr', null, ['Miejsce', 'Gracz', 'Punkty'].map((t) => h('th', { scope: 'col' }, t)))), h('tbody', null, players))),
      ),
    );
  }

  container.replaceChildren(h('div', { class: 'admin-section' }, h('h2', null, 'Wyniki'), body, exportSection()));
}
