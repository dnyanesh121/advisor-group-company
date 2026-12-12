#!/usr/bin/env bash
# Health check of the API. Local (on the EC2 instance, through the loopback port):
#   deploy/aws/scripts/healthcheck.sh
# External (from anywhere, through nginx and TLS):
#   deploy/aws/scripts/healthcheck.sh https://<api-domain>
# Exit 0 when /health returns {"status":"ok","db":"ok"} within the time limit, else 1.
set -euo pipefail
base="${1:-http://127.0.0.1:5000}"
tries="${HEALTH_TRIES:-15}"
for ((i = 1; i <= tries; i++)); do
  body="$(curl -fsS --max-time 5 "${base%/}/health" 2>/dev/null || true)"
  if [[ "$body" == '{"status":"ok","db":"ok"}' ]]; then
    echo "healthy: ${base%/}/health"
    exit 0
  fi
  sleep 2
done
echo "UNHEALTHY: ${base%/}/health (last answer: ${body:-none})" >&2
exit 1
