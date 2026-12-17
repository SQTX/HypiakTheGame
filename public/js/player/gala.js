// Gala wyników (D17): rysuje migawkę z GET /api/gala i prosi o następną w chwili `nextAt` (zegar serwera).
// Klient nie zna przyszłych etapów, więc po odświeżeniu lub powrocie do karty po prostu trafia w bieżący moment.

import { formatPoints, h, isSpecial, loadingView, messageCard, plural, serverNow, syncClock, trackCover, trackMeta } from '../ui.js';

const RETRY_MS = 2000;
const TIMEOUT_MS = 8000;
const COUNT_MS = 1400; // rosnące punkty
const SWAP_MS = 1000; // zamiana miejsc
const MEDALS = { 1: 'gold', 2: 'silver', 3: 'bronze' };
const STAGE_PLACES = { low: [4, 5], bronze: [3], silver: [2], gold: [1] };

const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const pointsLabel = (n) => `${formatPoints(n)} ${Number.isInteger(Math.round(n * 100) / 100) ? plural(Math.round(n), 'punkt', 'punkty', 'punktów') : 'punktu'}`;

export function mountGala(container, ctx) {
  const { signal } = ctx;
  let timer = null;
  let request = 0;
  let view = null;
  let shown = null;

  const later = (ms) => {
    clearTimeout(timer);
    if (!signal.aborted) timer = setTimeout(load, Math.max(0, ms));
  };

  async function load() {
    const mine = ++request;
    let snap;
    try {
      snap = await ctx.api('GET', '/api/gala', undefined, { signal: AbortSignal.timeout(TIMEOUT_MS) });
      if (!snap) throw new Error('pusta odpowiedź');
    } catch (err) {
      if (signal.aborted || mine !== request) return;
      later(RETRY_MS); // także gdy widok zaraz zostanie przeładowany — przerwie to signal
      if (err.handled) return;
      // Ponawiamy sami, więc nie każemy graczowi niczego klikać.
      if (view) view.notice('Brak połączenia z galą — łączę ponownie…');
      else container.replaceChildren(loadingView('Brak połączenia z galą — łączę ponownie…'));
      return;
    }
    if (signal.aborted || mine !== request) return;
    syncClock(snap.serverNow);

    if (snap.status === 'waiting' && snap.startsAt === ctx.state.revealAt) {
      later(Date.parse(snap.startsAt) - serverNow() + 50); // zegar przeglądarki wyprzedził serwer o ułamek sekundy
      return;
    }
    if (snap.status === 'waiting' || snap.status === 'none') {
      ctx.refresh(); // termin przesunięty — wracamy do odliczania
      later(RETRY_MS); // gdyby odświeżenie się nie udało
      return;
    }
    container.classList.add('container--wide');
    if (snap.status === 'done') {
      clearTimeout(timer);
      shown = 'done';
      container.replaceChildren(doneView(snap));
      return;
    }
    if (!view) {
      view = liveView(signal);
      container.replaceChildren(view.el);
    }
    view.notice(null);
    if (shown !== snap.step) view.update(snap, shown === snap.step - 1);
    shown = snap.step;
    later(Math.max(100, Date.parse(snap.nextAt) - serverNow() + 30));
  }

  signal.addEventListener('abort', () => clearTimeout(timer), { once: true });
  // Karta w tle ma spowolnione timery: po powrocie od razu doganiamy galę.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && shown !== 'done' && load(), { signal });
  container.replaceChildren(loadingView('Gala się zaczyna…'));
  load();
}

// ---------- gala na żywo ----------

