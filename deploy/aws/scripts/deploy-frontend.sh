#!/usr/bin/env bash
# Publishes a built website (frontend/dist) to the private S3 bucket behind CloudFront.
# Run by .github/workflows/frontend-deploy.yml with short-lived OIDC credentials; an operator
# can run it the same way with credentials for the frontend deploy role.
#
#   deploy-frontend.sh --dist <dir> --bucket <site-bucket> --distribution <distribution-id> \
#                      --api-origin https://<api-domain> [--site https://<site-domain>] [--dry-run]
#
# Order (an old page never loads a missing file, a new page never loads an old file):
#   1. checks: dist has index.html and assets/; dist/_headers allows the API origin in connect-src;
#      with --site, the CSP CloudFront serves now equals dist/_headers (update the response
#      headers policy FIRST: deploy/aws/frontend/README.md)
#   2. assets/ (hashed names) uploaded, cached for a year, never deleted here
#   3. other files uploaded with revalidation; files gone from the build deleted (not assets/)
#   4. index.html last
#   5. CloudFront invalidation of /* and wait
#   6. with --site: smoke checks of the live site
# _headers and _redirects are Netlify-only and are never uploaded (CloudFront has the headers
# policy and the spa-routing function). --dry-run passes --dryrun to aws s3 and skips 5 and 6.
# Exit codes: 0 published, 1 failed, 2 usage or a check before upload.
set -euo pipefail

die() { echo "ERROR: $1" >&2; exit "${2:-1}"; }
usage() { sed -n '5,7p' "$0" >&2; exit 2; }

dist="" bucket="" distribution="" api_origin="" site="" dry=0
while (($#)); do
  case "$1" in
    --dist) dist="${2:-}"; shift 2 ;;
    --bucket) bucket="${2:-}"; shift 2 ;;
    --distribution) distribution="${2:-}"; shift 2 ;;
    --api-origin) api_origin="${2:-}"; shift 2 ;;
    --site) site="${2:-}"; shift 2 ;;
    --dry-run) dry=1; shift ;;
    *) usage ;;
  esac
done
[[ -n "$dist" && -n "$bucket" && -n "$distribution" && -n "$api_origin" ]] || usage

