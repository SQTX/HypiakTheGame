// Wspólne narzędzia UI: tworzenie elementów, daty (Europe/Warsaw), zegar serwera,
// odliczanie, komunikaty (toast) i małe gotowe bloki (ładowanie, błąd, komunikat).
// Teksty z serwera trafiają do DOM wyłącznie jako węzły tekstowe — nigdy przez innerHTML.

export const PHASE_LABELS = {
  setup: 'Gra jeszcze się nie rozpoczęła',
  categories_submit: 'Zgłaszanie kategorii',
  categories_vote: 'Głosowanie na kategorie',
  categories_select: 'Wybór kategorii',
  songs_submit: 'Zgłaszanie piosenek',
  songs_vote: 'Głosowanie na piosenki',
  closed: 'Faza zakończona',
};

// ---------- elementy ----------

// Klucze ustawiane jako właściwości DOM (reszta przez setAttribute).
const PROP_KEYS = new Set(['value', 'checked', 'disabled', 'hidden', 'selected', 'required', 'readOnly', 'textContent']);

/**
 * h('button', { class: 'btn', onclick: fn, 'aria-label': 'x' }, 'Tekst', childNode, [więcej], null)
 * - class: string lub tablica (puste pomijane); dataset: obiekt; style: obiekt;
 * - on<zdarzenie>: funkcja → addEventListener; null/undefined/false → pomijane; true → pusty atrybut.
 * - dzieci: string/number → węzeł tekstowy, Node, tablice (spłaszczane), null/false/true → pomijane.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = Array.isArray(value) ? value.filter(Boolean).join(' ') : value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'style' && typeof value === 'object') Object.assign(el.style, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2).toLowerCase(), value);
    else if (PROP_KEYS.has(key)) el[key] = value;
    else el.setAttribute(key, value === true ? '' : String(value));
  }
  append(el, children);
  return el;
}

function append(el, children) {
  for (const child of children) {
    if (child === null || child === undefined || child === false || child === true) continue;
    if (Array.isArray(child)) append(el, child);
    else el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

// ---------- liczebniki ----------

/** Polska odmiana po liczbie: plural(1,'kategorię','kategorie','kategorii') → 'kategorię'; 2-4 (bez 12-14) → few; reszta → many. */
export function plural(n, one, few, many) {
  if (n === 1) return one;
  const tens = n % 100;
  const units = n % 10;
  return units >= 2 && units <= 4 && !(tens >= 12 && tens <= 14) ? few : many;
}

// ---------- punkty ----------

const pointsFormat = new Intl.NumberFormat('pl-PL', { maximumFractionDigits: 2 });

/** Punkty po polsku, najwyżej 2 miejsca po przecinku: 24.5 → „24,5”. */
export const formatPoints = (n) => pointsFormat.format(Math.round((Number(n) + Number.EPSILON) * 100) / 100);

/** Oznaczenie piosenki inaczej punktowanej: „punkty × 0,5”. */
export const multiplierLabel = (m) => `punkty × ${formatPoints(m)}`;
export const isSpecial = (m) => typeof m === 'number' && m !== 1;

// ---------- daty ----------

