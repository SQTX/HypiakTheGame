#!/usr/bin/env bash
# Jednorazowa konfiguracja świeżego VPS (Debian 12+ / Ubuntu 24.04, np. OVH).
# Na OVH logujesz się jako `debian` (na Ubuntu: `ubuntu`) i używasz sudo, nie root:
#   scp -r deploy debian@IP:hypiak-setup
#   ssh -t debian@IP 'sudo bash hypiak-setup/setup-vps.sh'
# DOMAIN jest opcjonalne — bez niego gra działa po HTTP na IP serwera (decyzja właściciela).
# Skrypt można bezpiecznie uruchomić ponownie.
set -euo pipefail

DOMAIN="${DOMAIN:-}"
APP_USER="${APP_USER:-hypiak}"
NODE_MAJOR="${NODE_MAJOR:-24}"
APP_DIR="/var/www/hypiak-the-game"
GIT_DIR="/home/${APP_USER}/hypiak.git"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "$DOMAIN" ]]; then
  SERVER_NAME="$DOMAIN"; DEFAULT_SERVER=""; HOST_LABEL="$DOMAIN"
else
  SERVER_NAME="_"; DEFAULT_SERVER=" default_server"
  HOST_LABEL="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
  HOST_LABEL="${HOST_LABEL:-IP_SERWERA}"
fi

[[ $EUID -eq 0 ]] || { echo "Uruchom przez sudo: sudo bash setup-vps.sh"; exit 1; }

# Katalog domowy użytkownika logowania (debian/ubuntu) jest niedostępny dla ${APP_USER}; git/node uruchamiane stamtąd przez sudo -u kończą się błędem.
cd /

echo "==> Aktualizacja systemu"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl ca-certificates gnupg git nginx ufw fail2ban python3-systemd cron certbot python3-certbot-nginx

echo "==> Node.js ${NODE_MAJOR}.x (NodeSource)"
if ! command -v node >/dev/null || [[ "$(node -v | cut -d. -f1 | tr -d v)" -lt "$NODE_MAJOR" ]]; then
  curl -fsSL "https://deb.nodesource.com/setup_${NODE_MAJOR}.x" | bash -
  apt-get install -y nodejs
fi
node -v && npm -v

echo "==> PM2"
npm install -g pm2

echo "==> Użytkownik ${APP_USER}"
if ! id "$APP_USER" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "$APP_USER"
fi
# Klucze SSH osoby uruchamiającej skrypt -> użytkownik deploy (żeby `git push` działał na tym samym kluczu).
# Bierzemy je z konta, z którego wywołano sudo (na OVH: debian/ubuntu), a dopiero gdy go nie ma — z roota.
# Wpisy z command="..." pomijamy: cloud-init wstawia taki u roota i blokuje on logowanie ("Please login as the user debian").
KEYS_HOME="$(getent passwd "${SUDO_USER:-root}" | cut -d: -f6)"
KEYS_SRC="${KEYS_HOME:-/root}/.ssh/authorized_keys"
KEYS_DST="/home/${APP_USER}/.ssh/authorized_keys"
# Wszystko w katalogach ${APP_USER} zapisuje sam ${APP_USER}, nie root: inaczej przejęte konto gry mogłoby
# podstawić dowiązanie i przy ponownym uruchomieniu skryptu przejąć dowolny plik systemu.
sudo -u "$APP_USER" install -d -m 700 "/home/${APP_USER}/.ssh"
KEYS=""
if [[ -f "$KEYS_SRC" ]]; then
  KEYS="$(grep -vE '^[[:space:]]*(#|$)|command=' "$KEYS_SRC" || true)"
fi
# Dopisujemy tylko brakujące klucze, więc ponowne uruchomienie niczego nie kasuje
printf '%s\n' "$KEYS" | sudo -u "$APP_USER" bash -c '
  set -euo pipefail
  touch "$1"
  chmod 600 "$1"
  while IFS= read -r key; do
    [[ -z "$key" ]] && continue
    grep -qxF -- "$key" "$1" || printf "%s\n" "$key" >> "$1"
  done
