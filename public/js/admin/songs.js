// Zakładka „Piosenki”: zgłoszone utwory w każdej zakwalifikowanej kategorii (wspólne oznaczone).

import { errorView, h, loadingView, trackCover, trackMeta } from '../ui.js';

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  let data;
  try {
    data = await ctx.api('GET', '/api/admin/songs');
  } catch (err) {
    if (ctx.signal.aborted || err.handled) return;
    container.replaceChildren(errorView(err, () => mount(container, ctx)));
    return;
  }
  const sections = data.categories.map(({ category, songs }) =>
    h(
      'section',
      { class: 'card' },
      h('h2', null, category.name, ' ', h('span', { class: 'badge' }, songs.length)),
      songs.length === 0
        ? h('p', { class: 'muted' }, 'Nikt jeszcze nie zgłosił piosenki.')
        : songs.map(({ track, submitters }) =>
            h(
              'div',
              { class: 'song-line' },
              trackCover(track),
              h('div', { class: 'song-line__body' }, h('strong', null, track.title), h('span', { class: 'muted small' }, trackMeta(track))),
              h('div', { class: 'row' }, submitters.length > 1 && h('span', { class: 'badge badge--accent' }, 'wspólna'), h('span', { class: 'small' }, submitters.join(', '))),
            ),
          ),
    ),
  );
  container.replaceChildren(
    h(
      'div',
      { class: 'admin-section' },
      h('h2', null, 'Piosenki'),
      sections.length ? sections : h('p', { class: 'muted' }, 'Piosenki pojawią się po starcie fazy zgłaszania piosenek.'),
    ),
  );
}
