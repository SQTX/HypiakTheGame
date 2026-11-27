// Faza 4 — ranking piosenek. Tymczasowy widok; pełny ekran dostarcza Task 12 (ten sam kontrakt mount(container, ctx)).

import { messageCard } from '../ui.js';

export function mount(container) {
  container.replaceChildren(messageCard({ title: 'Głosowanie na piosenki', text: 'Ten ekran pojawi się wkrótce.' }));
}