' _ "$KEYS_DST"
if [[ ! -s "$KEYS_DST" ]]; then
  echo "UWAGA: brak klucza SSH w ${KEYS_SRC} — 'git push production main' nie zadziała."
  echo "       Dodaj klucz (na Macu: ssh-copy-id ${SUDO_USER:-root}@IP) i uruchom skrypt ponownie."
fi

echo "==> Katalog aplikacji ${APP_DIR}"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
sudo -u "$APP_USER" install -d -m 700 "$APP_DIR/data" "$APP_DIR/backups"
if [[ ! -f "$APP_DIR/.env" ]]; then
  # Ten sam DB_PATH dla PM2 i dla skryptów CLI (create-admin, seed, backup)
  sudo -u "$APP_USER" bash -c 'umask 077; cat > "$1"' _ "$APP_DIR/.env" <<ENV
DB_PATH=${APP_DIR}/data/hypiak.db
# SPOTIFY_CLIENT_ID=
# SPOTIFY_CLIENT_SECRET=
ENV
fi

echo "==> Repo git (bare) ${GIT_DIR}"
if [[ ! -d "$GIT_DIR" ]]; then
  sudo -u "$APP_USER" git init --bare --initial-branch=main "$GIT_DIR"
fi
sed -e "s|__APP_DIR__|${APP_DIR}|g" -e "s|__GIT_DIR__|${GIT_DIR}|g" \
  "$SCRIPT_DIR/post-receive" \
  | sudo -u "$APP_USER" bash -c 'cat > "$1" && chmod 755 "$1"' _ "$GIT_DIR/hooks/post-receive"

echo "==> PM2 autostart (systemd) dla ${APP_USER}"
env PATH="$PATH:/usr/bin" pm2 startup systemd -u "$APP_USER" --hp "/home/${APP_USER}" >/dev/null

echo "==> Nginx"
sed -e "s|__SERVER_NAME__|${SERVER_NAME}|g" -e "s|__DEFAULT_SERVER__|${DEFAULT_SERVER}|g" -e "s|__APP_DIR__|${APP_DIR}|g" \
  "$SCRIPT_DIR/nginx.conf.template" > /etc/nginx/sites-available/hypiak
ln -sf /etc/nginx/sites-available/hypiak /etc/nginx/sites-enabled/hypiak
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

echo "==> Firewall (ufw)"
# Porty wprost, a nie profile aplikacji — te zależą od dystrybucji
ufw allow 22/tcp    # SSH — musi być przed "enable"
ufw allow 80/tcp    # HTTP
ufw allow 443/tcp   # na wypadek późniejszego HTTPS
ufw --force enable

# Debian 12+ nie ma /var/log/auth.log (logi są w journald) i fail2ban z domyślną konfiguracją nie startuje
cat > /etc/fail2ban/jail.d/hypiak-sshd.local <<'JAIL'
[sshd]
enabled = true
backend = systemd
JAIL
systemctl enable fail2ban
systemctl restart fail2ban

cat <<MSG

VPS gotowy. Gra będzie pod: http://${HOST_LABEL}/

Lokalnie (na Macu) dodaj remote i wypchnij kod:
  git remote add production ${APP_USER}@${HOST_LABEL}:${GIT_DIR#/home/${APP_USER}/}
  git push production main

Potem na serwerze utwórz konto admina (wypisze login i PIN):
  cd ${APP_DIR} && sudo -u ${APP_USER} npm run create-admin -- <login>   # cd jest konieczne

Logi aplikacji:
  sudo -iu ${APP_USER} pm2 logs hypiak
MSG
if [[ -n "$DOMAIN" ]]; then
  cat <<MSG

HTTPS (gdy DNS domeny wskazuje na serwer):
  certbot --nginx -d ${DOMAIN}
MSG
fi
