# Hypiak The Game

Gra przeglądarkowa dla grupy znajomych: wspólnie wybieracie kategorie, do każdej zgłaszacie piosenki
(wyszukiwarka Spotify), głosujecie i na końcu admin odkrywa wyniki. Przebieg ma 5 faz:

1. **Zgłaszanie kategorii** — każdy proponuje kategorie.
2. **Głosowanie na kategorie** — wszyscy głosują.
3. **Wybór kategorii** — admin zatwierdza finalny zestaw.
4. **Zgłaszanie piosenek** — do każdej wybranej kategorii.
5. **Głosowanie na piosenki** — ranking, potem wyniki (faza `closed`).

Stack: Node.js 24, Express 5, `node:sqlite`, czysty HTML/CSS/JS (bez bundlera). Jeden proces Node,
PM2 + nginx na VPS.

## Lokalnie

```bash
npm install
npm run seed -- --phase=categories_submit   # dane testowe; fazy: setup, categories_submit, categories_vote,
                                            # categories_select, songs_submit, songs_vote, closed
                                            # zasady: --categories=<1-10> (kategorii na gracza), --songs=<1-5> (piosenek na kategorię)
npm run dev                                 # http://127.0.0.1:3000
npm test
```

Konta testowe mają stałe PIN-y: `admin` / `0000`, `gracz1` / `1111`, `gracz2` / `2222` … `gracz10` / `1010` (lista też w `seed-accounts.txt`, plik poza gitem).
`.env` jest opcjonalny (`cp .env.example .env`). Seed odmawia nadpisania bazy, która nie powstała z seeda
(`--force` to wymusza) i nie działa przy `NODE_ENV=production`.

### Próba gali z wynikami

```bash
npm run seed -- --phase=closed --db=data/demo-wyniki.db --gala=60   # zakończona gra w osobnej bazie, gala za 60 s
DB_PATH=data/demo-wyniki.db PORT=3001 npm run dev                   # http://127.0.0.1:3001
```

Żeby powtórzyć galę, ustaw w panelu admina (zakładka „Gra”) nowy termin „Start gali z wynikami”.

## Kolejna edycja gry

1. Po zakończonej grze zresetuj ją w panelu admina (zakładka „Gra”). Piosenki z tej gry trafią do archiwum; konta, PIN-y i zablokowane słowa zostają.
2. W zakładce „Kolejna edycja” zablokuj tematy kategorii słowami kluczowymi (przed startem albo w trakcie zgłaszania kategorii).
3. Po głosowaniu na kategorie oznacz tam piosenki z mnożnikiem punktów (do końca zgłaszania piosenek).

## VPS (OVH) — pierwsze wdrożenie

Debian 12+ (działa też na Ubuntu 24.04). Gra działa **tylko po HTTP, na adresie IP serwera** — to świadoma decyzja (bez domeny i TLS).
Skrypt instaluje: git, Node.js 24, PM2, nginx, ufw, fail2ban, certbot (na później).

Na OVH logujesz się jako `debian` (na Ubuntu: `ubuntu`) i używasz `sudo`, nie `root`. Najpierw wgraj swój klucz SSH — ten sam klucz posłuży
do `git push production`:

```bash
ssh-copy-id debian@IP_SERWERA
```

1. Wgraj skrypty i uruchom (skrypt można odpalić ponownie, jest idempotentny):

   ```bash
   scp -r deploy debian@IP_SERWERA:hypiak-setup
   ssh -t debian@IP_SERWERA 'sudo bash hypiak-setup/setup-vps.sh'
   ```

   Skrypt tworzy użytkownika `hypiak`, katalog `/var/www/hypiak-the-game` z `data/` (baza) i `.env` oraz bare repo.

2. Lokalnie dodaj remote `production` i wypchnij kod (hook `post-receive` robi checkout, `npm ci --omit=dev`
   i `pm2 reload`):

   ```bash
   git remote add production hypiak@IP_SERWERA:hypiak.git
   git push production main
   ```

3. Na serwerze utwórz konto admina (wypisze login i PIN):

   ```bash
   ssh debian@IP_SERWERA
   cd /var/www/hypiak-the-game && sudo -u hypiak npm run create-admin -- <login> [nazwa]
   ```

4. Gra jest pod `http://IP_SERWERA/`.

### GitHub a serwer

- `git push origin main` — tylko kopia/współpraca na GitHubie (https://github.com/SQTX/HypiakTheGame.git), **nie wdraża**.
- `git push production main` — wdraża na VPS.

Baza (`data/`) jest poza gitem, więc deploy jej nie rusza.

### Cache

Pliki statyczne mają `Cache-Control: no-cache` (nginx) / `max-age=0` (Express) + ETag: przeglądarka zawsze
sprawdza, czy plik się zmienił, więc po deployu telefony nie trzymają starego JS/CSS.

## Spotify

Bez kluczy działa wyszukiwarka mock. Żeby włączyć prawdziwą, wpisz w `/var/www/hypiak-the-game/.env`:

```
SPOTIFY_CLIENT_ID=...
SPOTIFY_CLIENT_SECRET=...
```

i `sudo -iu hypiak pm2 restart hypiak --update-env`. W logach zobaczysz `[hypiak] music provider: spotify`.

## Backup i odtwarzanie

```bash
cd /var/www/hypiak-the-game && sudo -u hypiak npm run backup
```

Tworzy `backups/hypiak-RRRR-MM-DD-GGmm.db` i zostawia 14 najnowszych. Codzienny cron (`sudo -u hypiak crontab -e`):

```
15 4 * * * cd /var/www/hypiak-the-game && /usr/bin/npm run backup >> /var/www/hypiak-the-game/backups/cron.log 2>&1
```

Odtwarzanie:

```bash
sudo -iu hypiak pm2 stop hypiak
sudo -iu hypiak rm -f /var/www/hypiak-the-game/data/hypiak.db-wal /var/www/hypiak-the-game/data/hypiak.db-shm
sudo -iu hypiak cp /var/www/hypiak-the-game/backups/hypiak-RRRR-MM-DD-GGmm.db /var/www/hypiak-the-game/data/hypiak.db
sudo -iu hypiak pm2 start hypiak
```

Dobrze od czasu do czasu ściągnąć `backups/` na własny komputer (`scp`).

## Przydatne na serwerze

```bash
sudo -iu hypiak pm2 status
sudo -iu hypiak pm2 logs hypiak
sudo -iu hypiak pm2 restart hypiak --update-env
curl http://127.0.0.1:3000/health
```

## Domena i HTTPS (opcjonalnie, później)

Ustaw rekord A domeny na IP serwera, ponów `sudo DOMAIN=gra.example.com bash ~/hypiak-setup/setup-vps.sh`
(przepisze konfigurację nginx), potem `certbot --nginx -d gra.example.com`. Do tego czasu ruch nie jest szyfrowany —
PIN-y i ciasteczka sesji idą czystym tekstem.

## Struktura

```
public/      # klient (HTML/CSS/JS)
server/      # Express, baza (node:sqlite), logika gry, muzyka
scripts/     # seed, create-admin, backup
test/        # testy (node:test)
deploy/      # setup VPS, nginx, hook post-receive
ecosystem.config.cjs  # PM2
```
