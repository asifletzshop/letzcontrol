#!/usr/bin/env bash
# =============================================================================
# Install or update the LetzMail webmail alongside the control panel.
#
# Called from TWO places, on purpose:
#
#   install.sh          a fresh box, or a re-run over an existing install
#   lib/updates.js      every panel update
#
# Having one implementation rather than two is the whole point: the failure
# this script exists to prevent was a panel that installed and updated
# perfectly while the webmail was simply never there, so every Webmail button
# answered "The webmail service is not running". Two copies of this logic
# would drift, and the next divergence would be the same bug again.
#
# It is idempotent - safe to run repeatedly - and it never overwrites an
# operator's .env or the webmail's data/, because both outlive every update.
#
# Usage:  install-webmail.sh [SOURCE_DIR]
#         SOURCE_DIR defaults to <this script>/../webmail
#
# Environment:
#   PANEL_SSO_SECRET  the panel's WEBMAIL_SSO_SECRET - authoritative; the
#                     webmail's LETZ_SSO_SECRET is set (or corrected) to match
#   PANEL_ORIGIN      where the panel is reached, e.g. http://1.2.3.4:2087
#   WEBMAIL_DIR       install dir        (default /opt/letzmail)
#   WEBMAIL_PORT      listen port        (default 2090)
#   WEBMAIL_USER      system user        (default letzmail)
#   DO_SERVICE        0 = files only, no systemd unit (containers)
# =============================================================================
set -u

WEBMAIL_DIR="${WEBMAIL_DIR:-/opt/letzmail}"
WEBMAIL_PORT="${WEBMAIL_PORT:-2090}"
WEBMAIL_USER="${WEBMAIL_USER:-letzmail}"
WEBMAIL_SERVICE="$WEBMAIL_USER"
DO_SERVICE="${DO_SERVICE:-1}"

# install.sh and updates.js both define these; define them when run standalone.
command -v ok >/dev/null 2>&1 || ok()     { printf '  \033[32m✓\033[0m %s\n' "$*"; }
command -v warn >/dev/null 2>&1 || warn()  { printf '  \033[33m!\033[0m %s\n' "$*"; }
command -v die >/dev/null 2>&1 || die()    { printf '  \033[31m✗\033[0m %s\n' "$*" >&2; exit 1; }
command -v step >/dev/null 2>&1 || step()  { printf '\n\033[1;36m▸ %s\033[0m\n' "$*"; }

SELF_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SRC="${1:-$SELF_DIR/../webmail}"
SRC="$(cd "$SRC" 2>/dev/null && pwd || true)"

step "webmail (LetzMail)"

if [ -z "$SRC" ] || [ ! -f "$SRC/package.json" ]; then
  warn "no webmail bundled with this release - skipping"
  warn "the panel's Webmail buttons will report that the service is not running"
  exit 0
fi

# ---------------------------------------------------------------------------
# 1. A system user to run it as.
#
# Not root: the webmail serves files people upload and reads mail. It also has
# no business reading /opt/letzcontrol/config.json, which holds the panel's
# session secret and MySQL credentials - keeping it in its own directory with
# its own user is what makes that impossible rather than merely unlikely.
# ---------------------------------------------------------------------------
if ! id -u "$WEBMAIL_USER" >/dev/null 2>&1; then
  useradd --system --home-dir "$WEBMAIL_DIR" --create-home --shell /usr/sbin/nologin "$WEBMAIL_USER" 2>/dev/null \
    || useradd --system --home-dir "$WEBMAIL_DIR" --create-home --shell /bin/false "$WEBMAIL_USER" \
    || die "could not create the $WEBMAIL_USER system user"
  ok "created user $WEBMAIL_USER"
fi

# ---------------------------------------------------------------------------
# 2. Code.
#
# data/ and .env are never touched: the first holds the account database and
# uploaded files, the second holds this box's secrets and was written once.
# Everything else is replaced outright so removed files do not linger.
# ---------------------------------------------------------------------------
# Whether dependencies need (re)installing, decided BEFORE the copy below
# overwrites the installed manifests. Comparing afterwards would compare the
# file with itself - always identical - so a changed package.json could never
# trigger a reinstall and a new dependency would silently be missing at boot.
# A fingerprint of the manifests AS THEY WERE INSTALLED, written only after
# npm succeeds. Comparing the source manifests with the installed copies
# cannot work: the copy below makes them identical before this runs, and even
# reordered, a box where package.json was updated without a reinstall would
# look up to date while node_modules still held the old dependency tree.
MANIFEST="$WEBMAIL_DIR/.installed-manifest"
manifest_sum() {
  cat "$1/package.json" "$1/package-lock.json" 2>/dev/null | cksum | awk '{print $1" "$2}'
}
needs_deps=0
if [ ! -d "$WEBMAIL_DIR/node_modules" ] || [ ! -f "$MANIFEST" ]; then
  needs_deps=1   # first install, or a box installed before this file existed
