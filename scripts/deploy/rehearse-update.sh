#!/usr/bin/env bash
# Rehearses an update on a throw-away Linux machine (the GitHub runner) before the real server gets it:
# installs the release, then installs it again as an update while the site is asked without a pause.
# One failed answer fails the rehearsal. NEVER run this on the real server.
#   sudo --preserve-env=GITHUB_ACTIONS bash rehearse-update.sh dist/itopmed-linux.tar.gz
set -euo pipefail
TARBALL="$(realpath "${1:?release tarball}")"
[ "${GITHUB_ACTIONS:-}" = true ] || { echo "Only on a GitHub runner." >&2; exit 2; }
DOMAIN=itopmed.test
here="$(cd "$(dirname "$0")" && pwd)"
command -v nginx >/dev/null || { apt-get update -qq && apt-get install -y -qq nginx; }
systemctl stop apache2 2>/dev/null || true
systemctl start nginx
# No certificates here: a stand-in that says the certificate exists.
printf '#!/bin/sh\necho "    Domains: %s"\n' "$DOMAIN" > /usr/local/bin/certbot && chmod 755 /usr/local/bin/certbot

echo "== First install"
bash "$here/server-install.sh" "$TARBALL" "$DOMAIN"
grep -q "proxy_pass http://itopmed_app;" "/etc/nginx/sites-available/$DOMAIN"
before="$(readlink /opt/itopmed/current)"

# An installation from before the standby existed: the update itself must bring it.
sed -i "s#http://itopmed_app;#http://127.0.0.1:3100;#" "/etc/nginx/sites-available/$DOMAIN"
rm -f /etc/nginx/sites-enabled/itopmed-upstream /etc/nginx/sites-available/itopmed-upstream
nginx -t && systemctl reload nginx

log="$(mktemp)"; stop="$(mktemp -u)"
ask() {
  while [ ! -e "$stop" ]; do
    curl -s -o /dev/null -m 20 -w "%{http_code} $1\n" -H "Host: $DOMAIN" "http://127.0.0.1$1" >> "$log" || true
    sleep 0.05
  done
}
ask /login & a=$!
ask /api/health & b=$!
echo "== Update while the site is in use"
rc=0; bash "$here/server-install.sh" "$TARBALL" "$DOMAIN" || rc=$?
sleep 3; touch "$stop"; wait "$a" "$b" || true
echo "Answers during the update:"; sort "$log" | uniq -c
[ "$rc" = 0 ] || { echo "The update failed ($rc)" >&2; exit 1; }
[ "$(readlink /opt/itopmed/current)" != "$before" ] || { echo "The release was not swapped" >&2; exit 1; }
[ "$(grep -c '^200 ' "$log")" -gt 50 ] || { echo "Too few answers to judge" >&2; exit 1; }
if grep -qv '^200 ' "$log"; then echo "Some requests failed during the update" >&2; exit 1; fi
if systemctl is-active --quiet itopmed-standby.service; then echo "The standby is still running" >&2; exit 1; fi
echo "Nobody would have noticed the update."
