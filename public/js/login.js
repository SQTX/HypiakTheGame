// Strona logowania: login + 4-cyfrowy PIN. Zalogowanego od razu przenosi dalej.

import { api } from './api.js';
import { errorMessage, formatTime } from './ui.js';

const form = document.getElementById('login-form');
const loginInput = document.getElementById('login');
const pinInput = document.getElementById('pin');
const errorBox = document.getElementById('login-error');
const submit = document.getElementById('login-submit');

// Tylko ścieżki tej samej strony (np. /admin.html) — bez przekierowań na obce adresy.
function nextUrl() {
  const next = new URLSearchParams(location.search).get('next');
  return next && /^\/(?![/\\])/.test(next) && !next.startsWith('/login.html') ? next : '/';
}

function showError(message, field) {
  errorBox.textContent = message;
  errorBox.hidden = !message;
  for (const input of [loginInput, pinInput]) input.toggleAttribute('aria-invalid', input === field);
  field?.focus();
}

api('GET', '/api/me')
  .then(() => location.replace(nextUrl()))
  .catch(() => loginInput.focus());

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
