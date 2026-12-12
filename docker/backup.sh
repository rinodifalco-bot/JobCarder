#!/usr/bin/env bash
# Runs forever: one backup at start-up, then every night at 01:30 server time.
set -euo pipefail
backup() {
  ts=$(date +%Y-%m-%d_%H%M)
  pg_dump -Fc -f "/backups/jobcarder_${ts}.dump"
  tar -czf "/backups/files_${ts}.tar.gz" -C /data .
  find /backups -name 'jobcarder_*.dump' -mtime +"${KEEP_DAYS}" -delete
  find /backups -name 'files_*.tar.gz' -mtime +"${KEEP_DAYS}" -delete
  echo "backup ${ts} done"
}
backup
while true; do
  now=$(date +%s); next=$(date -d 'tomorrow 01:30' +%s)
  sleep $(( next - now ))
  backup || echo "backup failed" >&2
done
