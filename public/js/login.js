// Strona logowania: ekran startowy z „Zagraj”, potem login + 4-cyfrowy PIN. Zalogowanego od razu przenosi dalej.
// Z ?next= (wygasła sesja) ekran startowy jest pomijany — od razu formularz.

import { api } from './api.js';
import { safeNext } from './safe-next.js';
import { errorMessage, formatTime } from './ui.js';

const form = document.getElementById('login-form');
const loginInput = document.getElementById('login');
const pinInput = document.getElementById('pin');
const errorBox = document.getElementById('login-error');
const submit = document.getElementById('login-submit');
const startScreen = document.getElementById('start-screen');
const loginPanel = document.getElementById('login-panel');
const playButton = document.getElementById('start-play');
const backButton = document.getElementById('login-back');

// Tylko ścieżki tej samej strony (np. /admin.html) — bez przekierowań na obce adresy.
const nextUrl = () => safeNext(new URLSearchParams(location.search).get('next'), location.origin);

// Widok: 'start' (ekran startowy) albo 'login' (formularz). Ukryty panel jest `inert` — poza kolejnością Tab.
function showView(view, { focus = false } = {}) {
  document.body.dataset.view = view;
  startScreen.inert = view !== 'start';
  loginPanel.inert = view !== 'login';
  if (focus) (view === 'login' ? loginInput : playButton).focus();
}

showView(new URLSearchParams(location.search).has('next') ? 'login' : 'start');
playButton.addEventListener('click', () => showView('login', { focus: true }));
backButton.addEventListener('click', () => showView('start', { focus: true }));

function showError(message, field) {
  if (message) showView('login');
  errorBox.textContent = message;
  errorBox.hidden = !message;
  for (const input of [loginInput, pinInput]) input.toggleAttribute('aria-invalid', input === field);
  field?.focus();
}

api('GET', '/api/me')
  .then(() => location.replace(nextUrl()))
  .catch(() => (document.body.dataset.view === 'login' ? loginInput : playButton).focus());

pinInput.addEventListener('input', () => {
  const digits = pinInput.value.replace(/\D/g, '').slice(0, 4);
  if (digits !== pinInput.value) pinInput.value = digits;
});

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  const login = loginInput.value.trim();
  const pin = pinInput.value;
  if (!login) return showError('Wpisz login.', loginInput);
  if (!/^\d{4}$/.test(pin)) return showError('PIN to dokładnie 4 cyfry.', pinInput);

  showError('');
  submit.disabled = true;
  submit.textContent = 'Logowanie…';
  try {
    await api('POST', '/api/login', { login, pin });
    location.replace(nextUrl());
  } catch (err) {
    pinInput.value = '';
    if (err.status === 401) showError('Nieprawidłowy login lub PIN', pinInput);
    else if (err.status === 423) {
      const until = err.body?.until;
      showError(until ? `Konto zablokowane do ${formatTime(until)}` : 'Konto chwilowo zablokowane. Spróbuj później.', null);
    } else showError(errorMessage(err), null);
    submit.disabled = false;
    submit.textContent = 'Zaloguj';
  }
});