function liveView(signal) {
  const stage = h('div', { class: 'gala__stage' });
  const board = createBoard(signal);
  const spoken = h('p', { class: 'visually-hidden', role: 'status' });
  const notice = h('p', { class: 'gala__notice', hidden: true });
  const el = h('section', { class: 'gala', 'aria-label': 'Gala wyników' }, notice, stage, h('div', { class: 'gala__board' }, h('h2', null, 'Gracze'), board.el), spoken);
  let category = null; // { number, songs: Map(spotifyId → element), list }

  function showCategory(snap, animate) {
    if (category?.number !== snap.category.number) {
      const list = h('ol', { class: 'gala-songs' });
      category = { number: snap.category.number, songs: new Map(), list };
      stage.replaceChildren(
        h(
          'header',
          { class: 'gala__title' },
          h('p', { class: 'label' }, `Kategoria ${snap.category.number} z ${snap.category.total}`),
          h('h1', null, snap.category.name),
        ),
        list,
      );
    }
    const featured = STAGE_PLACES[snap.type] ?? [];
    for (const song of snap.songs) {
      let item = category.songs.get(song.track.spotifyId);
      if (!item) {
        item = songItem(song);
        if (animate) {
          item.classList.add('is-new');
          // bez tego ponowne wstawienie do listy odtwarzałoby animację od nowa
          item.addEventListener('animationend', (e) => e.target === e.currentTarget && e.currentTarget.classList.remove('is-new'));
        }
        category.songs.set(song.track.spotifyId, item);
      }
      item.classList.toggle('is-featured', featured.includes(song.place));
      category.list.append(item); // serwer daje kolejność od najlepszego miejsca
    }
  }

  return {
    el,
    notice(text) {
      notice.hidden = !text;
      notice.textContent = text ?? '';
    },
    /** animate = poprzedni etap był na ekranie; po dołączeniu w trakcie rysujemy od razu stan bieżący. */
    update(snap, animate) {
      el.dataset.type = snap.type;
      if (snap.category) {
        showCategory(snap, animate);
      } else {
        category = null;
        stage.replaceChildren(
          snap.podium.length
            ? h('div', { class: 'gala__finale' }, h('p', { class: 'label' }, 'Wielki finał'), podiumView(snap.podium))
            : h('div', { class: 'gala__intro' }, h('p', { class: 'label' }, 'Na żywo'), h('h1', null, 'Gala Hypiak The Game'), h('p', { class: 'muted' }, 'Zaczynamy! Poznajcie wyniki, kategoria po kategorii.')),
        );
      }
      board.update(snap.board, animate && snap.type === 'table');
      spoken.textContent = announce(snap);
    },
  };
}

function announce(snap) {
  if (snap.type === 'title') return `Kategoria ${snap.category.number} z ${snap.category.total}: ${snap.category.name}`;
  if (snap.podium.length) {
    const place = Math.min(...snap.podium.map((p) => p.place));
    return `Miejsce ${place}: ${snap.podium.filter((p) => p.place === place).map((p) => `${p.name}, ${pointsLabel(p.points)}`).join('; ')}`;
  }
  return snap.songs
    .filter((s) => STAGE_PLACES[snap.type]?.includes(s.place))
    .map((s) => `Miejsce ${s.place}: ${s.track.title}, ${trackMeta(s.track)}. Zgłasza ${s.submitters.join(', ')}. ${pointsLabel(s.points)}.`)
    .join(' ');
}

function songItem(song) {
  const shared = song.submitters.length > 1;
  return h(
    'li',
    { class: ['gala-song', MEDALS[song.place] && `gala-song--${MEDALS[song.place]}`] },
    h('span', { class: 'gala-song__place', 'aria-label': `Miejsce ${song.place}` }, song.place),
    trackCover(song.track),
    h(
      'div',
      { class: 'gala-song__text' },
      h('strong', { class: 'gala-song__title' }, song.track.title),
      h('span', { class: 'gala-song__meta' }, trackMeta(song.track)),
      h('span', { class: 'gala-song__by' }, shared ? 'Zgłaszają: ' : 'Zgłasza: ', h('strong', null, song.submitters.join(', '))),
    ),
    h('div', { class: 'gala-song__points' }, h('strong', null, `+${formatPoints(song.points)}`), isSpecial(song.multiplier) && h('span', null, `${formatPoints(song.basePoints)} × ${formatPoints(song.multiplier)}`), shared && h('span', null, `po ${formatPoints(song.pointsPerSubmitter)}`)),
  );
}

// ---------- tabela graczy ----------