elif [ "$(manifest_sum "$SRC")" != "$(cat "$MANIFEST" 2>/dev/null)" ]; then
  needs_deps=1
fi

mkdir -p "$WEBMAIL_DIR"
copied=0
for item in "$SRC"/* "$SRC"/.[!.]*; do
  [ -e "$item" ] || continue
  name="$(basename "$item")"
  case "$name" in
    node_modules|data) continue ;;
    .env) continue ;;                       # this box's secrets
    .env.*) [ "$name" = ".env.example" ] || continue ;;
  esac
  rm -rf "$WEBMAIL_DIR/$name"
  cp -a "$item" "$WEBMAIL_DIR/$name" || die "could not copy $name"
  copied=$((copied + 1))
done
ok "webmail files copied ($copied items)"

# ---------------------------------------------------------------------------
# 3. Dependencies.
#
# Reinstalled only when the manifests actually changed. `npm ci` deletes
# node_modules first, so running it on every update would buy nothing but a
# window where a failed install leaves no dependencies at all.
#
# better-sqlite3 is a native module and needs a compiler; install.sh already
# installs build-essential + python3 for node-pty, so the toolchain is there.
# ---------------------------------------------------------------------------

if [ "$needs_deps" = "1" ]; then
  (
    cd "$WEBMAIL_DIR" || exit 1
    if [ -f package-lock.json ]; then
      npm ci --omit=dev --no-audit --no-fund >/dev/null 2>&1 \
        || npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || exit 1
    else
      npm install --omit=dev --no-audit --no-fund >/dev/null 2>&1 || exit 1
    fi
  ) || die "webmail dependency install failed - check your internet connection"
  # Record what was actually installed, so the next run can tell a real
  # change from a file that merely looks different.
  manifest_sum "$WEBMAIL_DIR" > "$MANIFEST"
  ok "webmail dependencies installed"
else
  ok "webmail dependencies already current"
fi

# ---------------------------------------------------------------------------
# 4. .env - written once, then only corrected where the two sides MUST agree.
#
# An operator's edits are preserved. The single exception is
# LETZ_SSO_SECRET: if it does not match the panel's WEBMAIL_SSO_SECRET then
# every handoff ticket is rejected and every mailbox provisioning call gets a
# 401, so leaving them out of step is never the right outcome.
# ---------------------------------------------------------------------------
if [ -z "${PANEL_SSO_SECRET:-}" ]; then
  # Ask the panel itself - it is the source of truth for its own secret.
  PANEL_SSO_SECRET="$(systemctl show "$WEBMAIL_SERVICE.panel" -p Environment --value 2>/dev/null | tr ' ' '\n' | sed -n 's/^WEBMAIL_SSO_SECRET=//p' | head -1)"
  PANEL_SSO_SECRET="$(systemctl show letzcontrol -p Environment --value 2>/dev/null | tr ' ' '\n' | sed -n 's/^WEBMAIL_SSO_SECRET=//p' | head -1)"
fi

# Where the panel is reached. The installer knows the address it is being run
# on; an operator behind a hostname can override it.
if [ -z "${PANEL_ORIGIN:-}" ]; then
  PANEL_ORIGIN="http://$(hostname -I 2>/dev/null | awk '{print $1}'):${PANEL_PORT:-2087}"
fi

# The address a panel handoff signs in. Empty = SSO answers 404 and the
# buttons land on the webmail's own login, which still works - but a default
# derived from the first real mailbox means a fresh install is signed in
# from the first click rather than after someone reads the docs.
SSO_EMAIL="${LETZ_SSO_EMAIL:-}"
if [ -z "$SSO_EMAIL" ]; then
  if [ -f /etc/dovecot/dovecot-sql.conf.ext ]; then
    _c="$(sed -n 's/^connect *= *//p' /etc/dovecot/dovecot-sql.conf.ext | head -1)"
    _h="$(printf '%s' "$_c" | sed -n 's/.*host=\([^ ]*\).*/\1/p')"
    _p="$(printf '%s' "$_c" | sed -n 's/.*port=\([^ ]*\).*/\1/p')"
    _d="$(printf '%s' "$_c" | sed -n 's/.*dbname=\([^ ]*\).*/\1/p')"
    _u="$(printf '%s' "$_c" | sed -n 's/.*user=\([^ ]*\).*/\1/p')"
    _pw="$(printf '%s' "$_c" | sed -n 's/.*password=\([^ ]*\).*/\1/p')"
    if [ -n "${_h:-}" ] && [ -n "${_d:-}" ] && [ -n "${_u:-}" ]; then
      SSO_EMAIL="$(mysql -h "$_h" -P "${_p:-3306}" -u "$_u" ${_pw:+-p"$_pw"} -N -B -e \
        "SELECT username FROM $_d.mailboxes ORDER BY username LIMIT 1" 2>/dev/null | head -1)"
    fi
  fi
