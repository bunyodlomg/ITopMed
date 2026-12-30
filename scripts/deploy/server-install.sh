#!/usr/bin/env bash
# ITop Med on a Linux server (Ubuntu 20.04+), next to other projects.
#   sudo bash server-install.sh /path/to/itopmed-linux.tar.gz itopmed.example.uz admin@example.uz
#
# Touches ONLY its own things:
#   user "itopmed", /opt/itopmed (program + its own Node), /var/lib/itopmed (database),
#   /etc/itopmed (settings, 0600), /var/backups/itopmed, systemd units itopmed-*,
#   and ONE new Nginx site file for the given domain. Existing sites, Node, pm2,
#   MongoDB etc. are not changed. Nginx is tested (nginx -t) and only reloaded.
# Safe to run again for updates: keeps settings and data, swaps the release,
# applies migrations, restarts only itopmed-* services. While the app restarts, a second
# copy of the new release answers (itopmed-standby), so clinics notice nothing; a release
# that does not start never replaces the running one. The previous release
# stays in /opt/itopmed/releases for rollback.
set -euo pipefail

TARBALL="${1:?release tarball}"
DOMAIN="${2:?domain}"
CERT_EMAIL="${3:-}"
NODE_VERSION="v24.11.0"
APP_PORT=3100
DB_PORT=54329
BASE=/opt/itopmed
HOME_DIR=/var/lib/itopmed
ETC=/etc/itopmed
BACKUPS=/var/backups/itopmed
STAMP="$(date -u +%Y%m%d%H%M%S)"

log() { echo "▸ $*"; }
run_as() { runuser -u itopmed -- "$@"; }

# Refuse to take ports another program already uses (on updates they are our own services).
for p in $APP_PORT $DB_PORT; do
  if ss -ltn | grep -q ":$p " && ! systemctl is-active --quiet itopmed-app itopmed-db; then
    echo "Port $p is already used by another program; nothing was changed." >&2
    ss -ltnp | grep ":$p " >&2
    exit 1
  fi
done

log "User and folders"
id itopmed >/dev/null 2>&1 || useradd --system --home-dir "$HOME_DIR" --shell /usr/sbin/nologin itopmed
install -d -o itopmed -g itopmed -m 0750 "$HOME_DIR" "$BACKUPS"
install -d -o root -g root -m 0755 "$BASE" "$BASE/releases"
install -d -o root -g itopmed -m 0750 "$ETC"

log "Own Node.js $NODE_VERSION (the server's Node is not changed)"
if [ ! -x "$BASE/node/bin/node" ] || [ "$("$BASE/node/bin/node" -v)" != "$NODE_VERSION" ]; then
  tmp="$(mktemp -d)"
  ( cd "$tmp"
    curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/node-$NODE_VERSION-linux-x64.tar.xz"
    curl -fsSLO "https://nodejs.org/dist/$NODE_VERSION/SHASUMS256.txt"
    grep " node-$NODE_VERSION-linux-x64.tar.xz\$" SHASUMS256.txt | sha256sum -c -
    tar -xJf "node-$NODE_VERSION-linux-x64.tar.xz" )
  rm -rf "$BASE/node" && mv "$tmp/node-$NODE_VERSION-linux-x64" "$BASE/node" && rm -rf "$tmp"
fi
NODE="$BASE/node/bin/node"
NPM="$BASE/node/bin/npm"

log "Release $STAMP"
REL="$BASE/releases/$STAMP"
mkdir -p "$REL"
tar -xzf "$TARBALL" -C "$REL"
( cd "$REL" && PATH="$BASE/node/bin:$PATH" "$NPM" install --omit=dev --no-audit --no-fund --loglevel=error )
# Screens left open during an update still ask for the files of the release they came from.
OLD_STATIC="$BASE/current/app/.next-pkg/static"
if [ -d "$OLD_STATIC" ]; then
  ( cd "$OLD_STATIC" && find . -type f -mtime -14 -print0 | xargs -0 -r cp -a -n --parents -t "$REL/app/.next-pkg/static" ) || true
fi
chown -R root:itopmed "$REL" && chmod -R g+rX,o-rwx "$REL"
# The PostgreSQL package sets the execute bit on its own binaries at start: it must own them.
chown -R itopmed:itopmed "$REL/node_modules/@embedded-postgres"
# The app may write its own cache; nothing else in the release is writable by it.
install -d -o itopmed -g itopmed -m 0750 "$REL/app/.next-pkg/cache"

