#!/usr/bin/env bash
# Switch the API back to an installed release (default: the one active before the last deploy).
#   sudo deploy/aws/scripts/rollback-release.sh            # previous release
#   sudo deploy/aws/scripts/rollback-release.sh <git-sha>  # a specific installed release
# Code only: the database schema is NOT changed. If the newer release added migrations, the
# older code must be compatible with them (additive migrations only); otherwise fix forward.
set -euo pipefail
BASE=/opt/fa-api
BIN="${BASE}/bin"
die() { echo "ERROR: $*" >&2; exit "${2:-2}"; }
[[ $EUID -eq 0 ]] || die "run with sudo"

current="$(readlink -e "${BASE}/current" 2>/dev/null || true)"
if [[ -n "${1:-}" ]]; then
  [[ "$1" =~ ^[0-9a-f]{7,40}$ ]] || die "invalid git sha: $1"
  target="${BASE}/releases/$1"
else
  target="$(cat "${BASE}/previous-release" 2>/dev/null || true)"
  [[ -n "$target" ]] || die "no previous release recorded; pass a git sha"
fi
[[ -d "$target" && -f "$target/src/server.js" ]] || die "release not installed: $target"
[[ "$target" != "$current" ]] || die "that release is already active"

newer_migrations="$(comm -23 <(ls "$current/src/db/migrations" 2>/dev/null | sort) <(ls "$target/src/db/migrations" | sort))"
if [[ -n "$newer_migrations" ]]; then
  echo "WARNING: the active release has migrations the target does not know:" >&2
  echo "$newer_migrations" | sed 's/^/  /' >&2
  echo "They stay applied. Continue only if they are backwards compatible." >&2
  read -r -p "Type ROLLBACK to continue: " answer
  [[ "$answer" == "ROLLBACK" ]] || die "aborted"
fi

ln -sfn "$target" "${BASE}/current.tmp"
mv -Tf "${BASE}/current.tmp" "${BASE}/current"
[[ -n "$current" ]] && echo "$current" >"${BASE}/previous-release"
systemctl reset-failed fa-api 2>/dev/null || true # a crash loop may have hit the start limit
systemctl restart fa-api
"${BIN}/healthcheck.sh" || die "health check failed after rollback; see journalctl -u fa-api" 1
echo "ACTIVE: $(basename "$target")"
