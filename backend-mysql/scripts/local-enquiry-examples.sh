#!/usr/bin/env bash
# Sends one enquiry shaped like each website form to a LOCAL backend-mysql API.
# Local development only: refuses any API URL that is not localhost / 127.0.0.1.
#
# Usage (from backend-mysql/, with the API running):
#   bash scripts/local-enquiry-examples.sh
#   API_URL=http://localhost:5001 ORIGIN=http://localhost:5173 bash scripts/local-enquiry-examples.sh
#
# ORIGIN must be listed in CORS_PUBLIC_ORIGINS in your .env. The public rate limit is
# 5 submissions per 10 minutes per IP (shared by both paths); this script uses 2.
# Restarting the API resets the counter (it is kept in memory).
set -euo pipefail

API_URL="${API_URL:-http://localhost:5000}"
ORIGIN="${ORIGIN:-http://localhost:5173}"

case "$API_URL" in
  http://localhost:*|http://127.0.0.1:*|http://localhost|http://127.0.0.1) ;;
  *) echo "Refusing: API_URL must be a local http://localhost or http://127.0.0.1 address." >&2; exit 2 ;;
esac

post() {
  local label="$1" path="$2" body="$3"
  echo "== ${label}: POST ${path}"
  curl --silent --show-error --max-time 10 \
    --write-out '\nHTTP %{http_code}\n\n' \
    --header 'Content-Type: application/json' \
    --header "Origin: ${ORIGIN}" \
    --data-binary "$body" \
    "${API_URL}${path}"
}

echo "== CORS preflight for ${ORIGIN} (expect HTTP 204)"
curl --silent --show-error --max-time 10 --output /dev/null \
  --write-out 'HTTP %{http_code}\n\n' \
  --request OPTIONS \
  --header "Origin: ${ORIGIN}" \
  --header 'Access-Control-Request-Method: POST' \
  --header 'Access-Control-Request-Headers: content-type' \
  "${API_URL}/api/contact"

# Form 1: frontend/src/components/Contactus.jsx (name, mobile, email, interest, message).
# interest is one of: "" (Unassigned), Insurance, Mutual Funds, Loans, Real Estate, Web and Digital.
post 'Form 1 (Contactus.jsx), expect HTTP 201' '/api/contact' '{
  "name": "Local Test One",
  "mobile": "9000000001",
  "email": "local.test.one@example.com",
  "interest": "Insurance",
  "message": "Local development test enquiry from form 1."
}'

# Form 2: frontend/src/components/ContactUs/Getintouch.jsx (name, email, mobile, subject, message).
# No interest field, so the enquiry is Unassigned. subject is optional (empty = not supplied).
post 'Form 2 (Getintouch.jsx), expect HTTP 201' '/api/contact' '{
  "name": "Local Test Two",
  "email": "local.test.two@example.com",
  "mobile": "9000000002",
  "subject": "Local test subject",
  "message": "Local development test enquiry from form 2."
}'