log "Settings (created once, kept on updates)"
if [ ! -f "$ETC/itopmed.env" ]; then
  pw() { head -c 18 /dev/urandom | base64 | tr '+/' '-_' | tr -d '='; }
  key() { head -c 32 /dev/urandom | base64; }
  S="$(pw)"; O="$(pw)"; A="$(pw)"; P="$(pw)"; R="$(pw)"
  umask 077
  cat > "$ETC/itopmed.env" <<EOF
NODE_ENV=production
APP_URL=https://$DOMAIN
PORT=$APP_PORT
HOSTNAME=127.0.0.1
ITM_HOME=$HOME_DIR
ITM_BACKUP_DIR=$BACKUPS
DEV_PG_PORT=$DB_PORT
DEV_PG_SUPERUSER_PASSWORD=$S
DEV_PG_OWNER_PASSWORD=$O
DEV_PG_APP_PASSWORD=$A
DEV_PG_PLATFORM_PASSWORD=$P
DEV_PG_PORTAL_PASSWORD=$R
MIGRATION_DATABASE_URL=postgresql://itopmed_owner:$O@127.0.0.1:$DB_PORT/itopmed
DATABASE_URL=postgresql://itopmed_app:$A@127.0.0.1:$DB_PORT/itopmed
PLATFORM_DATABASE_URL=postgresql://itopmed_platform:$P@127.0.0.1:$DB_PORT/itopmed
PORTAL_DATABASE_URL=postgresql://itopmed_portal:$R@127.0.0.1:$DB_PORT/itopmed
APP_ENCRYPTION_KEY=$(key)
AUDIT_HMAC_KEY=$(key)
BACKUP_ENCRYPTION_KEY=$(key)
SMS_TRANSPORT=none
TELEGRAM_TRANSPORT=api
NEXT_TELEMETRY_DISABLED=1
EOF
  chown root:itopmed "$ETC/itopmed.env" && chmod 0640 "$ETC/itopmed.env"
fi

swap_current() { ln -sfn "$REL" "$BASE/current.new" && mv -Tf "$BASE/current.new" "$BASE/current"; }
# First install: the services need "current" from the start. Updates swap only after the
# new release has started and migrated the database (a broken release never goes live).
UPDATE=0; [ -L "$BASE/current" ] && UPDATE=1
[ "$UPDATE" = 0 ] && swap_current
# PostgreSQL runs from a stable copy per version, never from a release folder: old releases are
# deleted on later deploys, and a running server whose files are gone fails to load plpgsql.
PGVER="$("$NODE" -p "require(\"$REL/node_modules/@embedded-postgres/linux-x64/package.json\").version")"
PGHOME="$BASE/postgres/$PGVER"
if [ ! -x "$PGHOME/bin/postgres" ]; then
  install -d -m 0755 "$BASE/postgres"
  rm -rf "$PGHOME.tmp" && cp -a "$REL/node_modules/@embedded-postgres/linux-x64/native" "$PGHOME.tmp"
  chown -R root:root "$PGHOME.tmp" && chmod -R a+rX,go-w "$PGHOME.tmp" && mv "$PGHOME.tmp" "$PGHOME"
fi
PGBIN="$PGHOME/bin"

log "systemd units"
cat > /etc/systemd/system/itopmed-db.service <<EOF
[Unit]
Description=ITop Med PostgreSQL (port $DB_PORT, localhost only)
After=network.target

[Service]
Type=simple
User=itopmed
Group=itopmed
ExecStart=$PGBIN/postgres -D $HOME_DIR/pg -p $DB_PORT -c listen_addresses=127.0.0.1 -c io_method=sync
ExecReload=/bin/kill -HUP \$MAINPID
KillMode=mixed
KillSignal=SIGINT
TimeoutStopSec=60
Restart=always
RestartSec=3
MemoryMax=900M

[Install]
WantedBy=multi-user.target
EOF
for svc in app worker; do
  if [ "$svc" = app ]; then exe="$BASE/current/app/server.js"; desc="web app (127.0.0.1:$APP_PORT)"; mem=1200M; else exe="$BASE/current/app/worker.mjs"; desc="notification worker"; mem=400M; fi
  cat > /etc/systemd/system/itopmed-$svc.service <<EOF
[Unit]
Description=ITop Med $desc
After=network.target itopmed-db.service
Requires=itopmed-db.service

[Service]
Type=simple
User=itopmed
Group=itopmed
WorkingDirectory=$BASE/current/app
EnvironmentFile=$ETC/itopmed.env
ExecStart=$NODE $exe
Restart=always
RestartSec=3
TimeoutStopSec=30
MemoryMax=$mem
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=$HOME_DIR $BACKUPS $BASE/current/app/.next-pkg/cache

