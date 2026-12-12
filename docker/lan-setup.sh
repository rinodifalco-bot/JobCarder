#!/usr/bin/env bash
# One-time setup for a LAN test install. Run from the jobcarder folder:  bash docker/lan-setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
if [ ! -f .env ]; then
  ip=$(hostname -I | awk '{print $1}')
  cat > .env <<ENV
DB_PASSWORD=$(openssl rand -hex 24)
JWT_SECRET=$(openssl rand -hex 32)
PUBLIC_URL=http://${ip}:8080
BACKUP_DIR=./backups
BACKUP_KEEP_DAYS=30
ENV
  echo "Created .env with random passwords."
fi
sudo docker compose -f docker-compose.lan.yml up -d --build
echo "Waiting for JobCarder to start..."
for i in $(seq 1 60); do
  if curl -fs http://localhost:8080/api/health >/dev/null; then break; fi
  sleep 2
done
curl -fs http://localhost:8080/api/health >/dev/null || { echo "JobCarder did not start. Run: sudo docker compose -f docker-compose.lan.yml logs app"; exit 1; }
read -rp "Your email for the admin login: " email
read -rsp "Choose an admin password (at least 10 characters): " pw; echo
read -rp "Add made-up demo technicians and customers too? (y/n): " demo
args=""; [ "$demo" = "y" ] && args="--demo"
sudo docker compose -f docker-compose.lan.yml exec -T -e ADMIN_EMAIL="$email" -e ADMIN_PASSWORD="$pw" app node server/dist/seed.js $args
echo
echo "Done. Open http://$(hostname -I | awk '{print $1}'):8080 on any computer on your network."
