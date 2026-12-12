#!/usr/bin/env bash
# Run knex migrations against the PRODUCTION database with the migration account, from the
# instance, without the migration password ever entering the service environment or a file
# that outlives the command.
#   sudo deploy/aws/scripts/run-migrations.sh status [release-dir]
#   sudo deploy/aws/scripts/run-migrations.sh apply  [release-dir]
# release-dir defaults to /opt/fa-api/current. Credentials are typed at hidden prompts, or read
# from Secrets Manager when MIGRATION_SECRET_ID is set (JSON keys DB_MIGRATION_USER,
# DB_MIGRATION_PASSWORD).
# "apply" requires a confirmed TiDB Cloud backup/restore point and typing the database name.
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
  aws secretsmanager get-secret-value --secret-id "$MIGRATION_SECRET_ID" --query SecretString --output text |
    jq -r 'to_entries[] | select(.key | IN("DB_MIGRATION_USER","DB_MIGRATION_PASSWORD")) | "\(.key)=\(.value)"' >"$envfile"
else
  read -r -p "Migration account name: " mig_user
  read -r -s -p "Migration account password: " mig_pass; echo
  printf 'DB_MIGRATION_USER=%s\nDB_MIGRATION_PASSWORD=%s\n' "$mig_user" "$mig_pass" >"$envfile"
  unset mig_pass
fi
[[ "$(grep -c '^DB_MIGRATION_\(USER\|PASSWORD\)=.' "$envfile")" -eq 2 ]] || die "migration credentials incomplete"
chown root:root "$envfile"

run() { FA_API_DIR="$dir" FA_API_EXTRA_ENV="$envfile" "${BIN}/fa-api-run" "$@"; }

run npm run --silent migrate:status
[[ "$action" == status ]] && exit 0

db_name="$(sed -n 's/^DB_NAME=//p' /etc/fa-api/config.env)"
echo
echo "About to APPLY pending migrations to database '${db_name}'."
read -r -p "Has a TiDB Cloud backup or restore point been confirmed in the last hour? (yes/no): " backup
[[ "$backup" == yes ]] || die "aborted: confirm a backup first (backend-mysql/docs/BACKUP_RESTORE.md)"
read -r -p "Type the database name to continue: " typed
[[ "$typed" == "$db_name" ]] || die "aborted: name did not match"
run npm run --silent migrate
run npm run --silent migrate:status
