#!/usr/bin/env bash
# =============================================================================
# Sync the LetzMail source into this repository's bundled webmail/ copy.
#
# webmail/ IS the distribution channel: lib/updates.js runs
# scripts/install-webmail.sh on every panel update, and that script copies
# webmail/ over /opt/letzmail (keeping only .env, data/ and node_modules).
# A stale bundle therefore reverts every webmail fix on the next panel
# update - which is exactly how the loopback-TLS send fix was rolled back
# twice in one night, breaking "Couldn't send" both times.
#
# Run this after every change to the webmail source, then commit:
#
#   scripts/sync-webmail-bundle.sh [SOURCE_DIR]
#   git add webmail && git commit -m "Sync webmail bundle"
#
# SOURCE_DIR defaults to ~/Projects/letzmail (the working copy).
# =============================================================================
set -euo pipefail

SRC="${1:-$HOME/Projects/letzmail}"
SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DST="$SELF_DIR/../webmail"

if [ ! -f "$SRC/package.json" ]; then
  echo "no webmail source at $SRC" >&2
  exit 1
fi
if [ ! -d "$DST" ]; then
  echo "no bundled webmail at $DST" >&2
  exit 1
fi

# .env (this box's secrets), data/ (accounts and uploads) and node_modules
# are never part of the bundle - install-webmail.sh keeps the first two and
# reinstalls the third itself. Everything else mirrors the source exactly,
# and --delete removes files that were deleted upstream.
rsync -a --delete \
  --exclude node_modules \
  --exclude data \
  --exclude .env \
  "$SRC/" "$DST/"

echo "synced $SRC -> $DST"
echo
echo "changed files:"
git -C "$SELF_DIR/.." status --short webmail/ | sed 's/^/  /'
echo
echo "next: git add webmail && git commit && git push"
