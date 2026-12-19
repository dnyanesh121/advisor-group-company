#!/usr/bin/env bash
# Safe black-box security probe of a NEW deployment before it receives visitors (the zero-traffic
# EC2 phase F, or a staging copy). Pen-test readiness: it checks the controls a tester would look
# at first. It is NOT a penetration test and does not replace one.
#
#   deploy/aws/tests/staging-security-probe.sh --api https://<api-domain> --confirm <api-domain> \
#       [--origin https://<site-domain>] [--active] [--insecure-http-local]
#
#   --api       base URL of the API under test (https://host, no path)
#   --confirm   the API host name again: the probe refuses to run without it (no accidental target)
#   --origin    website origin allowed by CORS_PUBLIC_ORIGINS (checked as allowed; others refused)
#   --active    also run the checks that write to the target's database: 11 failed admin logins
#               for a non-existent e-mail (login_attempts + audit rows, login lock for that e-mail
#               and this IP) to confirm the login rate limit. Never creates an enquiry or an account.
#   --insecure-http-local  test only: allow http://127.0.0.1:<port> and skip the TLS/nginx checks
#
# Without --active nothing is stored: every POST is invalid (refused before any database write)
# and the enquiry rate-limit check uses invalid bodies, which the limiter counts first.
# Side effect: this IP's public enquiry budget (5 / 10 min) is used up for 10 minutes.
# Refuses the current live systems (Render, Netlify). Exit 0 all passed, 1 any failed, 2 usage.
set -euo pipefail

api="" confirm="" origin="" active=0 local_http=0
value() { [[ $# -ge 2 && -n "$2" ]] || { echo "missing value for $1" >&2; exit 2; }; }
while (($#)); do
  case "$1" in
    --api) value "$@"; api="${2%/}"; shift 2 ;;
    --confirm) value "$@"; confirm="$2"; shift 2 ;;
    --origin) value "$@"; origin="$2"; shift 2 ;;
    --active) active=1; shift ;;
    --insecure-http-local) local_http=1; shift ;;
    -h | --help) sed -n '2,22p' "$0"; exit 0 ;;
    *) echo "unknown argument: $1" >&2; exit 2 ;;
  esac