[Install]
WantedBy=multi-user.target
EOF
done
cat > /etc/systemd/system/itopmed-backup.service <<EOF
[Unit]
Description=ITop Med encrypted backup
After=itopmed-db.service
Requires=itopmed-db.service

[Service]
Type=oneshot
User=itopmed
Group=itopmed
WorkingDirectory=$BASE/current/app
EnvironmentFile=$ETC/itopmed.env
ExecStart=$NODE $BASE/current/app/tasks.mjs backup
EOF
cat > /etc/systemd/system/itopmed-backup.timer <<EOF
[Unit]
Description=ITop Med daily backup (03:30 server time)

[Timer]
OnCalendar=*-*-* 03:30:00
Persistent=true

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload

log "Database"
if [ ! -f "$HOME_DIR/pg/PG_VERSION" ]; then
  ( set -a; . "$ETC/itopmed.env"; set +a; cd "$REL/app"; runuser -p -u itopmed -- "$NODE" tasks.mjs db-init )
fi
systemctl enable --now itopmed-db.service
# Running from another binary folder (older version, or a deleted release)? Restart on the stable copy.
DBPID="$(systemctl show -p MainPID --value itopmed-db.service)"
if [ -n "$DBPID" ] && [ "$DBPID" != 0 ] && [ "$(readlink "/proc/$DBPID/exe" 2>/dev/null)" != "$PGBIN/postgres" ]; then
  log "Restarting the database on $PGBIN"
  systemctl restart itopmed-db.service
fi
for i in $(seq 1 30); do (exec 3<>"/dev/tcp/127.0.0.1/$DB_PORT") 2>/dev/null && break; sleep 1; done
# Update: an encrypted backup of today's data before any migration runs (the daily timer alone
# could leave a whole working day without a restore point). Taken by the running release, which
# matches the current schema. No backup, no update.
if [ "$UPDATE" = 1 ]; then
  log "Backup before migrating"
  if ! systemctl start itopmed-backup.service; then
    echo "The backup before the update failed: nothing was changed; $REL removed." >&2
    rm -rf "$REL"; exit 1
  fi
fi
if ! ( set -a; . "$ETC/itopmed.env"; set +a; cd "$REL/app"; runuser -p -u itopmed -- "$NODE" tasks.mjs migrate ); then
  echo "Migration with the new release failed: the running version stays live; $REL removed." >&2
  rm -rf "$REL"; exit 1
fi

# -- An update nobody notices --
# Nginx asks the app on $APP_PORT; when nothing listens there it asks the standby at once
# (a refused connection never reached an app, so forms are safe to pass on too).
healthy() {
  local i
  for i in $(seq 1 60); do curl -fs -m 5 "http://127.0.0.1:$1/api/health" >/dev/null && return 0; sleep 1; done
  return 1
}
STANDBY_PORT=""
systemctl stop itopmed-standby.service 2>/dev/null || true
for p in $(seq 3101 3109); do ss -ltn | grep -q ":$p " || { STANDBY_PORT="$p"; break; }; done
UPSTREAM=/etc/nginx/sites-available/itopmed-upstream
write_upstream() {
  [ -n "$STANDBY_PORT" ] || return 1
  if [ -f "$UPSTREAM" ]; then cp "$UPSTREAM" "$UPSTREAM.bak"; fi
  cat > "$UPSTREAM" <<EOF
# ITop Med - written by scripts/deploy/server-install.sh.
upstream itopmed_app {
    server 127.0.0.1:$APP_PORT max_fails=0;
    server 127.0.0.1:$STANDBY_PORT backup max_fails=0;
}
EOF
  ln -sfn "$UPSTREAM" /etc/nginx/sites-enabled/itopmed-upstream
  if nginx -t; then rm -f "$UPSTREAM.bak"; return 0; fi
  if [ -f "$UPSTREAM.bak" ]; then mv "$UPSTREAM.bak" "$UPSTREAM"; else rm -f "$UPSTREAM" /etc/nginx/sites-enabled/itopmed-upstream; fi
  echo "nginx -t failed: standby not used" >&2
  return 1
}
# Points one of OUR site files at the pair above (once; tested, restored on failure).
use_upstream() {
  local f="$1"
  [ -f "$f" ] && [ -f "$UPSTREAM" ] && grep -q "proxy_pass http://127.0.0.1:$APP_PORT;" "$f" || return 0
  cp "$f" "$f.bak"
  sed -i "s#proxy_pass http://127.0.0.1:$APP_PORT;#proxy_pass http://itopmed_app;#" "$f"
  if nginx -t; then rm -f "$f.bak"; else mv "$f.bak" "$f"; echo "nginx -t failed: $f unchanged" >&2; fi
}
SITE="/etc/nginx/sites-available/$DOMAIN"
ADMIN_DOMAIN="$(sed -n 's#^ADMIN_URL=https\?://\([^/]*\).*#\1#p' "$ETC/itopmed.env" | tail -1)"
if write_upstream; then
  use_upstream "$SITE"
  if [ -n "$ADMIN_DOMAIN" ]; then use_upstream "/etc/nginx/sites-available/$ADMIN_DOMAIN"; fi
  nginx -t && systemctl reload nginx
