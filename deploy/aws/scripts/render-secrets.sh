#!/usr/bin/env bash
# Writes /etc/fa-api/secrets.env (root 0600) from one AWS Secrets Manager secret whose value is
# JSON with the keys DB_USER, DB_PASSWORD and optionally FAST2SMS_API_KEY. Needs the AWS CLI v2,
# jq, and an instance role allowed secretsmanager:GetSecretValue on that secret only.
#   sudo deploy/aws/scripts/render-secrets.sh fa-api/prod/runtime
# Values are never printed. The API reads them at start: restart fa-api afterwards.
set -euo pipefail
[[ $EUID -eq 0 ]] || { echo "run with sudo" >&2; exit 2; }
secret_id="${1:?usage: render-secrets.sh <secret-id>}"
target=/etc/fa-api/secrets.env
umask 077
tmp="$(mktemp /etc/fa-api/.secrets.XXXXXX)"
trap 'rm -f "$tmp"' EXIT
aws secretsmanager get-secret-value --secret-id "$secret_id" --query SecretString --output text |
  jq -r 'to_entries[]
         | select(.key | IN("DB_USER", "DB_PASSWORD", "FAST2SMS_API_KEY"))
         | select(.value | type == "string" and length > 0 and (test("[\\s\"'"'"'$\\\\#]") | not))
         | "\(.key)=\(.value)"' >"$tmp"
for key in DB_USER DB_PASSWORD; do
  grep -q "^${key}=" "$tmp" || { echo "secret is missing ${key} (or the value has spaces, quotes, \$, # or backslashes)" >&2; exit 1; }
done
chown root:root "$tmp"
chmod 0600 "$tmp"
mv -f "$tmp" "$target"
trap - EXIT
echo "wrote ${target} ($(wc -l <"$target") variables); restart fa-api to apply"