done
usage() { echo "usage: $0 --api https://<api-domain> --confirm <api-domain> [--origin https://<site>] [--active]" >&2; exit 2; }
if ((local_http)); then
  [[ "$api" =~ ^http://127\.0\.0\.1:[0-9]+$ ]] || usage
else
  [[ "$api" =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || usage
fi
host="${api#*://}"
[[ "$confirm" == "$host" ]] || { echo "refused: --confirm must repeat the API host name (${host})" >&2; exit 2; }
case "$host" in
  *onrender.com | *netlify.app | *.render.com) echo "refused: ${host} is a live system that must not be probed" >&2; exit 2 ;;
esac
[[ -z "$origin" || "$origin" =~ ^https://[^/]+$ ]] || { echo "invalid --origin: ${origin}" >&2; exit 2; }

fails=0
pass() { printf 'PASS  %s\n' "$1"; }
fail() { printf 'FAIL  %s\n' "$1"; fails=$((fails + 1)); }
info() { printf 'INFO  %s\n' "$1"; }
expect_in() { # name got allowed...
  local name="$1" got="$2"; shift 2
  local a; for a in "$@"; do [[ "$got" == "$a" ]] && { pass "$name ($got)"; return; }; done
  fail "$name (got: ${got:-none}, expected one of: $*)"
}
req() { curl -sS --max-time 15 --connect-timeout 10 "$@"; }
code() { req -o /dev/null -w '%{http_code}' "$@" 2>/dev/null || echo 000; }
headers() { req -D - -o /dev/null "$@" 2>/dev/null | tr -d '\r' || true; }

echo "== target: ${api}  (mode: $([[ $active == 1 ]] && echo active || echo passive))"

# 1. Transport (nginx + certificate). Skipped for the local test mode.
if ((local_http == 0)); then
  for proto in tls1 tls1_1; do
    if openssl s_client -connect "${host}:443" -servername "$host" "-${proto}" </dev/null >/dev/null 2>&1; then
      fail "tls: ${proto} is refused"
    else
      pass "tls: ${proto} is refused"
    fi
  done
  if openssl s_client -connect "${host}:443" -servername "$host" -tls1_2 -verify_hostname "$host" -verify_return_error </dev/null >/dev/null 2>&1; then
    pass "tls: TLS 1.2 with a valid certificate for ${host}"
  else
    fail "tls: TLS 1.2 with a valid certificate for ${host}"
  fi
  server="$(headers "${api}/health" | grep -i '^server:' | cut -d: -f2- | sed 's/^ *//' || true)"
  [[ "$server" =~ [0-9] ]] && fail "headers: Server header reveals a version (${server})" || pass "headers: Server header reveals no version (${server:-absent})"
  expect_in "hosts: unknown Host header is refused" "$(code -H 'Host: not-this-site.invalid' "${api}/health")" 000 400 403 404 421 444
fi

# 2. Nothing sensitive is served.
for p in /.env /.git/config /.git/HEAD /package.json /node_modules/ /server.js /src/app.js \
         /..%2f..%2f..%2fetc%2fpasswd /%2e%2e/%2e%2e/etc/passwd /api/../../etc/passwd /backup.sql /phpinfo.php; do
  expect_in "files: ${p} is not served" "$(code "${api}${p}")" 400 403 404
done

# 3. Methods: no TRACE, no admin write without a session, legacy list closed.
expect_in "methods: TRACE is refused" "$(code -X TRACE "${api}/health")" 400 403 404 405 501
expect_in "methods: PUT /api/contact is refused" "$(code -X PUT -H 'Content-Type: application/json' --data '{}' "${api}/api/contact")" 403 404 405
expect_in "admin: GET /api/contact needs a session" "$(code "${api}/api/contact")" 401
for p in /auth/me /enquiries /users /audit-logs /enquiries/export; do
  expect_in "admin: ${p} without a session" "$(code "${api}/api/v1/admin${p}")" 401
done
expect_in "admin: forged session cookie" "$(code -H 'Cookie: __Host-fa_admin_sid=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA' "${api}/api/v1/admin/auth/me")" 401
expect_in "admin: logout without CSRF/session" "$(code -X POST -H 'Content-Type: application/json' --data '{}' "${api}/api/v1/admin/auth/logout")" 401 403

# 4. Input handling on the login (refused before any database access: invalid shape).
for body in '{"email":"x","password":"y","role":"super_admin"}' '{"email":["a"],"password":"y"}' \
            '{"email":"a@b.c","password":"y","__proto__":{"admin":true}}' '{"email":'; do
  expect_in "login: malformed body refused (${body:0:30})" "$(code -X POST -H 'Content-Type: application/json' --data "$body" "${api}/api/v1/admin/auth/login")" 400
done
expect_in "login: form-encoded body refused" "$(code -X POST --data 'email=a&password=b' "${api}/api/v1/admin/auth/login")" 415
big="$(head -c 70000 /dev/zero | tr '\0' 'a')"
expect_in "login: oversized body refused" "$(code -X POST -H 'Content-Type: application/json' --data "{\"email\":\"${big}\"}" "${api}/api/v1/admin/auth/login")" 413

# 5. CORS.
foreign="https://staging-probe.invalid"
expect_in "cors: foreign origin preflight refused" "$(code -X OPTIONS -H "Origin: ${foreign}" -H 'Access-Control-Request-Method: POST' "${api}/api/contact")" 403
acao="$(headers -X OPTIONS -H "Origin: ${foreign}" -H 'Access-Control-Request-Method: POST' "${api}/api/contact" | grep -ci '^access-control-allow-origin:' || true)"
expect_in "cors: no Access-Control-Allow-Origin for a foreign origin" "$acao" 0
expect_in "cors: admin API refuses a foreign Origin" "$(code -H "Origin: ${foreign}" "${api}/api/v1/admin/auth/me")" 403
if [[ -n "$origin" ]]; then
  expect_in "cors: ${origin} preflight allowed" "$(code -X OPTIONS -H "Origin: ${origin}" -H 'Access-Control-Request-Method: POST' "${api}/api/contact")" 204
  expect_in "cors: ${origin} may not preflight DELETE" "$(code -X OPTIONS -H "Origin: ${origin}" -H 'Access-Control-Request-Method: DELETE' "${api}/api/contact")" 403
fi

# 6. Public enquiry rate limit with INVALID bodies (the limiter counts them; nothing is stored).
codes=()
for _ in 1 2 3 4 5 6; do codes+=("$(code -X POST -H 'Content-Type: application/json' --data '{"name":""}' "${api}/api/contact")"); done
expect_in "enquiry: invalid bodies are refused (first 5)" "$(printf '%s\n' "${codes[@]:0:5}" | sort -u | tr '\n' ' ' | sed 's/ $//')" 400
expect_in "enquiry: 6th request in 10 min is rate-limited" "${codes[5]}" 429

# 7. Login rate limit (writes login_attempts / audit rows for a non-existent account).
if ((active)); then
  probe_email="probe-$(date +%s)@staging-probe.invalid"
  last=""
  for _ in $(seq 1 11); do
    last="$(code -X POST -H 'Content-Type: application/json' --data "{\"email\":\"${probe_email}\",\"password\":\"not-the-password\"}" "${api}/api/v1/admin/auth/login")"
  done
  expect_in "login: 11th attempt in 15 min is rate-limited" "$last" 429
  info "active checks wrote failed-login rows for ${probe_email} (a non-existent account)"
else
  info "login rate limit not tested (add --active on a target whose database may receive failed-login rows)"
fi

echo
if ((fails)); then echo "RESULT: ${fails} check(s) FAILED"; exit 1; fi
echo "RESULT: all probe checks passed (this is a readiness probe, not a penetration test)"
