#!/usr/bin/env bash
# Required-check gate (.github/workflows/ci-gate.yml).
#
# backend-mysql-ci, frontend-ci and deploy-config-ci only run when their paths change, so they
# cannot be "required status checks" themselves: a pull request that does not touch their paths
# would wait for them forever. This gate always runs. It waits until every OTHER workflow run for
# the same commit and event has finished, and passes only if all of them succeeded. A workflow
# that was not triggered (path filter) has no run and is therefore not waited for.
#
# secret-scan has no path filter and runs for every push and pull request, so the gate waits until
# it has appeared: the gate cannot pass before the other runs of this commit have been created.
#
# Environment: REPO (owner/name), SHA (40 hex), EVENT (push | pull_request), and optionally
# SELF (this workflow's name, default ci-gate), ALWAYS (default secret-scan), TIMEOUT_S (3600),
# POLL_S (20). Needs `gh` with a token that can read Actions runs. Exit 0 pass, 1 fail, 2 usage.
set -euo pipefail

: "${REPO:?}" "${SHA:?}" "${EVENT:?}"
SELF="${SELF:-ci-gate}"
ALWAYS="${ALWAYS:-secret-scan}"
TIMEOUT_S="${TIMEOUT_S:-3600}"
POLL_S="${POLL_S:-20}"
[[ "$SHA" =~ ^[0-9a-f]{40}$ ]] || { echo "SHA must be a full commit SHA" >&2; exit 2; }
[[ "$EVENT" =~ ^(push|pull_request)$ ]] || { echo "EVENT must be push or pull_request" >&2; exit 2; }

# Latest run per workflow name (highest id), as "name<TAB>status<TAB>conclusion<TAB>url".
latest_runs() {
  gh api "repos/${REPO}/actions/runs?head_sha=${SHA}&event=${EVENT}&per_page=100" \
    --jq '.workflow_runs[] | [.id, .name, .status, (.conclusion // ""), .html_url] | @tsv' |
    sort -t $'\t' -k1,1n |
    awk -F '\t' -v self="$SELF" '$2 != self { last[$2] = $2 "\t" $3 "\t" $4 "\t" $5 } END { for (n in last) print last[n] }' |
    sort
}

deadline=$((SECONDS + TIMEOUT_S))
while :; do
  runs="$(latest_runs)"
  pending="$(awk -F '\t' '$2 != "completed"' <<<"$runs")"
  if grep -q "^${ALWAYS}"$'\t' <<<"$runs" && [[ -z "$pending" ]]; then break; fi
  if ((SECONDS >= deadline)); then
    echo "::error::timed out after ${TIMEOUT_S}s waiting for: $(cut -f1 <<<"${pending:-$ALWAYS (not started)}" | paste -sd, -)"
    exit 1
  fi
  echo "waiting for: $(cut -f1 <<<"${pending:-$ALWAYS (not started)}" | paste -sd, -)"
  sleep "$POLL_S"
done

fails=0
while IFS=$'\t' read -r name status conclusion url; do
  case "$conclusion" in
    success | skipped | neutral) echo "PASS  ${name}: ${conclusion}" ;;
    *) echo "::error::${name}: ${conclusion:-$status} (${url})"; fails=$((fails + 1)) ;;
  esac
done <<<"$runs"
((fails == 0)) || { echo "RESULT: ${fails} workflow(s) did not succeed"; exit 1; }
echo "RESULT: every workflow run for ${SHA:0:7} (${EVENT}) succeeded"
