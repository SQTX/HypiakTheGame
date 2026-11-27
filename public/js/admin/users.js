// Zakładka „Gracze”: lista kont z PIN-ami (widoczne celowo), przełączniki admin/aktywny, zmiana PIN, dodawanie.

import { errorMessage, errorView, h, loadingView, toast } from '../ui.js';

export const USER_ERRORS = {
  bad_login: 'Login: 2–32 znaków — małe litery, cyfry, kropka, myślnik lub podkreślnik.',
  bad_pin: 'PIN musi mieć dokładnie 4 cyfry.',
  login_taken: 'Taki login już istnieje.',
  bad_name: 'Nazwa musi mieć 1–40 znaków.',
  bad_body: 'Nieprawidłowe dane.',
  self: 'Nie możesz odebrać uprawnień admina ani dezaktywować własnego konta.',
  not_found: 'Nie znaleziono takiego gracza.',
};

const randomPin = () => {
  const [n] = crypto.getRandomValues(new Uint32Array(1));
  return String(n % 10000).padStart(4, '0');
};

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  const tableBox = h('div');
  const createdBox = h('div');
  let users = [];
  let editingId = null;

  async function load() {
    try {
      ({ users } = await ctx.api('GET', '/api/admin/users'));
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return;
      tableBox.replaceChildren(errorView(err, load));
      return;
    }
    renderTable();
  }

  async function patch(user, body, okText) {
    try {
      await ctx.api('PATCH', `/api/admin/users/${user.id}`, body);
      if (okText) toast(okText);
    } catch (err) {
      if (ctx.signal.aborted || err.handled) return false;
      toast(errorMessage(err, USER_ERRORS), { type: 'error' });
      await load();
      return false;
    }
    await load();
    return true;
  }

  function pinForm(user) {
    const input = h('input', {
      class: 'input input--pin-inline',
      type: 'text',
      inputmode: 'numeric',
      pattern: '\\d{4}',
      maxlength: 4,
      autocomplete: 'off',
      'aria-label': `Nowy PIN dla ${user.displayName}`,
      placeholder: '0000',
    });
    const save = h('button', { type: 'submit', class: 'btn btn--primary btn--sm' }, 'Zapisz');
    return h(
      'form',
      {
        class: 'row',
        novalidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          if (!/^\d{4}$/.test(input.value)) {
            toast(USER_ERRORS.bad_pin, { type: 'error' });
            return;
          }
          save.disabled = true;
          editingId = null;
          await patch(user, { pin: input.value }, `Nowy PIN dla ${user.displayName}: ${input.value}`);
        },
      },
      input,
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => (input.value = randomPin()) }, 'Losuj'),
      save,
      h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { editingId = null; renderTable(); } }, 'Anuluj'),
    );
  }

  function renderTable() {
    const rows = users.map((u) => {
      const isMe = u.id === ctx.me.id;
      const toggle = (label, key) =>
        h('label', { class: 'check' }, h('input', {
          type: 'checkbox',
          checked: u[key],
          'aria-label': `${label}: ${u.displayName}`,
          onchange: async (event) => {
            event.target.disabled = true;
            await patch(u, { [key]: event.target.checked });
          },
        }));
      return h(
        'tr',
        { class: !u.active && 'is-inactive' },
        h('td', { 'data-label': 'Login' }, u.login, isMe && ' (Ty)'),
        h('td', { 'data-label': 'Nazwa' }, u.displayName),
        h('td', { 'data-label': 'PIN' }, h('span', { class: 'pin' }, u.pin)),
        h('td', { 'data-label': 'Admin' }, toggle('Admin', 'isAdmin')),
        h('td', { 'data-label': 'Aktywny' }, toggle('Aktywny', 'active')),
        h(
          'td',
          { 'data-label': '', class: 'cell-actions' },
          editingId === u.id
            ? pinForm(u)
            : h('button', { type: 'button', class: 'btn btn--ghost btn--sm', onclick: () => { editingId = u.id; renderTable(); } }, 'Zmień PIN'),
        ),
      );
    });
    tableBox.replaceChildren(
      h(
        'div',
        { class: 'table-wrap' },
        h(
          'table',
          { class: 'table table--stack' },
          h('thead', null, h('tr', null, ['Login', 'Nazwa', 'PIN', 'Admin', 'Aktywny', ''].map((t) => h('th', { scope: 'col' }, t)))),
          h('tbody', null, rows),
        ),
      ),
    );
    const focused = tableBox.querySelector('input[type=text]');
    focused?.focus();
  }

  function addForm() {
    const login = h('input', { class: 'input', id: 'nu-login', autocomplete: 'off', autocapitalize: 'none', required: true, maxlength: 32 });
    const name = h('input', { class: 'input', id: 'nu-name', autocomplete: 'off', maxlength: 40, placeholder: 'domyślnie jak login' });
    const pin = h('input', { class: 'input', id: 'nu-pin', inputmode: 'numeric', maxlength: 4, autocomplete: 'off', placeholder: 'losowy' });
    const admin = h('input', { type: 'checkbox', id: 'nu-admin' });
    const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
    const submit = h('button', { type: 'submit', class: 'btn btn--primary' }, 'Dodaj gracza');
    return h(
      'form',
      {
        class: 'card stack',
        novalidate: true,
        onsubmit: async (event) => {
          event.preventDefault();
          error.hidden = true;
          const body = { login: login.value.trim().toLowerCase() };
          if (name.value.trim()) body.displayName = name.value.trim();
          if (pin.value.trim()) body.pin = pin.value.trim();
          if (admin.checked) body.isAdmin = true;
          submit.disabled = true;
          try {
            const created = await ctx.api('POST', '/api/admin/users', body);
            createdBox.replaceChildren(
              h(
                'section',
                { class: 'card stack', role: 'status' },
                h('h2', null, `Dodano: ${body.login}`),
                h('p', { class: 'muted' }, 'PIN do przekazania graczowi:'),
                h('p', { class: 'new-pin' }, created.pin),
              ),
            );
            event.target.reset();
            await load();
          } catch (err) {
            if (ctx.signal.aborted || err.handled) return;
            error.textContent = errorMessage(err, USER_ERRORS);
            error.hidden = false;
          } finally {
            submit.disabled = false;
          }
        },
      },
      h('h2', null, 'Dodaj gracza'),
      h(
        'div',
        { class: 'grid-form' },
        h('div', { class: 'field' }, h('label', { for: 'nu-login' }, 'Login'), login),
        h('div', { class: 'field' }, h('label', { for: 'nu-name' }, 'Nazwa wyświetlana'), name),
        h('div', { class: 'field' }, h('label', { for: 'nu-pin' }, 'PIN (4 cyfry, opcjonalnie)'), pin),
      ),
      h('label', { class: 'check' }, admin, 'Administrator'),
      error,
      h('div', { class: 'row' }, submit),
    );
  }

  container.replaceChildren(
    h(
      'div',
      { class: 'admin-section' },
      h('h2', null, 'Gracze'),
      h('p', { class: 'hint' }, 'Zmiana PIN-u odblokowuje zablokowane konto i wylogowuje gracza ze wszystkich urządzeń. Dezaktywowany gracz nie może się zalogować, ale jego dane zostają.'),
      createdBox,
      tableBox,
      addForm(),
    ),
  );
  tableBox.replaceChildren(loadingView());
  await load();
}
