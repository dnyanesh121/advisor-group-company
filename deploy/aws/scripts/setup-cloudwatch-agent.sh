#!/usr/bin/env bash
# Install (if needed) and configure the Amazon CloudWatch agent, give its user read access to
# the log files it ships, restart it and verify that access. Run as root from a copy of this
# repository's deploy/aws directory, after setup-server.sh and after the API has started (the
# API's first log line creates /var/log/fa-api/app.log):
#   sudo deploy/aws/scripts/setup-cloudwatch-agent.sh           # install, configure, restart, verify
#   sudo deploy/aws/scripts/setup-cloudwatch-agent.sh --check   # verify only; changes nothing
# Exit codes: 0 all checks passed; 1 a check failed; 2 usage/precondition.
#
# Why the group change: the agent runs as "cwagent" (cloudwatch/amazon-cloudwatch-agent.json),
# which the AWS package creates in its own group only. /var/log/fa-api (syslog:adm 0750) and the
# nginx logs (www-data:adm 0640 once logrotate has recreated them) are readable by group adm
# only, so without adm the agent ships nothing and the log-based alarms never fire.
# adm is Ubuntu's read-only log group; it gives no write access and no other privilege.
set -euo pipefail
die() { echo "ERROR: $*" >&2; exit "${2:-2}"; }
[[ $EUID -eq 0 ]] || die "run with sudo"
action="${1:-}"
[[ -z "$action" || "$action" == --check ]] || die "usage: setup-cloudwatch-agent.sh [--check]"
here="$(cd "$(dirname "$0")/.." && pwd)"
# FA_CWAGENT_CONFIG and FA_CWAGENT_MODE exist for the container test (deploy/aws/tests/) only,
# which runs off EC2. On the instance leave both unset.
config="${FA_CWAGENT_CONFIG:-$here/cloudwatch/amazon-cloudwatch-agent.json}"
[[ -f "$config" ]] || die "missing $config"
command -v jq >/dev/null || die "jq is missing (setup-server.sh installs it)"

CTL=/opt/aws/amazon-cloudwatch-agent/bin/amazon-cloudwatch-agent-ctl
SERVICE=amazon-cloudwatch-agent
# Signing key AWS publishes for the agent packages ("Verify the signature of the CloudWatch
# agent package" in the AWS documentation). The package is installed only if it is signed by it.
KEY_FPR=937616F3450B7D806CBD9725D58167303B789C72 # gitleaks:allow (public key fingerprint, not a secret)
DOWNLOAD=https://amazoncloudwatch-agent.s3.amazonaws.com
mode="${FA_CWAGENT_MODE:-ec2}"
[[ "$mode" == ec2 || "$mode" == onPremise ]] || die "FA_CWAGENT_MODE must be ec2 or onPremise"

