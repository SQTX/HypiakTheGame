#!/usr/bin/env bash
# Jednorazowa konfiguracja świeżego VPS (Ubuntu 24.04 / Debian 12, np. OVH).
# Uruchom jako root:
#   scp deploy/* root@IP:/root/hypiak-setup/
#   ssh root@IP 'DOMAIN=gra.example.com bash /root/hypiak-setup/setup-vps.sh'
set -euo pipefail

DOMAIN="${DOMAIN:?Ustaw DOMAIN, np. DOMAIN=gra.example.com (albo IP serwera)}"
APP_USER="${APP_USER:-hypiak}"
NODE_MAJOR="${NODE_MAJOR:-24}"
APP_DIR="/var/www/hypiak"
GIT_DIR="/home/${APP_USER}/hypiak.git"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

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
sed -e "s|__DOMAIN__|${DOMAIN}|g" -e "s|__APP_DIR__|${APP_DIR}|g" \
  "$SCRIPT_DIR/nginx.conf.template" > /etc/nginx/sites-available/hypiak
ln -sf /etc/nginx/sites-available/hypiak /etc/nginx/sites-enabled/hypiak
rm -f /etc/nginx/sites-enabled/default
nginx -t
systemctl reload nginx

echo "==> Firewall (ufw)"
ufw allow OpenSSH
ufw allow 'Nginx Full'
ufw --force enable

systemctl enable --now fail2ban

cat <<MSG

✔ VPS gotowy.

Lokalnie (na Macu) dodaj remote i wypchnij kod:
  git remote add production ${APP_USER}@${DOMAIN}:${GIT_DIR#/home/${APP_USER}/}
  git push production main

HTTPS (gdy domena wskazuje na serwer):
  certbot --nginx -d ${DOMAIN}

Logi aplikacji:
  sudo -u ${APP_USER} pm2 logs hypiak
MSG