function createBoard(signal) {
  const el = h('ol', { class: 'board' });
  const rows = new Map(); // id → { el, place, total, gain, points }
  let swapTimer = null;
  signal?.addEventListener('abort', () => clearTimeout(swapTimer), { once: true });

  function rowFor(p) {
    if (!rows.has(p.id)) {
      const place = h('span', { class: 'board__place' });
      const gain = h('span', { class: 'board__gain' });
      const total = h('span', { class: 'board__points' });
      const row = h('li', { class: 'board__row' }, place, h('span', { class: 'board__name' }, p.name), gain, total);
      row.style.setProperty('--h', p.hue);
      rows.set(p.id, { el: row, place, gain, total, points: 0 });
    }
    return rows.get(p.id);
  }

  function arrange(list, animate) {
    const tops = new Map(list.map((p) => [p.id, rows.get(p.id).el.getBoundingClientRect().top]));
    for (const p of list) {
      const row = rows.get(p.id);
      row.place.textContent = p.points > 0 ? p.place : '–';
      el.append(row.el);
    }
    if (!animate) return;
    for (const p of list) {
      const row = rows.get(p.id).el;
      const dy = tops.get(p.id) - row.getBoundingClientRect().top;
      if (!dy) continue;
      row.style.zIndex = dy > 0 ? 2 : 1; // awansujący przejeżdża nad spadającym
      row.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: SWAP_MS, easing: 'cubic-bezier(0.3, 0, 0.2, 1)' }).onfinish = () => {
        row.style.zIndex = '';
      };
    }
  }

  function countUp(row, from, to) {
    const started = performance.now();
    const frame = (now) => {
      if (signal?.aborted || row.points !== to) return;
      const t = Math.min(1, (now - started) / COUNT_MS);
      row.total.textContent = formatPoints(t < 1 ? Math.round(from + (to - from) * (1 - (1 - t) ** 3)) : to);
      if (t < 1) requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }

  return {
    el,
    update(list, animate = false) {
      clearTimeout(swapTimer);
      const move = animate && !calm() && rows.size > 0;
      const max = Math.max(1, ...list.map((p) => p.points));
      for (const p of list) {
        const row = rowFor(p);
        const from = row.points;
        row.points = p.points;
        row.gain.textContent = p.gain > 0 ? `+${formatPoints(p.gain)}` : '';
        row.el.style.setProperty('--w', `${(p.points / max) * 100}%`);
        if (move && from !== p.points) countUp(row, from, p.points);
        else row.total.textContent = formatPoints(p.points);
      }
      if (move) swapTimer = setTimeout(() => arrange(list, true), COUNT_MS + 300);
      else arrange(list, false);
    },
  };
}

// ---------- podium i wyniki po gali ----------

function podiumView(players) {
  const column = (place) => {
    const here = players.filter((p) => p.place === place);
    return h(
      'li',
      { class: ['podium__col', `podium__col--${MEDALS[place]}`, here.length === 0 && 'is-hidden'] },
      h('div', { class: 'podium__who' }, here.map((p) => {
        const name = h('strong', { class: 'podium__name' }, p.name);
        name.style.setProperty('--h', p.hue);
        return [name, h('span', { class: 'podium__points' }, pointsLabel(p.points))];
      })),
      h('div', { class: 'podium__block', 'aria-hidden': 'true' }, place),
    );
  };
  return h('ol', { class: 'podium' }, [2, 1, 3].map(column));
}

function doneView(snap) {
  if (!snap.categories.length) return messageCard({ title: 'Wyniki', text: 'W tej grze nie było piosenek do ogłoszenia.' });
  const board = createBoard();
  board.update(snap.board);
  return h(
    'section',
    { class: 'gala gala--done' },
    h('header', { class: 'gala__title' }, h('p', { class: 'label' }, 'Po gali'), h('h1', null, 'Wyniki')),
    snap.podium.length > 0 && podiumView(snap.podium),
    h('div', { class: 'gala__board' }, h('h2', null, 'Gracze'), board.el),
    h(
      'div',
      { class: 'gala__categories' },
      h('h2', null, 'Piosenki w kategoriach'),
      snap.categories.map((c) =>
        h('details', { class: 'gala-category' }, h('summary', null, h('span', null, c.name), h('span', { class: 'muted small' }, `${c.songs.length} ${plural(c.songs.length, 'piosenka', 'piosenki', 'piosenek')}`)), h('ol', { class: 'gala-songs' }, c.songs.map(songItem))),
      ),
    ),
  );
}
