# Running JobCarder on your own server

JobCarder runs as four small containers on one Linux server: the app, PostgreSQL, Caddy (HTTPS) and a backup job.
Nothing depends on an outside cloud service.

## What you need

- A Linux VM or server (Ubuntu 24.04 or Debian 12 is fine): 2 CPUs, 4 GB RAM, 50 GB disk is plenty for a pilot.
- Docker with the compose plugin.
- A domain name pointing at the server, e.g. `jobs.lanlink.co.za`, with ports 80 and 443 reachable from the internet
  (the technicians' phones connect from anywhere).

## Install

```bash
git clone https://github.com/rinodifalco-bot/JobCarder.git jobcarder && cd jobcarder
cp .env.example .env
# edit .env: DOMAIN, DB_PASSWORD, JWT_SECRET (openssl rand -base64 48)
docker compose up -d --build
docker compose exec app sh -c "ADMIN_EMAIL=you@yourcompany.co.za ADMIN_PASSWORD='a-long-password' node server/dist/seed.js"
```

Then open `https://<your domain>` and sign in. Caddy gets the HTTPS certificate automatically.

## Trying it on your own network first (no domain or HTTPS)

On a test VM you can run it over plain HTTP on port 8080:

```bash
bash docker/lan-setup.sh
```

This creates `.env` with random passwords, starts the app with `docker-compose.lan.yml`, and asks for your admin
login. Then open `http://<server-ip>:8080`. Technicians on the same Wi-Fi can use the phone app at
that address too. Opening the app without signal will need HTTPS, so use the full install above for the pilot.

To update a test install: `git pull && sudo docker compose -f docker-compose.lan.yml up -d --build`

## Updating

```bash
git pull && docker compose up -d --build
```

Database changes run automatically when the app starts.

## Backups

The `backup` container makes a database dump and an archive of the photos and signatures at start-up and every night at
01:30, in `BACKUP_DIR` (default `./backups`), and keeps them for `BACKUP_KEEP_DAYS` days. Copy that folder off the
server too (for example to another site), since a backup on the same disk doesn't survive losing the disk.

Restore:

```bash
docker compose stop app
docker compose exec -T db pg_restore -U jobcarder -d jobcarder --clean < backups/jobcarder_YYYY-MM-DD_HHMM.dump
docker compose run --rm -v "$PWD/backups:/b" app sh -c "tar -xzf /b/files_YYYY-MM-DD_HHMM.tar.gz -C /data"
docker compose start app
```
