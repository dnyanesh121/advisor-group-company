#!/usr/bin/env bash
# Tests deploy/aws/scripts/deploy-frontend.sh without AWS: `aws` is a stub that records its
# arguments, `curl` is fake-site-curl.mjs (the site as CloudFront would serve it, through the
# real spa-routing function). Run by frontend-ci after the AWS build:
#
#   deploy/aws/tests/deploy-frontend.sh frontend/dist-aws      (built with VITE_API_URL=https://api.example.com VITE_SITE_ORIGIN=https://www.example.com)
set -euo pipefail

dist="$(cd "${1:?usage: deploy-frontend.sh <dist built with VITE_API_URL=https://api.example.com>}" && pwd)"
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
script="$here/../scripts/deploy-frontend.sh"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

mkdir -p "$work/bin"
cat >"$work/bin/aws" <<'EOF'
#!/usr/bin/env bash
printf '%s\n' "$*" >>"$AWS_LOG"
if [[ "$1 $2" == "cloudfront create-invalidation" ]]; then echo I2EXAMPLE7ID; fi
exit 0
EOF
printf '#!/usr/bin/env bash\nexec node %q "$@"\n' "$here/fake-site-curl.mjs" >"$work/bin/curl"
chmod +x "$work/bin/aws" "$work/bin/curl"
export PATH="$work/bin:$PATH" AWS_LOG="$work/aws.log" FAKE_SITE_DIR="$dist" FAKE_HEADERS_FILE="$dist/_headers"

fails=0
ok() { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
run() { : >"$AWS_LOG"; set +e; "$script" "$@" >"$work/out" 2>&1; rc=$?; set -e; }
base=(--dist "$dist" --bucket fa-website-prod-123456789012 --distribution E1ABCDEFGHIJKL --api-origin https://api.example.com)

# 1. Full publish with smoke checks.
run "${base[@]}" --site https://www.example.com
if ((rc == 0)); then ok "publish: exit 0"; else bad "publish: exit $rc"; cat "$work/out"; fi
mapfile -t calls <"$AWS_LOG"
[[ "${#calls[@]}" -eq 5 ]] && ok "publish: 5 aws calls" || bad "publish: ${#calls[@]} aws calls"
[[ "${calls[0]}" == "s3 sync $dist/assets s3://fa-website-prod-123456789012/assets "*"--cache-control public, max-age=31536000, immutable" ]] \
  && ok "publish: assets first, immutable, no --delete" || bad "publish: call 1: ${calls[0]}"
[[ "${calls[0]}" != *--delete* ]] || bad "publish: assets must not be deleted"
[[ "${calls[1]}" == "s3 sync $dist s3://fa-website-prod-123456789012 "*"--delete --exclude assets/* --exclude index.html --exclude _headers --exclude _redirects --cache-control public, max-age=0, must-revalidate" ]] \
  && ok "publish: other files second, revalidated, _headers/_redirects excluded" || bad "publish: call 2: ${calls[1]}"
[[ "${calls[2]}" == "s3 cp $dist/index.html s3://fa-website-prod-123456789012/index.html "*"--cache-control no-cache --content-type text/html; charset=utf-8" ]] \
  && ok "publish: index.html last, no-cache" || bad "publish: call 3: ${calls[2]}"
[[ "${calls[3]}" == "cloudfront create-invalidation --distribution-id E1ABCDEFGHIJKL --paths /* "* ]] && ok "publish: invalidation /*" || bad "publish: call 4: ${calls[3]}"
[[ "${calls[4]}" == "cloudfront wait invalidation-completed --distribution-id E1ABCDEFGHIJKL --id I2EXAMPLE7ID" ]] && ok "publish: waits for the invalidation" || bad "publish: call 5: ${calls[4]}"
grep -q '^FAIL' "$work/out" && bad "publish: a smoke check failed" || ok "publish: all smoke checks passed"
[[ "$(grep -c '^PASS' "$work/out")" -ge 10 ]] && ok "publish: smoke checks ran" || bad "publish: smoke checks missing"
grep -q '^WARN robots.txt' "$work/out" && bad "publish: robots.txt warning although the build names this site" || ok "publish: robots.txt names this site (no warning)"
run "${base[@]}" --site https://other.example.com
((rc == 0)) && grep -q '^WARN robots.txt' "$work/out" && ok "publish: warns when robots.txt names another site" || bad "publish to another site: rc=$rc, robots.txt warning missing"

# 2. CloudFront still serves an older CSP: refused before any upload.
FAKE_CSP="default-src 'self'; connect-src 'self' https://advisor-group-mysql-api.onrender.com" run "${base[@]}" --site https://www.example.com
[[ $rc -eq 2 && ! -s "$AWS_LOG" ]] && ok "stale CloudFront CSP: refused, nothing uploaded" || bad "stale CloudFront CSP: rc=$rc, aws: $(cat "$AWS_LOG")"
grep -q 'update the response headers policy first' "$work/out" && ok "stale CloudFront CSP: says what to do" || bad "stale CSP message"

# 3. Build made for another API (or a look-alike origin): refused before any upload.
for origin in https://api.example.co https://api.example.com.evil.net https://other.example.com; do
  run --dist "$dist" --bucket fa-website-prod-123456789012 --distribution E1ABCDEFGHIJKL --api-origin "$origin"
  [[ $rc -eq 2 && ! -s "$AWS_LOG" ]] && ok "api origin $origin: refused" || bad "api origin $origin: rc=$rc"
done

# 4. Invalid arguments.
run --dist "$dist" --bucket Bad_Bucket --distribution E1ABCDEFGHIJKL --api-origin https://api.example.com
[[ $rc -eq 2 && ! -s "$AWS_LOG" ]] && ok "invalid bucket: refused" || bad "invalid bucket: rc=$rc"
run --dist "$dist" --bucket fa-website-prod-123456789012 --distribution 'E1; rm -rf' --api-origin https://api.example.com
[[ $rc -eq 2 && ! -s "$AWS_LOG" ]] && ok "invalid distribution id: refused" || bad "invalid distribution id: rc=$rc"
run --dist "$dist" --bucket fa-website-prod-123456789012 --distribution E1ABCDEFGHIJKL --api-origin http://api.example.com
[[ $rc -eq 2 ]] && ok "http api origin: refused" || bad "http api origin: rc=$rc"
run --dist "$work/none" --bucket fa-website-prod-123456789012 --distribution E1ABCDEFGHIJKL --api-origin https://api.example.com
[[ $rc -eq 2 ]] && ok "missing build: refused" || bad "missing build: rc=$rc"

# 5. Dry run: aws s3 --dryrun only.
run "${base[@]}" --dry-run
mapfile -t calls <"$AWS_LOG"
[[ $rc -eq 0 && "${#calls[@]}" -eq 3 && "${calls[0]}" == "s3 --dryrun sync "* && "${calls[2]}" == "s3 --dryrun cp "* ]] \
  && ok "dry run: 3 aws s3 --dryrun calls, no invalidation" || bad "dry run: rc=$rc calls=${calls[*]}"

# 6. Distribution without the routing function: deep links fail the smoke checks (exit 1).
FAKE_SPA_BROKEN=1 run "${base[@]}" --site https://www.example.com
[[ $rc -eq 1 ]] && grep -q '^FAIL /loans (SPA route) status' "$work/out" && ok "missing SPA routing: smoke check fails" || bad "missing SPA routing: rc=$rc"

# 7. First deployment (empty bucket, CloudFront answers 403): pre-check skipped with a warning,
#    the upload goes ahead, and the smoke checks (still against the empty fake) fail.
FAKE_EMPTY=1 run "${base[@]}" --site https://www.example.com
mapfile -t calls <"$AWS_LOG"
grep -q '^WARN https://www.example.com/ does not answer 200 yet' "$work/out" && [[ "${#calls[@]}" -eq 5 && $rc -eq 1 ]] \
  && ok "first deployment: CSP pre-check skipped, upload done, smoke checks still enforced" || bad "first deployment: rc=$rc calls=${#calls[@]}"

# 8. _headers uploaded and served (no routing function in front): the smoke check must catch it (it used to be a pipe into
#    grep -q, which could report "absent" when the file was served).
FAKE_SPA_BROKEN=1 FAKE_HEADERS_PUBLISHED=1 run "${base[@]}" --site https://www.example.com
[[ $rc -eq 1 ]] && grep -q '^FAIL /_headers file is not published' "$work/out" && ok "published _headers: smoke check fails" || bad "published _headers: rc=$rc"

echo
((fails == 0)) || { echo "RESULT: ${fails} check(s) FAILED"; exit 1; }
echo "RESULT: all deploy-frontend.sh checks passed"