fi

# Mail database settings, read from Dovecot rather than invented. That file
# already holds a working user and password for this exact database, and
# making up another would risk locking the account Postfix and Dovecot use.
MD_LINES=""
if [ -f /etc/dovecot/dovecot-sql.conf.ext ]; then
  _c="$(sed -n 's/^connect *= *//p' /etc/dovecot/dovecot-sql.conf.ext | head -1)"
  _h="$(printf '%s' "$_c" | sed -n 's/.*host=\([^ ]*\).*/\1/p')"
  _p="$(printf '%s' "$_c" | sed -n 's/.*port=\([^ ]*\).*/\1/p')"
  _d="$(printf '%s' "$_c" | sed -n 's/.*dbname=\([^ ]*\).*/\1/p')"
  _u="$(printf '%s' "$_c" | sed -n 's/.*user=\([^ ]*\).*/\1/p')"
  _pw="$(printf '%s' "$_c" | sed -n 's/.*password=\([^ ]*\).*/\1/p')"
  if [ -n "${_h:-}" ] && [ -n "${_d:-}" ] && [ -n "${_u:-}" ]; then
    MD_LINES="MAIL_DB_HOST=$_h
MAIL_DB_PORT=${_p:-3306}
MAIL_DB_USER=$_u
MAIL_DB_PASSWORD=${_pw:-}
MAIL_DB_NAME=$_d"
  fi
fi

ENV_FILE="$WEBMAIL_DIR/.env"
if [ ! -f "$ENV_FILE" ]; then
  cat > "$ENV_FILE" <<EOF
# Written by the letzControl installer. Re-running the installer or updating
# the panel rewrites the code but leaves this file alone, except for
# LETZ_SSO_SECRET, which must always match the panel's own secret.

PORT=$WEBMAIL_PORT
DATA_DIR=$WEBMAIL_DIR/data
NODE_ENV=production
COOKIE_SECURE=false

# Send through this box's Postfix over loopback - no credentials needed
# because the relay is local and unauthenticated.
SMTP_HOST=127.0.0.1
SMTP_PORT=587
SMTP_SECURE=false

# Single sign-on from the control panel. The installer writes the SAME value
# into the panel's unit, so Webmail buttons open signed in and new mailboxes
# provision into this webmail without any further setup.
LETZ_SSO_SECRET=${PANEL_SSO_SECRET:-}
LETZ_SSO_EMAIL=$SSO_EMAIL

# The control panel's origin - what the superadmin view frames full-screen.
PANEL_ORIGIN=$PANEL_ORIGIN

$MD_LINES
EOF
  chmod 600 "$ENV_FILE"
  chown "$WEBMAIL_USER:$WEBMAIL_USER" "$ENV_FILE" 2>/dev/null || true
  ok ".env written"
else
  # Correct only the shared secret, and only when it is actually wrong.
  current="$(sed -n 's/^LETZ_SSO_SECRET=//p' "$ENV_FILE" | head -1)"
  if [ -n "${PANEL_SSO_SECRET:-}" ] && [ "$current" != "$PANEL_SSO_SECRET" ]; then
    if [ -n "$current" ]; then
      sed -i "s|^LETZ_SSO_SECRET=.*|LETZ_SSO_SECRET=$PANEL_SSO_SECRET|" "$ENV_FILE"
    else
      printf '\nLETZ_SSO_SECRET=%s\n' "$PANEL_SSO_SECRET" >> "$ENV_FILE"
    fi
    chmod 600 "$ENV_FILE"
    ok "LETZ_SSO_SECRET re-synced with the panel"
  else
    ok ".env kept as it was"
  fi
