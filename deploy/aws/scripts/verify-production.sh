#!/usr/bin/env bash
# Read-only verification of a running API (and, optionally, the website that calls it).
#
#   deploy/aws/scripts/verify-production.sh --api https://<api-domain> \
#       [--origin https://<website-origin>] [--frontend https://<website>] [--ip <elastic-ip>] [--no-http]
#
# Sends only GET and CORS-preflight OPTIONS requests: nothing is created, no login is
# attempted, no enquiry is submitted. Safe to run against production at any time.
#   --api       base URL of the API (required)
#   --origin    website origin that must be allowed by CORS_PUBLIC_ORIGINS (default: the origin
#               of --frontend; without either, the Netlify site, with a WARN line)
#   --frontend  website URL: checks that its CSP connect-src and its JavaScript bundle name the API
#   --ip        public IP of the server: checks that requests without the API host name are refused
#   --no-http   skip the HTTP -> HTTPS redirect check (for hosts that do not listen on port 80)
# Exit 0 when every check passes, 1 when any check fails, 2 on wrong usage.
set -euo pipefail

api="" origin="" frontend="" ip="" check_http=1
value() { [[ $# -ge 2 && -n "$2" ]] || { echo "missing value for $1" >&2; exit 2; }; }
while (($#)); do
  case "$1" in
    --api) value "$@"; api="$2"; shift 2 ;;
    --origin) value "$@"; origin="$2"; shift 2 ;;
    --frontend) value "$@"; frontend="$2"; shift 2 ;;
    --ip) value "$@"; ip="$2"; shift 2 ;;
    --no-http) check_http=0; shift ;;
    -h | --help) sed -n '2,15p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
