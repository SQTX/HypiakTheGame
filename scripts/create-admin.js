import { openDb } from '../server/db.js';
import { createUser } from '../server/auth.js';

const [login, displayName] = process.argv.slice(2);
if (!login) {
  console.error('Użycie: npm run create-admin -- <login> [nazwa wyświetlana]');
  process.exit(1);
}

const messages = {
  bad_login: 'Nieprawidłowy login (2–32 znaków: a-z, 0-9, ".", "_", "-").',
  login_taken: 'Ten login jest już zajęty.',
  bad_pin: 'Nieprawidłowy PIN.',
};

try {
  const db = openDb();
  const normalized = login.trim().toLowerCase();
  const { pin } = createUser(db, { login, displayName: displayName ?? normalized, isAdmin: true });
  console.log(`Login: ${normalized}  PIN: ${pin}`);
  db.close();
} catch (err) {
  console.error(messages[err.code] ?? `Błąd: ${err.message}`);
  process.exit(1);
}
