#!/usr/bin/env bash
# Jednorazowa konfiguracja świeżego VPS (Ubuntu 24.04 / Debian 12, np. OVH).
# Uruchom jako root:
#   scp deploy/* root@IP:/root/hypiak-setup/
#   ssh root@IP 'bash /root/hypiak-setup/setup-vps.sh'
# DOMAIN jest opcjonalne — bez niego gra działa po HTTP na IP serwera (decyzja właściciela).
# Skrypt można bezpiecznie uruchomić ponownie.
set -euo pipefail

DOMAIN="${DOMAIN:-}"
APP_USER="${APP_USER:-hypiak}"
NODE_MAJOR="${NODE_MAJOR:-24}"
APP_DIR="/var/www/hypiak"
GIT_DIR="/home/${APP_USER}/hypiak.git"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

if [[ -n "$DOMAIN" ]]; then
  SERVER_NAME="$DOMAIN"; DEFAULT_SERVER=""; HOST_LABEL="$DOMAIN"
else
  SERVER_NAME="_"; DEFAULT_SERVER=" default_server"
  HOST_LABEL="$(hostname -I | awk '{print $1}')"
  HOST_LABEL="${HOST_LABEL:-IP_SERWERA}"
fi

[[ $EUID -eq 0 ]] || { echo "Uruchom jako root"; exit 1; }

echo "==> Aktualizacja systemu"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get upgrade -y
apt-get install -y curl ca-certificates gnupg git nginx ufw fail2ban certbot python3-certbot-nginx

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
# Klucze SSH roota -> użytkownik deploy (żeby `git push` działał na tym samym kluczu)
if [[ -f /root/.ssh/authorized_keys ]]; then
  install -d -m 700 -o "$APP_USER" -g "$APP_USER" "/home/${APP_USER}/.ssh"
  install -m 600 -o "$APP_USER" -g "$APP_USER" /root/.ssh/authorized_keys "/home/${APP_USER}/.ssh/authorized_keys"
fi

echo "==> Katalog aplikacji ${APP_DIR}"
install -d -o "$APP_USER" -g "$APP_USER" "$APP_DIR"
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/data"
install -d -m 700 -o "$APP_USER" -g "$APP_USER" "$APP_DIR/backups"
if [[ ! -f "$APP_DIR/.env" ]]; then
  # Ten sam DB_PATH dla PM2 i dla skryptów CLI (create-admin, seed, backup)
  cat > "$APP_DIR/.env" <<ENV
DB_PATH=${APP_DIR}/data/hypiak.db
# SPOTIFY_CLIENT_ID=
# SPOTIFY_CLIENT_SECRET=
ENV
  chown "$APP_USER:$APP_USER" "$APP_DIR/.env"
  chmod 600 "$APP_DIR/.env"
fi

echo "==> Repo git (bare) ${GIT_DIR}"
if [[ ! -d "$GIT_DIR" ]]; then
  sudo -u "$APP_USER" git init --bare --initial-branch=main "$GIT_DIR"
fi
sed -e "s|__APP_DIR__|${APP_DIR}|g" -e "s|__GIT_DIR__|${GIT_DIR}|g" \
  "$SCRIPT_DIR/post-receive" > "$GIT_DIR/hooks/post-receive"
chmod +x "$GIT_DIR/hooks/post-receive"
chown "$APP_USER:$APP_USER" "$GIT_DIR/hooks/post-receive"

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
ufw allow OpenSSH
ufw allow 'Nginx Full'   # 80 (HTTP) i 443 (na wypadek późniejszego HTTPS)
ufw --force enable

systemctl enable --now fail2ban

cat <<MSG

VPS gotowy. Gra będzie pod: http://${HOST_LABEL}/

Lokalnie (na Macu) dodaj remote i wypchnij kod:
  git remote add production ${APP_USER}@${HOST_LABEL}:${GIT_DIR#/home/${APP_USER}/}
  git push production main

Potem na serwerze utwórz konto admina (wypisze login i PIN):
  cd ${APP_DIR} && sudo -u ${APP_USER} npm run create-admin -- <login>

Logi aplikacji:
  sudo -u ${APP_USER} pm2 logs hypiak
MSG
if [[ -n "$DOMAIN" ]]; then
  cat <<MSG

HTTPS (gdy DNS domeny wskazuje na serwer):
  certbot --nginx -d ${DOMAIN}
MSG
fi