# S3 bucket name rules (no dots: the bucket is only reached by CloudFront over its REST endpoint).
[[ "$bucket" =~ ^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$ ]] || die "invalid bucket name: $bucket" 2
[[ "$distribution" =~ ^E[A-Z0-9]{8,20}$ ]] || die "invalid CloudFront distribution id: $distribution" 2
[[ "$api_origin" =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:[0-9]{1,5})?$ ]] || die "--api-origin must be https://host[:port] with no path: $api_origin" 2
if [[ -n "$site" ]]; then
  site="${site%/}"
  [[ "$site" =~ ^https://[a-z0-9]([a-z0-9.-]*[a-z0-9])?$ ]] || die "--site must be https://host: $site" 2
fi

[[ -f "$dist/index.html" ]] || die "$dist/index.html not found: build first (npm run build)" 2
[[ -d "$dist/assets" ]] || die "$dist/assets not found" 2
[[ -f "$dist/_headers" ]] || die "$dist/_headers not found" 2

# First "Name: value" line for a header name (case-insensitive), value trimmed. One awk, no
# early-closing pipe (a SIGPIPE under pipefail would abort the script).
header_value() {
  awk -v n="$1" '{ l = $0; sub(/\r$/, "", l); if (tolower(l) ~ "^[ \t]*" n ":") { sub(/^[ \t]*[^:]*:[ \t]*/, "", l); sub(/[ \t]+$/, "", l); print l; exit } }'
}
csp_of() { header_value content-security-policy; }
built_csp="$(csp_of <"$dist/_headers")"
[[ -n "$built_csp" ]] || die "no Content-Security-Policy in $dist/_headers" 2
connect="$(grep -o 'connect-src[^;]*' <<<"$built_csp" || true)"
# Whole source only: https://api.example.com must not match https://api.example.com.evil.net
[[ " ${connect} " == *" ${api_origin} "* ]] || die "the build's CSP connect-src does not allow ${api_origin} (VITE_API_URL wrong at build time?): ${connect:-none}" 2
grep -qF "$api_origin" < <(cat "$dist"/assets/*.js) || die "no JavaScript bundle in $dist/assets calls ${api_origin}" 2

fetch_headers() { curl -sS --proto '=https' --tlsv1.2 --max-time 20 -o /dev/null -D - "$1" | tr -d '\r'; }

live_status() { curl -sS --proto '=https' --tlsv1.2 --max-time 20 -o /dev/null -w '%{http_code}' "$1" || true; }

if [[ -n "$site" && "$(live_status "${site}/")" != 200 ]]; then
  # First deployment: the bucket is empty, so CloudFront answers 403. The smoke checks after the
  # upload still require the served CSP to equal this build's.
  echo "WARN ${site}/ does not answer 200 yet (first deployment?): CSP pre-check skipped"
elif [[ -n "$site" ]]; then
  live_csp="$(fetch_headers "${site}/" | header_value content-security-policy || true)"
  if [[ "$live_csp" != "$built_csp" ]]; then
    echo "built CSP: $built_csp" >&2
    echo "live CSP:  ${live_csp:-none}" >&2
    die "CloudFront serves a different Content-Security-Policy than this build: update the response headers policy first (npm run cloudfront:headers; deploy/aws/frontend/README.md)" 2
  fi
  echo "OK: CloudFront already serves this build's Content-Security-Policy"
fi

s3=(aws s3)
((dry)) && s3+=(--dryrun)
dest="s3://${bucket}"

echo "== 1/4 assets (immutable)"
"${s3[@]}" sync "$dist/assets" "${dest}/assets" --no-progress --only-show-errors \
  --cache-control 'public, max-age=31536000, immutable'

echo "== 2/4 other files (revalidated; removed files deleted, assets/ kept)"
"${s3[@]}" sync "$dist" "$dest" --no-progress --only-show-errors --delete \
  --exclude 'assets/*' --exclude 'index.html' --exclude '_headers' --exclude '_redirects' \
  --cache-control 'public, max-age=0, must-revalidate'

echo "== 3/4 index.html"
"${s3[@]}" cp "$dist/index.html" "${dest}/index.html" --no-progress --only-show-errors \
  --cache-control 'no-cache' --content-type 'text/html; charset=utf-8'

if ((dry)); then
  echo "DRY RUN: nothing uploaded; no invalidation, no smoke checks"
  exit 0
fi

echo "== 4/4 CloudFront invalidation"
inv="$(aws cloudfront create-invalidation --distribution-id "$distribution" --paths '/*' --query 'Invalidation.Id' --output text)"
[[ "$inv" =~ ^[A-Z0-9]+$ ]] || die "unexpected invalidation id: $inv"
aws cloudfront wait invalidation-completed --distribution-id "$distribution" --id "$inv"
echo "invalidation $inv completed"

[[ -n "$site" ]] || { echo "published (no --site: smoke checks skipped)"; exit 0; }

echo "== smoke checks on ${site}"
fails=0
check() { if [[ "$2" == "$3" ]]; then echo "PASS $1"; else echo "FAIL $1 (got: ${2:-none}, want: $3)"; fails=$((fails + 1)); fi; }
status_of() { live_status "$1"; }
type_of() { fetch_headers "$1" | header_value content-type || true; }

h="$(fetch_headers "${site}/")"
check "/ status" "$(head -n 1 <<<"$h" | awk '{print $2}')" "200"
check "/ CSP is the build's" "$(header_value content-security-policy <<<"$h")" "$built_csp"
check "/ X-Frame-Options" "$(header_value x-frame-options <<<"$h")" "DENY"
check "/ Strict-Transport-Security" "$(header_value strict-transport-security <<<"$h")" "max-age=31536000"
check "/loans (SPA route) status" "$(status_of "${site}/loans")" "200"
check "/loans is HTML" "$(type_of "${site}/loans" | cut -d';' -f1)" "text/html"
check "/robots.txt status" "$(status_of "${site}/robots.txt")" "200"
# /_headers has no "." so the routing function answers it with index.html; the file itself must
# never be served (it is never uploaded).
# Fetch first, then search: piping curl into grep -q under pipefail can report "absent" when the
# file IS served (grep exits early, curl gets SIGPIPE), and a failed fetch must not pass either.
headers_probe() {
  local body
  body="$(curl -sS --proto '=https' --tlsv1.2 --max-time 20 "$1")" || { echo "unreachable"; return; }
  if grep -qi '^[[:space:]]*Content-Security-Policy:' <<<"$body"; then echo published; else echo absent; fi
}
check "/_headers file is not published" "$(headers_probe "${site}/_headers")" "absent"
bundle="$(grep -o 'src="/assets/index-[A-Za-z0-9_-]*\.js"' "$dist/index.html" | head -n 1 | cut -d'"' -f2 || true)"
if [[ -n "$bundle" ]]; then
  bh="$(fetch_headers "${site}${bundle}")"
  check "${bundle} status" "$(head -n 1 <<<"$bh" | awk '{print $2}')" "200"
  check "${bundle} cache" "$(header_value cache-control <<<"$bh")" "public, max-age=31536000, immutable"
else
  check "main bundle in index.html" "" "/assets/index-*.js"
fi
check "missing asset is not HTML 200" "$(status_of "${site}/assets/missing-$RANDOM.js")" "403"
sitemap="$(curl -sS --proto '=https' --max-time 20 "${site}/robots.txt" | grep -i '^Sitemap:' | awk '{print $2}' || true)"
[[ "$sitemap" == "${site}/"* ]] || echo "WARN robots.txt points the sitemap at ${sitemap:-nothing}, not ${site} (build with VITE_SITE_ORIGIN=${site}; the deploy workflow sets it from SITE_URL)"

((fails)) && die "${fails} smoke check(s) failed; roll back by re-running the deploy for the previous commit (ROLLBACK_RUNBOOK.md)"
echo "published and verified: ${site}"
