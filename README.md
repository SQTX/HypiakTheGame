# Hypiak The Game

Gra przeglądarkowa online. Frontend: czysty HTML / CSS / JavaScript (ES modules, bez bundlera).
Backend: Node.js + Express (statyki, `/health`) + Socket.io (komunikacja w czasie rzeczywistym).

## Struktura

```
public/            # klient — wszystko co trafia do przeglądarki
  index.html
  css/style.css
  js/main.js       # połączenie z serwerem, HUD
  js/game.js       # pętla gry (update/render na <canvas>)
server/index.js    # serwer HTTP + Socket.io
test/              # testy (node:test)
deploy/            # konfiguracja VPS: setup, nginx, git hook
ecosystem.config.cjs  # PM2 (produkcja)
```

## Lokalnie

Wymagany Node.js ≥ 22.12 (zalecany 24 — patrz `.nvmrc`).

```bash
npm install
cp .env.example .env
npm run dev        # http://127.0.0.1:3000, restart po zmianach w server/
npm test
```

Zmiany w `public/` wystarczy odświeżyć w przeglądarce.

## VPS (OVH) — pierwsze wdrożenie

Zakładany system: Ubuntu 24.04 LTS (lub Debian 12). Skrypt instaluje: git, Node.js 24, PM2,
nginx (reverse proxy + WebSocket), ufw, fail2ban, certbot.

1. Wgraj skrypty i uruchom jako root (`DOMAIN` = domena albo IP serwera):

   ```bash
   scp -r deploy root@IP_SERWERA:/root/hypiak-setup
   ssh root@IP_SERWERA 'DOMAIN=gra.example.com bash /root/hypiak-setup/setup-vps.sh'
   ```

2. Dodaj remote i wypchnij kod — hook `post-receive` sam zrobi checkout, `npm ci` i `pm2 reload`:

   ```bash
   git remote add production hypiak@gra.example.com:hypiak.git
   git push production main
   ```

3. HTTPS (gdy DNS domeny wskazuje na VPS):

   ```bash
   ssh root@IP_SERWERA 'certbot --nginx -d gra.example.com'
   ```

## Kolejne wdrożenia

```bash
git push production main
```

## Przydatne na serwerze

```bash
sudo -u hypiak pm2 status
sudo -u hypiak pm2 logs hypiak
curl http://127.0.0.1:3000/health
```

Plik `.env` na serwerze (opcjonalny): `/var/www/hypiak/.env`.