fi

if [ "$UPDATE" = 1 ] && [ -n "$STANDBY_PORT" ]; then
  log "Standby: the new release on 127.0.0.1:$STANDBY_PORT"
  cat > /etc/systemd/system/itopmed-standby.service <<EOF
[Unit]
Description=ITop Med standby web app (only during an update)
After=itopmed-db.service

[Service]
Type=simple
User=itopmed
Group=itopmed
WorkingDirectory=$REL/app
EnvironmentFile=$ETC/itopmed.env
ExecStart=/usr/bin/env PORT=$STANDBY_PORT $NODE $REL/app/server.js
TimeoutStopSec=30
MemoryMax=900M
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ProtectHome=true
ReadWritePaths=$HOME_DIR $REL/app/.next-pkg/cache
EOF
  systemctl daemon-reload
  systemctl start itopmed-standby.service
  if ! healthy "$STANDBY_PORT"; then
    systemctl stop itopmed-standby.service || true
    echo "The new release does not start: the running version stays live; $REL removed." >&2
    rm -rf "$REL"; exit 1
  fi
fi
[ "$UPDATE" = 1 ] && swap_current

log "Starting the app and worker"
systemctl enable itopmed-app.service itopmed-worker.service itopmed-backup.timer >/dev/null
systemctl restart itopmed-app.service itopmed-worker.service
systemctl start itopmed-backup.timer
if ! healthy "$APP_PORT"; then
  echo "The app does not answer on $APP_PORT; the standby (if any) keeps serving. See: journalctl -u itopmed-app" >&2
  exit 1
fi
if systemctl is-active --quiet itopmed-standby.service; then sleep 2; systemctl stop itopmed-standby.service; fi

log "Nginx site for $DOMAIN only"
if [ ! -f "$SITE" ]; then
  cat > "$SITE" <<EOF
# ITop Med ($DOMAIN) - added by scripts/deploy/server-install.sh; other sites are separate files.
server {
    listen 80;
    listen [::]:80;
    server_name $DOMAIN;
    # Diagnostic images / PDFs up to 10 MB each.
    client_max_body_size 12m;

    location / {
        proxy_pass http://127.0.0.1:$APP_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        # Overwrite (never append): the app trusts the first address for rate limits and audit.
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
    }
}
EOF
  ln -sfn "$SITE" "/etc/nginx/sites-enabled/$DOMAIN"
  if ! nginx -t; then rm -f "/etc/nginx/sites-enabled/$DOMAIN"; echo "nginx -t failed: site removed, nothing reloaded" >&2; exit 1; fi
  systemctl reload nginx
fi

# Older installs: raise the upload limit in OUR site file only (test before reload, restore on failure).
if grep -q "client_max_body_size 2m;" "$SITE"; then
  cp "$SITE" "$SITE.bak"
  sed -i "s/client_max_body_size 2m;/client_max_body_size 12m;/" "$SITE"
  if nginx -t; then systemctl reload nginx; rm -f "$SITE.bak"; else mv "$SITE.bak" "$SITE"; echo "nginx -t failed: upload limit unchanged" >&2; fi
fi

log "HTTPS certificate for $DOMAIN only"
if ! certbot certificates 2>/dev/null | grep -q "Domains: $DOMAIN\$\|Domains: $DOMAIN "; then
  certbot --nginx -d "$DOMAIN" --non-interactive --redirect ${CERT_EMAIL:+-m "$CERT_EMAIL"} --agree-tos --keep-until-expiring
fi
nginx -t && systemctl reload nginx

# SuperAdmin console on its own address: set ADMIN_URL=https://admin.example.uz in
# $ETC/itopmed.env and point that name's DNS at this server; the next run adds its
# own site file and certificate. A missing DNS record only skips the certificate.
if [ -n "$ADMIN_DOMAIN" ] && [ "$ADMIN_DOMAIN" != "$DOMAIN" ]; then
  log "Nginx site for the console: $ADMIN_DOMAIN"
  ASITE="/etc/nginx/sites-available/$ADMIN_DOMAIN"
  if [ ! -f "$ASITE" ]; then
    cat > "$ASITE" <<EOF