const formatters = new Map();
const DEFAULT_DATE = { weekday: 'long', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' };

/** Data w strefie Europe/Warsaw, domyślnie „piątek, 4 grudnia 20:00”. */
export function formatDate(iso, options = DEFAULT_DATE) {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  const key = JSON.stringify(options);
  if (!formatters.has(key)) {
    formatters.set(key, new Intl.DateTimeFormat('pl-PL', { timeZone: 'Europe/Warsaw', ...options }));
  }
  return formatters.get(key).format(date);
}

export const formatTime = (iso) => formatDate(iso, { hour: '2-digit', minute: '2-digit' });

// ---------- zegar serwera ----------
// Odliczania liczą od czasu serwera (serverNow z /api/state), więc źle ustawiony zegar telefonu nie ma znaczenia.

let clockOffset = 0;

export function syncClock(serverNowIso) {
  const t = Date.parse(serverNowIso);
  if (Number.isFinite(t)) clockOffset = t - Date.now();
}

export const serverNow = () => Date.now() + clockOffset;

// ---------- odliczanie ----------

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

export function splitDuration(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  return { days: Math.floor(s / 86400), hours: Math.floor(s / 3600) % 24, minutes: Math.floor(s / 60) % 60, seconds: s % 60 };
}

/** Krótki zapis pozostałego czasu: „3 d 4 h”, „5 h 12 min”, „12 min”, „mniej niż minutę”. */
export function formatRemaining(ms) {
  if (ms <= 0) return '0 min';
  const { days, hours, minutes } = splitDuration(ms);
  if (ms >= DAY) return `${days} d ${hours} h`;
  if (ms >= HOUR) return `${hours} h ${minutes} min`;
  if (ms >= MINUTE) return `${minutes} min`;
  return 'mniej niż minutę';
}

/**
 * Odlicza do `iso` (czas serwera), co sekundę wołając render(el, msLeft).
 * onEnd() wywoływane raz, gdy odliczanie dojdzie do zera — tylko jeśli na starcie termin był w przyszłości
 * (zabezpiecza przed pętlą odświeżeń, gdy serwer jeszcze nie przełączył fazy).
 * Zatrzymanie: zwrócona funkcja albo `signal` (AbortSignal).
 */
export function countdown(el, iso, { render = defaultRender, onEnd, signal } = {}) {
  const target = Date.parse(iso);
  if (!Number.isFinite(target)) {
    el.textContent = '—';
    return () => {};
  }
  let timer = null;
  let stopped = false;
  const wasRunning = target - serverNow() > 0;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  const tick = () => {
    if (stopped) return;
    const left = target - serverNow();
    render(el, Math.max(0, left));
    if (left <= 0) {
      stop();
      if (wasRunning) onEnd?.();
      return;
    }
    timer = setTimeout(tick, (left % 1000) + 20);
  };
  signal?.addEventListener('abort', stop, { once: true });
  tick();
  return stop;
}

function defaultRender(el, ms) {
  el.textContent = formatRemaining(ms);
}

// ---------- komunikaty ----------

let toastRegion = null;

/** Krótki komunikat na dole ekranu. type: 'ok' | 'error' | 'info'. */
export function toast(message, { type = 'ok', duration = 3200 } = {}) {
  if (!toastRegion?.isConnected) {
    toastRegion = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    document.body.append(toastRegion);
  }
  const item = h('div', { class: ['toast', `toast--${type}`] }, message);
  toastRegion.append(item);
  requestAnimationFrame(() => item.classList.add('toast--in'));
  setTimeout(() => {
    item.classList.remove('toast--in');
    setTimeout(() => item.remove(), 250);
  }, duration);
}

const GENERIC_ERRORS = {
  network: 'Brak połączenia z serwerem. Sprawdź internet i spróbuj ponownie.',
  wrong_phase: 'Faza gry właśnie się zmieniła.',
  unsupported_media_type: 'Przeglądarka wysłała dane w nieobsługiwanym formacie. Odśwież stronę i spróbuj ponownie.',
  music_unavailable: 'Serwis muzyczny chwilowo nie działa. Spróbuj ponownie za chwilę.',
};

/** Polski komunikat dla ApiError: najpierw mapa kodów widoku, potem ogólne. */
export function errorMessage(err, messages = {}) {
  const code = err?.code;
  if (code && messages[code]) return messages[code];
  if (code && GENERIC_ERRORS[code]) return GENERIC_ERRORS[code];
  if (err?.status >= 500) return 'Błąd serwera. Spróbuj ponownie za chwilę.';
  return 'Coś poszło nie tak. Odśwież stronę i spróbuj ponownie.';
}

// ---------- gotowe bloki ----------

export const loadingView = (text = 'Ładowanie…') => h('p', { class: 'loading', role: 'status' }, text);

export function messageCard({ title, text, children = [], tone } = {}) {
  return h(
    'section',
    { class: ['card', 'message-card', tone && `message-card--${tone}`] },
    title && h('h2', { class: 'message-card__title' }, title),
    text && h('p', { class: 'muted' }, text),
    children,
  );
}

export function errorView(err, onRetry) {
  return messageCard({
    title: 'Nie udało się wczytać danych',
    text: errorMessage(err),
    tone: 'error',
    children: onRetry && h('button', { type: 'button', class: 'btn btn--primary', onclick: onRetry }, 'Spróbuj ponownie'),
  });
}

/** Okładka utworu: <img> tylko dla adresów https://, w przeciwnym razie neutralny kwadrat. */
export function trackCover(track) {
  const url = typeof track?.coverUrl === 'string' && track.coverUrl.startsWith('https://') ? track.coverUrl : null;
  return url
    ? h('img', { class: 'cover', src: url, alt: '', width: 48, height: 48, loading: 'lazy', referrerpolicy: 'no-referrer' })
    : h('span', { class: 'cover cover--empty', 'aria-hidden': 'true' }, '♪');
}

/** „Artysta, Artysta · 2019” (rok pomijany, gdy brak). */
export const trackMeta = (track) => [Array.isArray(track.artists) ? track.artists.join(', ') : track.artists, track.year].filter(Boolean).join(' · ');
