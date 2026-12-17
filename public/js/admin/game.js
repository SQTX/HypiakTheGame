// Zakładka „Gra”: bieżąca faza, harmonogram (datetime-local w strefie przeglądarki) i ręczna zmiana fazy.

import { PHASE_LABELS, errorMessage, errorView, formatDate, h, loadingView, toast } from '../ui.js';

export const SCHEDULE_KEYS = [
  ['categories_submit', 'Koniec zgłaszania kategorii'],
  ['categories_vote', 'Koniec głosowania na kategorie'],
  ['songs_submit', 'Koniec zgłaszania piosenek'],
  ['songs_vote', 'Koniec głosowania na piosenki'],
  ['reveal', 'Start gali z wynikami'],
];

export const SCHEDULE_ERRORS = {
  bad_body: 'Nieprawidłowe dane harmonogramu.',
  bad_date: 'Któraś z dat jest nieprawidłowa.',
  reveal_past: 'Start gali musi być w przyszłości — inaczej wyniki pokazałyby się od razu, bez odliczania.',
  schedule_order: 'Terminy muszą być w kolejności: zgłaszanie kategorii → głosowanie na kategorie → zgłaszanie piosenek → głosowanie na piosenki → start gali.',
};

const PHASE_ERRORS = {
  bad_phase: 'Nieznana faza.',
  use_confirm: 'Fazę 3 (i dalsze) uruchamia się przyciskiem w zakładce Kategorie.',
  deadline_passed: 'Termin tej fazy już minął — najpierw przesuń go w harmonogramie.',
  schedule_missing: 'Brak terminu w harmonogramie dla tej fazy — uzupełnij i zapisz harmonogram.',
  use_reset: 'Do etapu „przed startem” wraca się tylko przez reset gry (zakładka Gra, na dole).',
};

const pad = (n) => String(n).padStart(2, '0');

/** ISO → wartość pola datetime-local (czas lokalny przeglądarki). */
export function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** Wartość datetime-local → ISO (UTC) albo null, gdy puste. */
export function fromLocalInput(value) {
  if (!value) return null;
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? undefined : d.toISOString();
}

export async function mount(container, ctx) {
  container.replaceChildren(loadingView());
  let game;
  try {
    game = await ctx.api('GET', '/api/admin/game');
  } catch (err) {
    if (ctx.signal.aborted || err.handled) return;
    container.replaceChildren(errorView(err, () => mount(container, ctx)));
    return;
  }

  game.schedule ??= {};
  const phaseLine = h('strong', null, PHASE_LABELS[game.phase] ?? game.phase);

  // --- harmonogram ---
  const inputs = new Map(
    SCHEDULE_KEYS.map(([key]) => [key, h('input', { class: 'input', type: 'datetime-local', id: `sch-${key}`, value: toLocalInput(game.schedule?.[key]) })]),
  );
  const scheduleError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const saveSchedule = h('button', { type: 'submit', class: 'btn btn--primary' }, 'Zapisz harmonogram');
  const scheduleForm = h(
    'form',
    {
      class: 'card stack',
      onsubmit: async (event) => {
        event.preventDefault();
        scheduleError.hidden = true;
        const body = {};
        for (const [key, input] of inputs) {
          const iso = fromLocalInput(input.value);
          if (iso === undefined) {
            scheduleError.textContent = SCHEDULE_ERRORS.bad_date;
            scheduleError.hidden = false;
            return;
          }
          if (input.value !== toLocalInput(game.schedule?.[key])) body[key] = iso;
        }
        if (!Object.keys(body).length) {
          toast('Brak zmian do zapisania.', { type: 'info' });
          return;
        }
        saveSchedule.disabled = true;
        try {
          await ctx.api('PUT', '/api/admin/game/schedule', body);
          for (const [key, iso] of Object.entries(body)) game.schedule[key] = iso;
          toast('Harmonogram zapisany.');
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return;
          scheduleError.textContent = errorMessage(err, SCHEDULE_ERRORS);
          scheduleError.hidden = false;
        } finally {
          saveSchedule.disabled = false;
        }
      },
    },
    h('h2', null, 'Harmonogram'),
    h('p', { class: 'hint' }, 'Godziny podajesz w czasie lokalnym tej przeglądarki (zwykle Europe/Warsaw); gracze widzą je w czasie warszawskim. Pusty termin = brak automatycznego przejścia.'),
    h('p', { class: 'hint' }, 'Gala z wynikami rusza sama, u wszystkich naraz, w terminie „Start gali”. Jeśli zamkniesz głosowanie ręcznie już po tym terminie, ustaw nowy — do tego czasu gracze nie zobaczą wyników.'),
    h('div', { class: 'grid-form' }, SCHEDULE_KEYS.map(([key, label]) => h('div', { class: 'field' }, h('label', { for: `sch-${key}` }, label), inputs.get(key)))),
    scheduleError,
    h(
      'div',
      { class: 'row' },
      saveSchedule,
      h(
        'button',
        {
          type: 'button',
          class: 'btn btn--ghost',
          onclick: () => {
            for (const [key, input] of inputs) input.value = toLocalInput(game.defaults?.[key]);
            toast('Wypełniono co 7 dni — zapisz, aby zatwierdzić.', { type: 'info' });
          },
        },
        'Wypełnij co 7 dni',
      ),
    ),
  );

  // --- ręczna zmiana fazy ---
  const select = h(
    'select',
    { class: 'input', id: 'phase-select' },
    // „Przed startem” tylko przez reset gry (serwer i tak odrzuca: use_reset).
    Object.entries(PHASE_LABELS).map(([value, label]) =>
      h('option', { value, selected: value === game.phase, disabled: value === 'setup' && game.phase !== 'setup' }, label)),
  );
  const phaseError = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const phaseBtn = h('button', { type: 'submit', class: 'btn btn--ghost' }, 'Przełącz fazę');
  const phaseForm = h(
    'form',
    {
      class: 'card stack',
      onsubmit: async (event) => {
        event.preventDefault();
        phaseError.hidden = true;
        const phase = select.value;
        if (phase === game.phase) return;
        if (!confirm(`Przełączyć grę na fazę „${PHASE_LABELS[phase]}”?\n\nDane graczy (kategorie, głosy, piosenki, rankingi) zostają zachowane — zmienia się tylko etap gry.`)) return;
        phaseBtn.disabled = true;
        try {
          const res = await ctx.api('POST', '/api/admin/game/phase', { phase });
          game.phase = res.phase;
          phaseLine.textContent = PHASE_LABELS[res.phase] ?? res.phase;
          toast('Faza zmieniona.');
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return;
          phaseError.textContent = errorMessage(err, PHASE_ERRORS);
          phaseError.hidden = false;
          select.value = game.phase;
        } finally {
          phaseBtn.disabled = false;
        }
      },
    },
    h('h2', null, 'Ręczna zmiana fazy'),
    h('p', { class: 'hint' }, 'Normalnie fazy zmieniają się same według harmonogramu. Ręczna zmiana nie usuwa żadnych danych. Fazę 3 (zgłaszanie piosenek) uruchamia się w zakładce Kategorie.'),
    h('div', { class: 'field' }, h('label', { for: 'phase-select' }, 'Faza'), select),
    phaseError,
    h('div', { class: 'row' }, phaseBtn),
  );

  container.replaceChildren(
    h(
      'div',
      { class: 'admin-section' },
      h('h2', null, 'Gra'),
      h('p', null, 'Bieżąca faza: ', phaseLine),
      scheduleForm,
      phaseForm,
      resetCard(ctx),
    ),
  );
}

