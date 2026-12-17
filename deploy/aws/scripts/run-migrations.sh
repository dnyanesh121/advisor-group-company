#!/usr/bin/env bash
# Run knex migrations against the PRODUCTION database with the migration account, from the
# instance, without the migration password ever entering the service environment or a file
# that outlives the command.
#   sudo deploy/aws/scripts/run-migrations.sh status [release-dir]
#   sudo deploy/aws/scripts/run-migrations.sh apply  [release-dir]
# release-dir defaults to /opt/fa-api/current. Credentials are typed at hidden prompts, or read
# from Secrets Manager when MIGRATION_SECRET_ID is set (JSON keys DB_MIGRATION_USER,
# DB_MIGRATION_PASSWORD).
# "apply" requires a confirmed manual RDS snapshot and typing the database name. On a FRESH
# database (no migration applied yet) it also requires typing "initialise": the first apply
# creates the whole schema and the reference data (businesses, statuses, roles, permissions).
# Migrations are forward-only in production: never roll back as a routine step.
set -euo pipefail
BIN=/opt/fa-api/bin
die() { echo "ERROR: $*" >&2; exit "${2:-2}"; }
[[ $EUID -eq 0 ]] || die "run with sudo"
action="${1:-}"; dir="${2:-/opt/fa-api/current}"
[[ "$action" == status || "$action" == apply ]] || die "usage: run-migrations.sh status|apply [release-dir]"
[[ -f "$dir/knexfile.js" ]] || die "not a release directory: $dir"

workdir=/run/fa-api-migrate
install -d -m 0700 "$workdir"
envfile="$(mktemp "$workdir/migration.XXXXXX.env")"
chmod 0600 "$envfile"
cleanup() { shred -u "$envfile" 2>/dev/null || rm -f "$envfile"; }
trap cleanup EXIT

if [[ -n "${MIGRATION_SECRET_ID:-}" ]]; then
  # Same value rules as render-secrets.sh: systemd environment files cannot hold spaces, quotes,
  # $, # or backslashes safely, so such a value is dropped and reported as incomplete below.
  aws secretsmanager get-secret-value --secret-id "$MIGRATION_SECRET_ID" --query SecretString --output text |
    jq -r 'to_entries[]
           | select(.key | IN("DB_MIGRATION_USER", "DB_MIGRATION_PASSWORD"))
           | select(.value | type == "string" and length > 0 and (test("[\\s\"'"'"'$\\\\#]") | not))
           | "\(.key)=\(.value)"' >"$envfile"
else
  read -r -p "Migration account name: " mig_user
  read -r -s -p "Migration account password: " mig_pass; echo
  [[ "$mig_user$mig_pass" =~ [[:space:]\"\'\$#\\] ]] && die "spaces, quotes, \$, # and backslashes are not allowed"
  printf 'DB_MIGRATION_USER=%s\nDB_MIGRATION_PASSWORD=%s\n' "$mig_user" "$mig_pass" >"$envfile"
  unset mig_pass
fi
[[ "$(grep -c '^DB_MIGRATION_\(USER\|PASSWORD\)=.' "$envfile")" -eq 2 ]] ||
  die "migration credentials incomplete (or a value has spaces, quotes, \$, # or backslashes)"
chown root:root "$envfile"

run() { FA_API_DIR="$dir" FA_API_EXTRA_ENV="$envfile" "${BIN}/fa-api-run" "$@"; }

status="$(run npm run --silent migrate:status)" || { printf '%s\n' "$status"; die "migration status failed" 1; }
printf '%s\n' "$status"
[[ "$action" == status ]] && exit 0
# knex migrate:list prints "No Completed Migration files Found." for a database it never touched.
fresh=0
grep -q '^No Completed Migration files Found' <<<"$status" && fresh=1

db_name="$(sed -n 's/^DB_NAME=//p' /etc/fa-api/config.env)"
echo
echo "About to APPLY pending migrations to database '${db_name}' on $(sed -n 's/^DB_HOST=//p' /etc/fa-api/config.env)."
if [[ $fresh -eq 1 ]]; then
  echo "This database has NO applied migration: this INITIALISES a fresh database (all tables and"
  echo "the reference data). Only do this on the new, empty RDS database (GO_LIVE_PRODUCTION.md phase E)."
  read -r -p "Type initialise to continue: " init
  [[ "$init" == initialise ]] || die "aborted: fresh-database initialisation not confirmed"
fi
read -r -p "Has a manual RDS snapshot of this instance completed in the last hour? (yes/no): " backup
[[ "$backup" == yes ]] || die "aborted: take a manual RDS snapshot first (backend-mysql/docs/BACKUP_RESTORE.md section 3)"
read -r -p "Type the database name to continue: " typed
[[ "$typed" == "$db_name" ]] || die "aborted: name did not match"
run npm run --silent migrate
run npm run --silent migrate:status
