#!/usr/bin/env bash
# Tests ci-gate.sh with a stub `gh` that replays recorded API answers (no network, no token).
#   .github/scripts/test-ci-gate.sh
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"
# Stub: each call prints the next fixture line group (FIXTURE_<n>), the last one repeats. It
# applies the gate's --jq filter shape itself: fixtures are already "id name status conclusion url".
cat >"$work/bin/gh" <<'STUB'
#!/usr/bin/env bash
n="$(cat "$GH_COUNT" 2>/dev/null || echo 0)"; n=$((n + 1)); echo "$n" >"$GH_COUNT"
f="$GH_FIXTURES.$n"; [[ -f "$f" ]] || f="$(ls "$GH_FIXTURES".* | sort -t. -k2,2n | tail -n 1)"
cat "$f"
STUB
chmod +x "$work/bin/gh"
export PATH="$work/bin:$PATH" REPO=o/r SHA=0123456789abcdef0123456789abcdef01234567 EVENT=pull_request POLL_S=0 TIMEOUT_S=5
fails=0
ok() { echo "PASS $1"; }
bad() { echo "FAIL $1"; fails=$((fails + 1)); }
row() { printf '%s\t%s\t%s\t%s\thttps://example.invalid/%s\n' "$1" "$2" "$3" "$4" "$1"; }
scenario() { # name expected_exit fixture...
  local name="$1" want="$2" i=0; shift 2
  rm -f "$work"/fx.* "$work/count"
  for fx in "$@"; do i=$((i + 1)); printf '%s' "$fx" >"$work/fx.$i"; done
  set +e
  GH_FIXTURES="$work/fx" GH_COUNT="$work/count" "$here/ci-gate.sh" >"$work/out" 2>&1
  local rc=$?
  set -e
  if [[ $rc -eq $want ]]; then ok "$name (exit $rc)"; else bad "$name (exit $rc, want $want)"; cat "$work/out"; fi
}

all_ok="$(row 1 secret-scan completed success; row 2 backend-mysql-ci completed success; row 3 ci-gate in_progress '')"
scenario "all finished and green" 0 "$all_ok"
scenario "only secret-scan ran (path filters skipped the rest)" 0 "$(row 1 secret-scan completed success; row 9 ci-gate in_progress '')"
scenario "waits for a running workflow, then passes" 0 \
  "$(row 1 secret-scan completed success; row 2 frontend-ci in_progress '')" "$(row 1 secret-scan completed success; row 2 frontend-ci completed success)"
scenario "waits until secret-scan has appeared" 0 "" "$(row 1 secret-scan queued '')" "$(row 1 secret-scan completed success)"
scenario "a failed workflow fails the gate" 1 "$(row 1 secret-scan completed success; row 2 deploy-config-ci completed failure)"
scenario "a cancelled workflow fails the gate" 1 "$(row 1 secret-scan completed success; row 2 backend-mysql-ci completed cancelled)"
scenario "a re-run that passed replaces the failed run" 0 \
  "$(row 2 backend-mysql-ci completed failure; row 5 backend-mysql-ci completed success; row 1 secret-scan completed success)"
scenario "the newest run counts even if it failed" 1 \
  "$(row 2 backend-mysql-ci completed success; row 5 backend-mysql-ci completed failure; row 1 secret-scan completed success)"
scenario "never finishing: timeout fails" 1 "$(row 1 secret-scan completed success; row 2 frontend-ci in_progress '')"
scenario "no secret-scan at all: timeout fails" 1 "$(row 2 frontend-ci completed success)"
scenario "the gate's own run is ignored" 0 "$(row 1 secret-scan completed success; row 7 ci-gate completed failure)"
SHA=abc scenario "invalid SHA refused" 2 "$all_ok"
EVENT=workflow_dispatch scenario "other events refused" 2 "$all_ok"

echo
((fails == 0)) || { echo "RESULT: ${fails} ci-gate test(s) FAILED"; exit 1; }
echo "RESULT: all ci-gate tests passed"