[[ "$api" =~ ^https?://[^/]+/?$ ]] || { echo "usage: $0 --api https://<api-domain> [options]" >&2; exit 2; }
api="${api%/}"
host="${api#*://}"
# The CORS origin to test: explicit, else the website being checked, else (legacy) Netlify. After
# the move to CloudFront a silent Netlify default would test the wrong site, so it is announced.
if [[ -z "$origin" && -n "$frontend" ]]; then
  origin="$(sed -E 's#^(https?://[^/]+).*#\1#' <<<"$frontend")"
elif [[ -z "$origin" ]]; then
  origin="https://advisor-group-company.netlify.app"
  echo "WARN  no --origin or --frontend: checking CORS for ${origin} (pass --origin https://<site-domain> after the move to CloudFront)"
fi
[[ "$origin" =~ ^https://[^/]+$ ]] || { echo "invalid --origin (or --frontend): ${origin}" >&2; exit 2; }
foreign="https://verify-production.invalid"
expected_csp="default-src 'none';base-uri 'none';form-action 'none';frame-ancestors 'none'"

fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
check() { if [[ "$2" == "$3" ]]; then pass "$1"; else fail "$1 (expected: $3; got: ${2:-none})"; fi; }

# curl wrapper: never follows redirects, short timeouts.
req() { curl -sS --max-time 15 --connect-timeout 10 "$@"; }
# Value of one response header (case-insensitive), last occurrence, CR removed. Never fails:
# a missing header must be reported as a failed check, not end the script under set -e.
header() { { grep -i "^$1:" <<<"$2" || true; } | tail -n 1 | cut -d: -f2- | sed 's/^ *//; s/\r$//'; }
header_count() { grep -ci "^$1:" <<<"$2" || true; }
# Response headers followed by a final "x-verify-status: <code>" line. The status comes from curl
# itself, so a proxy's "200 Connection established" line is never taken for the answer.
heads() { req -D - -o /dev/null -w 'x-verify-status: %{http_code}\n' "$@" 2>/dev/null || true; }

# 1. Health: application and database (three tries, for a server that is still starting).
body=""
for _ in 1 2 3; do
  body="$(req "${api}/health" 2>/dev/null || true)"
  [[ "$body" == '{"status":"ok","db":"ok"}' ]] && break
  sleep 3
done
check "health: /health answers status ok, db ok" "$body" '{"status":"ok","db":"ok"}'

# 2. Security headers, sent once each (nginx must not add duplicates).
hdrs="$(heads "${api}/health")"
check "headers: Content-Security-Policy is the strict API policy" "$(header content-security-policy "$hdrs")" "$expected_csp"
check "headers: exactly one Content-Security-Policy header" "$(header_count content-security-policy "$hdrs")" "1"
check "headers: X-Frame-Options DENY" "$(header x-frame-options "$hdrs")" "DENY"
check "headers: X-Content-Type-Options nosniff" "$(header x-content-type-options "$hdrs")" "nosniff"
check "headers: no X-Powered-By" "$(header_count x-powered-by "$hdrs")" "0"
if [[ "$api" == https://* ]]; then
  hsts="$(header strict-transport-security "$hdrs")"
  if [[ "$hsts" =~ max-age=([0-9]+) ]] && ((BASH_REMATCH[1] >= 15552000)); then
    pass "headers: Strict-Transport-Security max-age >= 180 days"
  else
    fail "headers: Strict-Transport-Security max-age >= 180 days (got: ${hsts:-none})"
  fi
  check "headers: exactly one Strict-Transport-Security header" "$(header_count strict-transport-security "$hdrs")" "1"
fi

# 3. Unknown path: JSON 404 from the application, not an nginx page.
code="$(req -o /dev/null -w '%{http_code}' "${api}/verify-production-unknown-path" 2>/dev/null || true)"
check "routing: unknown path answers 404" "$code" "404"

# 4. Admin API refuses a request without a session.
code="$(req -o /dev/null -w '%{http_code}' "${api}/api/v1/admin/auth/me" 2>/dev/null || true)"
check "admin: /api/v1/admin/auth/me without a session answers 401" "$code" "401"
code="$(req -o /dev/null -w '%{http_code}' "${api}/api/contact" 2>/dev/null || true)"
check "admin: GET /api/contact (legacy list, admin-only) without a session answers 401" "$code" "401"

# 5. CORS: the website origin is allowed, any other origin is refused. Preflight only: no POST.
for path in /api/v1/enquiries /api/contact; do
  hdrs="$(heads -X OPTIONS -H "Origin: ${origin}" -H 'Access-Control-Request-Method: POST' \
    -H 'Access-Control-Request-Headers: content-type' "${api}${path}")"
  check "cors: preflight ${path} from ${origin} answers 204" "$(header x-verify-status "$hdrs")" "204"
  check "cors: preflight ${path} echoes the allowed origin" "$(header access-control-allow-origin "$hdrs")" "$origin"
  hdrs="$(heads -X OPTIONS -H "Origin: ${foreign}" -H 'Access-Control-Request-Method: POST' "${api}${path}")"
  check "cors: preflight ${path} from a foreign origin answers 403" "$(header x-verify-status "$hdrs")" "403"
  check "cors: no Access-Control-Allow-Origin for a foreign origin" "$(header_count access-control-allow-origin "$hdrs")" "0"
done

# 6. Plain HTTP is redirected to HTTPS with the same path.
if [[ "$api" == https://* ]] && ((check_http)); then
  hdrs="$(heads "http://${host}/health")"
  check "tls: http://${host}/health answers 301" "$(header x-verify-status "$hdrs")" "301"
  check "tls: redirect goes to https://${host}/health" "$(header location "$hdrs")" "https://${host}/health"
fi

# 7. Server IP without the API host name: closed by the default-deny site (nginx 444 / handshake refused).
if [[ -n "$ip" ]]; then
  if req -o /dev/null "http://${ip}/health" >/dev/null 2>&1; then
    fail "default-deny: http://${ip}/ without the API host name must get no response"
  else
    pass "default-deny: http://${ip}/ without the API host name gets no response"
  fi
  if req -k -o /dev/null "https://${ip}/health" >/dev/null 2>&1; then
    fail "default-deny: https://${ip}/ without the API host name must fail the TLS handshake"
  else
    pass "default-deny: https://${ip}/ without the API host name fails the TLS handshake"
  fi
fi

# 8. Website: its CSP allows the API origin and its bundle calls this API.
if [[ -n "$frontend" ]]; then
  frontend="${frontend%/}"
  api_origin="${api}"
  hdrs="$(heads "${frontend}/")"
  csp="$(header content-security-policy "$hdrs")"
  connect="$(grep -o "connect-src[^;]*" <<<"$csp" || true)"
  # Whole source only: https://api.example.com must not match https://api.example.com.evil.net
  if [[ " ${connect//;/ } " == *" ${api_origin} "* ]]; then
    pass "website: CSP connect-src allows ${api_origin}"
  else
    fail "website: CSP connect-src allows ${api_origin} (got: ${connect:-none})"
  fi
  html="$(req "${frontend}/" 2>/dev/null || true)"
  bundle="$(grep -o 'src="/assets/index-[A-Za-z0-9_-]*\.js"' <<<"$html" | head -n 1 | cut -d'"' -f2 || true)"
  if [[ -z "$bundle" ]]; then
    fail "website: main JavaScript bundle found in ${frontend}/"
  # The origin must end there (quote, slash or end of text), not continue as a longer host name.
  elif grep -qE "${api_origin//./\\.}([\"'\`/]|$)" <<<"$(req "${frontend}${bundle}" 2>/dev/null || true)"; then
    pass "website: bundle ${bundle} calls ${api_origin}"
  else
    fail "website: bundle ${bundle} calls ${api_origin}"
  fi
fi

echo
if ((fails)); then
  echo "RESULT: ${fails} check(s) FAILED for ${api}"
  exit 1
fi
echo "RESULT: all checks passed for ${api}"
