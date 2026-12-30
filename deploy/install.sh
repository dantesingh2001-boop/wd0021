#!/usr/bin/env bash
# WD0021 one-shot installer for Ubuntu 22.04 / 24.04 (Oracle Cloud Always Free, etc.)
# It installs Node 22, installs the panel's Node dependencies, adds a systemd
# service that keeps it running 24/7 and starts it now.
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run with sudo: sudo bash deploy/install.sh"
  exit 1
fi

APP_DIR="/opt/wd0021"
SRC_DIR="$(cd "$(dirname "$0")/.." && pwd)"

echo "1/4 Installing Node.js 22 ..."
if ! command -v node >/dev/null 2>&1 || [ "$(node -p 'process.versions.node.split(".")[0]')" -lt 22 ]; then
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi
node -v

echo "2/4 Copying WD0021 to $APP_DIR ..."
mkdir -p "$APP_DIR"
# Copy the app files, not the huge build/dist/node_modules folders.
for item in package.json package-lock.json server.js src public sounds tools; do
  if [ -e "$SRC_DIR/$item" ]; then
    rm -rf "${APP_DIR:?}/$item"
    cp -R "$SRC_DIR/$item" "$APP_DIR/$item"
  fi
done

echo "3/4 Installing Node dependencies + keeping your owner settings ..."
cd "$APP_DIR"
npm install --omit=dev --no-audit --no-fund
mkdir -p "$APP_DIR/data"
if [ ! -f "$APP_DIR/data/settings.json" ] && [ -f "$SRC_DIR/deploy/settings.seed.json" ]; then
  cp "$SRC_DIR/deploy/settings.seed.json" "$APP_DIR/data/settings.json"
fi

echo "4/4 Installing the systemd service (auto-restarts every 5 minutes) ..."
cat > /etc/systemd/system/wd0021.service <<'UNIT'
[Unit]
Description=WD0021 Discord panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/wd0021
Environment=PORT=8021
Environment=WD0021_HOST=127.0.0.1
Environment=NODE_ENV=production
ExecStart=/usr/bin/node /opt/wd0021/server.js
Restart=always
RestartSec=5
# Fresh restart every 5 minutes so any stuck voice connection recovers.
RuntimeMaxSec=300
StandardOutput=append:/opt/wd0021/server.log
StandardError=append:/opt/wd0021/server.log

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable --now wd0021.service
systemctl --no-pager --full status wd0021.service | head -20

echo
echo "WD0021 is running 24/7 on 127.0.0.1:8021 (private to this server)."
echo "To reach it from your PC/friend's PC, use Tailscale:"
echo "  curl -fsSL https://tailscale.com/install.sh | sh"
echo "  sudo tailscale up"
echo "  sudo tailscale serve --bg 8021"
echo "Then open the https://<server-name>.<tailnet>.ts.net link from tailscale status."
