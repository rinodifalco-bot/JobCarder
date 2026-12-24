# Running JobCarder on your own server

JobCarder runs as four small containers on one Linux server: the app, PostgreSQL, Caddy (HTTPS) and a backup job.
Nothing depends on an outside cloud service. Looking up addresses on Google and reading
supplier invoices automatically are optional.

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

## Looking up addresses on Google (optional)

Without this, supplier addresses are typed in by hand. Everything else works the same, including the Waze and Google Maps
buttons on the phone.

1. Go to <https://console.cloud.google.com>, sign in, make a project and add a billing account. Google asks for a card even
   for free use. In December 2026 the first 10,000 lookups and the first 10,000 chosen addresses each month were free; see
   [Google's prices](https://developers.google.com/maps/billing-and-pricing/pricing).
2. Under **APIs & Services > Library** enable **Places API (New)**.
3. Under **APIs & Services > Credentials** choose **Create credentials > API key**. Restrict the key to **Places API (New)**.
   If the server has a fixed public IP address, restrict it to that address too.
4. On the server, in the `jobcarder` folder, put the key in `.env`, with your own key after the `=`:

   ```bash
   sed -i '/^GOOGLE_MAPS_API_KEY=/d' .env && echo 'GOOGLE_MAPS_API_KEY=your-key' >> .env
   ```

5. Restart with `docker compose up -d`, or on a test install `sudo docker compose -f docker-compose.lan.yml up -d`.

The key stays on the server. Google gets what is typed in the lookup box, nothing about jobs or customers. The server needs to
reach `places.googleapis.com`. If Google can't be reached, the address can still be typed.

## Reading supplier invoices automatically (optional)

Without this, the supplier, invoice number, date and goods are typed or scanned by hand. Everything else works the same.

1. Go to <https://platform.claude.com>, make an account for the business and buy some credit. This is separate from a Claude
   subscription. Set a monthly spend limit there.
2. Under **API keys** create a key.
3. On the server, in the `jobcarder` folder, put the key in `.env`, with your own key after the `=`:

   ```bash
   sed -i '/^ANTHROPIC_API_KEY=/d' .env && echo 'ANTHROPIC_API_KEY=your-key' >> .env
   ```

4. Restart with `docker compose up -d`, or on a test install `sudo docker compose -f docker-compose.lan.yml up -d`.

**Cost:** an estimate is 5 to 7 US cents for an invoice of one page, at the December 2026 prices of Claude Opus 5.6. See
[Anthropic's prices](https://claude.com/pricing). Nothing is sent or charged until someone presses **Read the invoice for me**.

**What is sent:** only the photos of that invoice, so also the prices and names printed on it. Anthropic keeps them for up to 30
days. JobCarder's own lists of suppliers and items stay on the server. If the model declines a photo, another Claude model
is asked automatically. The key stays on the server, which needs to reach `api.anthropic.com`.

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