fi

# What is actually in force. When .env already exists it was NOT rewritten
# above, so the address derived from the first mailbox may be a different one
# from the file's LETZ_SSO_EMAIL - and provisioning the wrong address would
# create an account nobody signs in as while the real SSO address stays
# missing, which is precisely the failure this step exists to prevent.
if [ -f "$ENV_FILE" ]; then
  SSO_EMAIL="$(sed -n 's/^LETZ_SSO_EMAIL=//p' "$ENV_FILE" | head -1)"
fi

chown -R "$WEBMAIL_USER:$WEBMAIL_USER" "$WEBMAIL_DIR" 2>/dev/null || true

# ---------------------------------------------------------------------------
# 5. systemd.
# ---------------------------------------------------------------------------
if [ "$DO_SERVICE" != "1" ]; then
  warn "not creating a systemd unit (--no-service)"
  warn "start it with: cd $WEBMAIL_DIR && node server/index.js"
  exit 0
fi

if [ "$(ps -p 1 -o comm= 2>/dev/null)" != "systemd" ]; then
  warn "systemd is not PID 1 here - installed the files only"
  warn "start it with: cd $WEBMAIL_DIR && node server/index.js"
  exit 0
fi

cat > "/etc/systemd/system/$WEBMAIL_SERVICE.service" <<UNIT
[Unit]
Description=Letz Mail and Drive webmail
After=network.target

[Service]
Type=simple
User=$WEBMAIL_USER
Group=$WEBMAIL_USER
WorkingDirectory=$WEBMAIL_DIR
Environment=NODE_ENV=production
ExecStart=$(command -v node) server/index.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable "$WEBMAIL_SERVICE" >/dev/null 2>&1
systemctl restart "$WEBMAIL_SERVICE"
sleep 3

if systemctl is-active --quiet "$WEBMAIL_SERVICE"; then
  ok "$WEBMAIL_SERVICE is running on port $WEBMAIL_PORT"
else
  journalctl -u "$WEBMAIL_SERVICE" -n 15 --no-pager >&2 || true
  die "the webmail failed to start - see the log above"
fi

# ---------------------------------------------------------------------------
# 6. Make the SSO address real.
#
# A handoff ticket names an address, but a ticket can only sign in an account
# that EXISTS here - on a fresh install the database is empty, so without this
# the first click would land on the login page and look like SSO was broken.
# The password is a random placeholder: real sign-in goes through the mailbox
# password via Dovecot, so this value is never used to log anyone in.
# ---------------------------------------------------------------------------
# Both binaries are needed to build and sign the request; without them this
# step is skipped rather than attempted and reported as a mysterious failure.
if [ -n "${PANEL_SSO_SECRET:-}" ] && [ -n "$SSO_EMAIL" ] \
   && command -v openssl >/dev/null 2>&1 && command -v curl >/dev/null 2>&1; then
  _pw="$(head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  _body="$(printf '{"email":"%s","password":"%s","name":"Webmail admin"}' "$SSO_EMAIL" "$_pw")"
  _exp=$(( $(date +%s) + 60 ))
  _jti="$(head -c 8 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  # base64url, matching Node's .digest('base64url') exactly: standard base64
  # with +/ mapped to -_ and the padding dropped. Verified byte-for-byte
  # against crypto.createHmac before this line was written.
  _bh="$(printf '%s' "$_body" | openssl dgst -sha256 -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=')"
  _sig="$(printf '%s.%s.%s' "$_exp" "$_jti" "$_bh" | openssl dgst -sha256 -hmac "$PANEL_SSO_SECRET" -binary | openssl base64 -A | tr '+/' '-_' | tr -d '=' | tr -d '\n')"
  _code=$(curl -s -o /tmp/.letz-webmail-provision.json -w '%{http_code}' --max-time 10 \
    -X POST "http://127.0.0.1:$WEBMAIL_PORT/api/internal/mailbox" \
    -H 'content-type: application/json' \
    -H "x-letz-provision: $_exp.$_jti.$_bh.$_sig" \
    --data "$_body" 2>/dev/null)
  rm -f /tmp/.letz-webmail-provision.json
  case "$_code" in
    200|201) ok "SSO account ready: $SSO_EMAIL" ;;
    401)     warn "webmail did not accept the provisioning signature (secret mismatch?)" ;;
    *)       warn "could not pre-create $SSO_EMAIL - create the mailbox in the panel and it will appear" ;;
  esac
fi

exit 0