// --- strefa niebezpieczna: reset gry ---
// Dwa kroki: „Zresetuj grę…” odsłania formularz, w którym trzeba wpisać RESET. Serwer najpierw robi kopię bazy.
const RESET_WORD = 'RESET';
const RESET_ERRORS = {
  confirm_required: `Wpisz dokładnie ${RESET_WORD}, aby potwierdzić.`,
  backup_exists: 'Kopia zapasowa o tej nazwie już istnieje — nic nie usunięto. Spróbuj ponownie za chwilę.',
};

function resetCard(ctx) {
  const input = h('input', { class: 'input', id: 'reset-confirm', autocomplete: 'off', spellcheck: false, placeholder: RESET_WORD });
  const error = h('p', { class: 'form-error', role: 'alert', hidden: true });
  const submit = h('button', { type: 'submit', class: 'btn btn--danger-solid', disabled: true }, 'Usuń dane gry');
  input.addEventListener('input', () => {
    submit.disabled = input.value.trim() !== RESET_WORD;
  });
  const form = h(
    'form',
    {
      class: 'stack',
      hidden: true,
      onsubmit: async (event) => {
        event.preventDefault();
        if (input.value.trim() !== RESET_WORD) return;
        error.hidden = true;
        submit.disabled = true;
        try {
          const res = await ctx.api('POST', '/api/admin/game/reset', { confirm: RESET_WORD });
          toast(res.backup ? `Gra zresetowana. Kopia zapasowa: ${res.backup}` : 'Gra zresetowana.', { duration: 6000 });
          location.reload();
        } catch (err) {
          if (ctx.signal.aborted || err.handled) return;
          error.textContent = errorMessage(err, RESET_ERRORS);
          error.hidden = false;
          submit.disabled = false;
        }
      },
    },
    h(
      'p',
      null,
      'Zostaną usunięte wszystkie kategorie, oceny, zgłoszone piosenki, rankingi, harmonogram i historia faz. ',
      'Piosenki z zakończonej gry trafią do archiwum w zakładce „Kolejna edycja”. ',
      'Konta graczy, PIN-y i zablokowane słowa zostają. Gra wraca do etapu „przed startem”. ',
      'Przed usunięciem serwer zapisze kopię zapasową bazy.',
    ),
    h('div', { class: 'field' }, h('label', { for: 'reset-confirm' }, `Aby potwierdzić, wpisz ${RESET_WORD}`), input),
    error,
    h(
      'div',
      { class: 'row' },
      submit,
      h('button', { type: 'button', class: 'btn btn--ghost', onclick: () => { form.hidden = true; open.hidden = false; input.value = ''; submit.disabled = true; } }, 'Anuluj'),
    ),
  );
  const open = h('button', { type: 'button', class: 'btn btn--danger', onclick: () => { form.hidden = false; open.hidden = true; input.focus(); } }, 'Zresetuj grę…');
  return h('section', { class: 'card stack danger-zone' }, h('h2', null, 'Reset gry'), h('p', { class: 'hint' }, 'Zaczyna grę od nowa. Tego nie da się cofnąć z panelu.'), open, form);
}