# ITop Med console ($ADMIN_DOMAIN) - added by scripts/deploy/server-install.sh.
server {
    listen 80;
    listen [::]:80;
    server_name $ADMIN_DOMAIN;
    client_max_body_size 2m;

    location / {
        proxy_pass http://127.0.0.1:$APP_PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_read_timeout 120s;
    }
}
EOF
    ln -sfn "$ASITE" "/etc/nginx/sites-enabled/$ADMIN_DOMAIN"
    if nginx -t; then systemctl reload nginx; else rm -f "/etc/nginx/sites-enabled/$ADMIN_DOMAIN"; echo "nginx -t failed: console site removed" >&2; fi
  fi
  if ! certbot certificates 2>/dev/null | grep -q "Domains: $ADMIN_DOMAIN\$\|Domains: $ADMIN_DOMAIN "; then
    certbot --nginx -d "$ADMIN_DOMAIN" --non-interactive --redirect ${CERT_EMAIL:+-m "$CERT_EMAIL"} --agree-tos --keep-until-expiring \
      || echo "Certificate for $ADMIN_DOMAIN not issued yet (is its DNS record pointing here?) - the next deploy retries." >&2
  fi
  nginx -t && systemctl reload nginx
fi

# Speed of OUR site files only (once; tested before the reload, restored on failure). The server is
# ~150 ms away from the clinics, so round trips are what people wait for:
#  - HTTP/2: a page's files and data share one connection instead of queueing on six;
#  - connections stay open 10 minutes: no new DNS lookup + TLS handshake (~0.5 s) after a short pause;
#  - no response buffering: the first part of a page is shown while the rest is prepared.
tune_site() {
  local f="$1"
  [ -f "$f" ] && ! grep -q "# itopmed-speed" "$f" || return 0
  log "Nginx speed settings: $(basename "$f")"
  cp "$f" "$f.bak"
  sed -i -E \
    -e 's/listen 443 ssl;/listen 443 ssl http2;/' \
    -e 's/listen \[::\]:443 ssl( ipv6only=on)?;/listen [::]:443 ssl http2\1;/' \
    -e 's/^( *)client_max_body_size [0-9]+m;/&\n\1# itopmed-speed\n\1keepalive_timeout 10m;\n\1proxy_buffering off;/' "$f"
  if nginx -t; then systemctl reload nginx; rm -f "$f.bak"; else mv "$f.bak" "$f"; echo "nginx -t failed: speed settings not applied to $f" >&2; fi
}
tune_site "$SITE"
if [ -n "$ADMIN_DOMAIN" ] && [ "$ADMIN_DOMAIN" != "$DOMAIN" ]; then tune_site "/etc/nginx/sites-available/$ADMIN_DOMAIN"; fi

# Sites created just now also get the standby.
use_upstream "$SITE"
if [ -n "$ADMIN_DOMAIN" ]; then use_upstream "/etc/nginx/sites-available/$ADMIN_DOMAIN"; fi
nginx -t && systemctl reload nginx

log "Helper commands"
install -d -m 0755 "$BASE/bin"
install -m 0755 "$(dirname "$0")/itopmed-admin.sh" "$BASE/bin/itopmed-admin" 2>/dev/null || true
install -m 0755 "$(dirname "$0")/itopmed-clinic.sh" "$BASE/bin/itopmed-clinic" 2>/dev/null || true
# Forced command of the GitHub Actions deploy key (see docs/DEPLOYMENT.md); kept up to date by every release.
install -m 0755 "$(dirname "$0")/itopmed-deploy.sh" "$BASE/bin/itopmed-deploy" 2>/dev/null || true
# `ssh root@<server> itopmed-update` pulls the latest CI-built release (taken from the
# tarball itself, so it arrives even when an older itopmed-deploy extracted only its own files).
if tar -xzOf "$TARBALL" ./itopmed-update.sh > "$BASE/bin/itopmed-update.new" 2>/dev/null; then
  chmod 0755 "$BASE/bin/itopmed-update.new" && mv -f "$BASE/bin/itopmed-update.new" "$BASE/bin/itopmed-update"
  ln -sfn "$BASE/bin/itopmed-update" /usr/local/bin/itopmed-update
else
  rm -f "$BASE/bin/itopmed-update.new"
fi

log "Old releases (keep the latest 3)"
ls -1dt "$BASE"/releases/* | tail -n +4 | xargs -r rm -rf

log "Done: https://$DOMAIN  ($(cat "$BASE/current/RELEASE"))"
