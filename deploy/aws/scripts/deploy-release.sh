#!/usr/bin/env bash
# Install a backend release on the EC2 instance, switch to it and verify it; roll back
# automatically if the health check fails. Run as root (sudo) from a copy of deploy/aws.
#
#   sudo deploy/aws/scripts/deploy-release.sh <git-sha> <fa-api-<sha>.tar.gz> [--migrations-applied]
#
# The tarball is the "backend-release" GitHub Actions artifact (git archive of backend-mysql/ at
# a commit whose CI passed) with its .sha256 file next to it.
# Exit codes: 0 deployed; 1 failed (rolled back if a switch happened); 2 usage/precondition;
#             3 installed but NOT switched because migrations must be confirmed first.
set -euo pipefail

BASE=/opt/fa-api
BIN="${BASE}/bin"
die() { echo "ERROR: $*" >&2; exit "${2:-2}"; }

[[ $EUID -eq 0 ]] || die "run with sudo"
sha="${1:-}"; tarball="${2:-}"; flag="${3:-}"
[[ "$sha" =~ ^[0-9a-f]{7,40}$ ]] || die "usage: deploy-release.sh <git-sha> <tarball> [--migrations-applied]"
[[ -f "$tarball" ]] || die "tarball not found: $tarball"
[[ -z "$flag" || "$flag" == "--migrations-applied" ]] || die "unknown option: $flag"

if [[ -f "${tarball}.sha256" ]]; then
  (cd "$(dirname "$tarball")" && sha256sum --check --status "$(basename "$tarball").sha256") || die "checksum mismatch for $tarball"
  echo "checksum OK"
else
  die "missing ${tarball}.sha256 (download it with the artifact)"
fi

rel="${BASE}/releases/${sha}"
current="$(readlink -e "${BASE}/current" 2>/dev/null || true)"
[[ "$rel" != "$current" ]] || die "release ${sha} is already active"

# 1. Unpack and install production dependencies as the unprivileged build user.
#    A release installed by an earlier run (for example one stopped at the migration check,
#    exit 3) is reused; a partial directory from an interrupted run is refused.
if [[ -e "$rel" ]]; then
  [[ -f "$rel/.fa-release-installed" ]] ||
    die "incomplete ${rel} from an interrupted run: remove it (sudo rm -rf ${rel}) and retry"
  echo "release ${sha} already installed; reusing it"
else
  mkdir -p "$rel"
  tar -xzf "$tarball" -C "$rel" --strip-components=1 --no-same-owner
  [[ -f "$rel/src/server.js" && -f "$rel/package-lock.json" ]] || { rm -rf "$rel"; die "tarball does not contain backend-mysql"; }
  find "$rel" -name '.env*' ! -name '.env.example' -delete
  chown -R fa-deploy:fa-deploy "$rel"
  runuser -u fa-deploy -- bash -c "cd '$rel' && HOME=/var/lib/fa-deploy npm ci --omit=dev --no-audit --no-fund --no-update-notifier --loglevel=error" ||
    { rm -rf "$rel"; die "npm ci failed" 1; }
  touch "$rel/.fa-release-installed"
  chown -R root:fa-api "$rel"
  chmod -R u=rwX,g=rX,o= "$rel"
  echo "installed ${rel}"
fi

# 2. New migrations are never applied by this script (see run-migrations.sh).
new_migrations="$(comm -13 \
  <(ls "${current:-/nonexistent}/src/db/migrations" 2>/dev/null | sort) \
  <(ls "$rel/src/db/migrations" | sort))"
if [[ -n "$new_migrations" && "$flag" != "--migrations-applied" ]]; then
  echo "Release ${sha} contains migrations the running release does not have:" >&2
  echo "$new_migrations" | sed 's/^/  /' >&2
  echo "Confirm they are applied (sudo deploy/aws/scripts/run-migrations.sh status ${rel})," >&2
  echo "apply them if needed (run-migrations.sh apply ${rel}), then re-run with --migrations-applied." >&2
  echo "The release stays installed but is NOT active." >&2
  exit 3
fi

# 3. Pre-flight with the new code and the real configuration (no secrets printed).
grep -q '"check:config"' "$rel/package.json" ||
  die "release ${sha} has no check:config script (it predates the AWS deployment files); deploy a newer commit" 1
FA_API_DIR="$rel" "${BIN}/fa-api-run" npm run --silent check:config -- --db || die "configuration check failed; nothing switched" 1

# 4. Switch atomically, restart, verify.
switch_to() {
  ln -sfn "$1" "${BASE}/current.tmp"
  mv -Tf "${BASE}/current.tmp" "${BASE}/current"
}
# A crash-looping release can exhaust the unit's start limit (StartLimitBurst); clear it so
# the restart below, and the automatic rollback, are not refused by systemd.
restart_api() { systemctl reset-failed fa-api 2>/dev/null || true; systemctl restart fa-api; }
old_previous="$(cat "${BASE}/previous-release" 2>/dev/null || true)"
[[ -n "$current" ]] && echo "$current" >"${BASE}/previous-release"
switch_to "$rel"
if restart_api && "${BIN}/healthcheck.sh"; then
  echo "DEPLOYED ${sha}"
else
  echo "health check failed after switching to ${sha}" >&2
  if [[ -n "$current" ]]; then
    switch_to "$current"
    if [[ -n "$old_previous" ]]; then echo "$old_previous" >"${BASE}/previous-release"; else rm -f "${BASE}/previous-release"; fi
    if restart_api && "${BIN}/healthcheck.sh"; then
      echo "ROLLED BACK to $(basename "$current"); ${sha} stays installed but inactive" >&2
    else
      echo "CRITICAL: rollback to $(basename "$current") is not healthy either: follow ROLLBACK_RUNBOOK.md" >&2
    fi
  fi
  echo "inspect: journalctl -u fa-api -n 100 --no-pager" >&2
  exit 1
fi

# 5. Keep the 3 newest releases plus the active and previous ones.
keep_prev="$(cat "${BASE}/previous-release" 2>/dev/null || true)"
ls -1dt "${BASE}"/releases/*/ | tail -n +4 | while read -r old; do
  old="${old%/}"
  [[ "$old" == "$rel" || "$old" == "$keep_prev" ]] && continue
  rm -rf -- "$old" && echo "removed old release $(basename "$old")"
done