agent_user="$(jq -r '.agent.run_as_user // empty' "$config")"
[[ -n "$agent_user" ]] || die "agent.run_as_user is not set in $config"
mapfile -t log_files < <(jq -r '.logs.logs_collected.files.collect_list[].file_path' "$config")
[[ ${#log_files[@]} -gt 0 ]] || die "no log files in $config"

install_agent() {
  # grep reads here-strings, not pipes: with pipefail, grep -q exiting early could fail a check (SC2337).
  if grep -q 'install ok installed' <<<"$(dpkg-query -W -f='${Status}' amazon-cloudwatch-agent 2>/dev/null || true)"; then
    echo "agent already installed: $(dpkg-query -W -f='${Version}' amazon-cloudwatch-agent)"
    return
  fi
  local arch tmp
  arch="$(dpkg --print-architecture)"
  [[ "$arch" == amd64 || "$arch" == arm64 ]] || die "unsupported architecture: $arch"
  tmp="$(mktemp -d)"
  # shellcheck disable=SC2064 # expand $tmp now: it is local to this function
  trap "rm -rf '$tmp'" EXIT
  curl -fsSL --proto '=https' -o "$tmp/agent.deb" "$DOWNLOAD/ubuntu/$arch/latest/amazon-cloudwatch-agent.deb"
  curl -fsSL --proto '=https' -o "$tmp/agent.deb.sig" "$DOWNLOAD/ubuntu/$arch/latest/amazon-cloudwatch-agent.deb.sig"
  curl -fsSL --proto '=https' -o "$tmp/agent.gpg" "$DOWNLOAD/assets/amazon-cloudwatch-agent.gpg"
  install -d -m 0700 "$tmp/gnupg"
  GNUPGHOME="$tmp/gnupg" gpg --batch --quiet --import "$tmp/agent.gpg" 2>/dev/null
  # Accept only a valid signature whose (primary) key is the pinned one.
  GNUPGHOME="$tmp/gnupg" gpg --batch --status-fd 1 --verify "$tmp/agent.deb.sig" "$tmp/agent.deb" 2>/dev/null >"$tmp/status" || true
  grep -Eq "^\[GNUPG:\] VALIDSIG .*${KEY_FPR}\$" "$tmp/status" ||
    die "signature check of the CloudWatch agent package failed; nothing installed" 1
  echo "package signature OK (key ${KEY_FPR})"
  dpkg -i "$tmp/agent.deb" >/dev/null
  echo "installed amazon-cloudwatch-agent $(dpkg-query -W -f='${Version}' amazon-cloudwatch-agent)"
  rm -rf "$tmp"
  trap - EXIT
}

configure_agent() {
  id "$agent_user" >/dev/null 2>&1 || die "user $agent_user does not exist (is the agent installed?)"
  usermod -aG adm "$agent_user"
  echo "$agent_user is in group adm"
  "$CTL" -a fetch-config -m "$mode" -s -c "file:$config" >/dev/null
  # Restart explicitly: a process keeps the groups it started with, so only a new agent process
  # can read the logs.
  systemctl restart "$SERVICE"
  for _ in $(seq 1 15); do
    systemctl is-active --quiet "$SERVICE" && break
    sleep 1
  done
  echo "agent configured from $config and restarted"
}

# The agent drops privileges in steps (user, then groups), so a process can show $agent_user
# for a moment before its supplementary groups are set. Re-read the main process (it can also
# still be replaced) for up to ADM_WAIT_S seconds before deciding; a process that really started
# without adm never gains it, so a real fault still fails. Sets $pid to the process checked last.
wait_for_adm_group() {
  local gid="$1" i
  for ((i = 0; i <= ${ADM_WAIT_S:-10}; i++)); do
    pid="$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] &&
       grep -qx "$gid" <<<"$(awk '/^Groups:/ { for (i = 2; i <= NF; i++) print $i }' "/proc/$pid/status" 2>/dev/null)"; then
      return 0
    fi
    sleep 1
  done
  return 1
}

check() {
  local failed=0 adm_gid pid f ok
  adm_gid="$(getent group adm | cut -d: -f3)"
  if grep -qx adm <<<"$(id -nG "$agent_user" | tr ' ' '\n')"; then
    echo "PASS  $agent_user is a member of group adm"
  else
    echo "FAIL  $agent_user is not a member of group adm"; failed=1
  fi
  # Right after a (re)start the main process is still the root wrapper that translates the
  # configuration; it becomes the agent (as $agent_user) a few seconds later. Wait up to 30 s.
  ok=0
  for _ in $(seq 1 30); do
    pid="$(systemctl show -p MainPID --value "$SERVICE" 2>/dev/null || true)"
    if [[ "$pid" =~ ^[1-9][0-9]*$ ]] && systemctl is-active --quiet "$SERVICE" &&
       [[ "$(stat -c %U "/proc/$pid" 2>/dev/null)" == "$agent_user" ]]; then
      ok=1
      break
    fi
    sleep 1
  done
  if [[ $ok -eq 0 ]]; then
    echo "FAIL  $SERVICE is not running as $agent_user (systemctl status $SERVICE)"; failed=1
  elif wait_for_adm_group "$adm_gid"; then
    echo "PASS  running agent (pid $pid) runs as $agent_user with group adm"
  else
    echo "FAIL  running agent (pid $pid) started without group adm: restart it (systemctl restart $SERVICE)"; failed=1
  fi
  for f in "${log_files[@]}"; do
    if [[ ! -e "$f" ]]; then
      echo "FAIL  $f does not exist yet (start the API / nginx first, then re-run --check)"; failed=1
    elif runuser -u "$agent_user" -- head -c 1 "$f" >/dev/null 2>&1; then
      echo "PASS  $agent_user can read $f"
    else
      echo "FAIL  $agent_user cannot read $f"; failed=1
    fi
  done
  return "$failed"
}

if [[ -z "$action" ]]; then
  install_agent
  configure_agent
fi
if check; then
  echo "RESULT: the CloudWatch agent can read every log file it ships"
else
  echo "RESULT: CloudWatch log access is NOT working (see FAIL lines)" >&2
  exit 1
fi
