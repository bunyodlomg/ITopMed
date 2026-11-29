#!/usr/bin/env bash
# One-line update from any device:   ssh root@<server> itopmed-update
#   itopmed-update --force   reinstall even when the server already runs that release
#
# The server never builds. Every successful CI run on main (checks passed) publishes
# its Linux release to the GitHub release "main-latest" of the public repository.
# This downloads that release, checks size + SHA-256 and installs it through
# itopmed-deploy (same lock, same checks, same bundled installer, which takes an
# encrypted backup before migrating and refuses to update without one).
set -euo pipefail
REPO="${ITM_REPO:-bunyodlomg/ITopMed}"
URL="https://github.com/$REPO/releases/download/main-latest"
BASE=/opt/itopmed
FORCE=0
[ "${1:-}" = "--force" ] && FORCE=1

dir="$(mktemp -d /root/itopmed-update.XXXXXX)"
trap 'rm -rf "$dir"' EXIT

echo "▸ Downloading the latest release of $REPO"
curl -fsSL --retry 3 -o "$dir/release.tar.gz" "$URL/itopmed-linux.tar.gz"
curl -fsSL --retry 3 -o "$dir/release.sha256" "$URL/itopmed-linux.tar.gz.sha256"
sum="$(cut -d' ' -f1 "$dir/release.sha256")"
echo "$sum  $dir/release.tar.gz" | sha256sum -c --quiet - || { echo "Checksum mismatch; nothing installed" >&2; exit 3; }

new="$(tar -xzOf "$dir/release.tar.gz" ./RELEASE | awk '{print $2}')"
cur="$(awk '{print $2}' "$BASE/current/RELEASE" 2>/dev/null || true)"
echo "▸ Server runs: ${cur:-none}   latest: $new"
if [ "$new" = "$cur" ] && [ "$FORCE" = 0 ]; then
  echo "Already up to date (use --force to reinstall)."
  exit 0
fi

{ echo "$(stat -c %s "$dir/release.tar.gz") $sum"; cat "$dir/release.tar.gz"; } | "$BASE/bin/itopmed-deploy"

for i in $(seq 1 30); do
  if curl -fsS "http://127.0.0.1:3100/api/health" >/dev/null 2>&1; then
    echo "▸ Updated: $(cat "$BASE/current/RELEASE")"
    exit 0
  fi
  sleep 2
done
echo "The app does not answer after the update" >&2
exit 1
