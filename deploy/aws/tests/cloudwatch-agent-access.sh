#!/usr/bin/env bash
# shellcheck disable=SC2016 # the quoted commands run inside the container, not here
# Reproducible test of scripts/setup-cloudwatch-agent.sh on Ubuntu 24.04 (the target OS) in a
# throw-away Docker container with systemd. Uses the real, signature-checked AWS agent package,
# this repository's rsyslog, logrotate and nginx files, and no AWS account or credentials.
# Off EC2 the agent runs in onPremise mode with the repository's agent config minus its
# "metrics" block (those metrics need the EC2 metadata service); run_as_user and the log files
# are unchanged. It ships nothing.
#   deploy/aws/tests/cloudwatch-agent-access.sh       (from the repository root; needs Docker)
# FA_TEST_EXTRA_CA=<pem file> adds a CA to the container's trust store, only for networks that
# inspect TLS (a corporate proxy). Never needed on GitHub Actions or on the server.
# It checks that:
#   1. the CloudWatch agent's user cannot read the logs without the fix (the defect);
#   2. setup-cloudwatch-agent.sh installs, configures, restarts and passes its own check;
#   3. access survives log rotation (nginx and app.log recreated as *:adm 0640);
#   4. --check fails when the user is not in adm, or when the agent was not restarted after the
#      group change.
set -euo pipefail
repo="$(cd "$(dirname "$0")/../../.." && pwd)"
name="fa-cwagent-test-$$"
fail() { echo "TEST FAILED: $*" >&2; exit 1; }
cleanup() { docker rm -f "$name" >/dev/null 2>&1 || true; }
trap cleanup EXIT

extra_ca=()
if [[ -n "${FA_TEST_EXTRA_CA:-}" ]]; then extra_ca=(-v "${FA_TEST_EXTRA_CA}:/extra-ca.crt:ro"); fi
docker run -d --name "$name" --privileged --cgroupns=host -v /sys/fs/cgroup:/sys/fs/cgroup:rw \
  --tmpfs /run --tmpfs /run/lock -v "$repo/deploy/aws:/d:ro" "${extra_ca[@]}" ubuntu:24.04 bash -c '
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq >/dev/null
    apt-get install -y -qq systemd systemd-sysv dbus >/dev/null 2>&1
    exec /lib/systemd/systemd' >/dev/null
run_in() { docker exec "$name" bash -euo pipefail -c "$1"; }
for _ in $(seq 1 120); do
  state="$(docker exec "$name" systemctl is-system-running 2>/dev/null || true)"
  [[ "$state" == running || "$state" == degraded ]] && break
  sleep 2
done
[[ "$state" == running || "$state" == degraded ]] || fail "systemd did not start in the container"

echo "== prepare the server as setup-server.sh does (log-related parts)"
run_in '
  export DEBIAN_FRONTEND=noninteractive
  apt-get install -y -qq ca-certificates curl gnupg jq nginx rsyslog logrotate openssl >/dev/null 2>&1
  if [[ -f /extra-ca.crt ]]; then
    cp /extra-ca.crt /usr/local/share/ca-certificates/fa-test-extra.crt && update-ca-certificates >/dev/null 2>&1
  fi
  install -d -o syslog -g adm -m 0750 /var/log/fa-api
  install -o root -g root -m 0644 /d/logrotate/30-fa-api-rsyslog.conf /etc/rsyslog.d/30-fa-api.conf
  install -o root -g root -m 0644 /d/logrotate/fa-api /etc/logrotate.d/fa-api
  systemctl restart rsyslog
  mkdir -p /etc/letsencrypt/live/api.example.com /var/www/certbot
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=api.example.com \
    -keyout /etc/letsencrypt/live/api.example.com/privkey.pem \
    -out /etc/letsencrypt/live/api.example.com/fullchain.pem 2>/dev/null
  : > /etc/nginx/sites-enabled/default
  grep -v "listen \[::\]" /d/nginx/00-default-deny.conf > /etc/nginx/sites-enabled/00-default-deny
  sed "s/<api-domain>/api.example.com/g" /d/nginx/fa-api.conf | grep -v "listen \[::\]" > /etc/nginx/sites-enabled/fa-api
  nginx -t 2>/dev/null && systemctl restart nginx
  # The API logs through journald; this is its first line (creates app.log via rsyslog).
  logger -t fa-api "{\"level\":30,\"msg\":\"server started\"}"
  for _ in $(seq 1 20); do [[ -s /var/log/fa-api/app.log ]] && break; sleep 0.5; done
  [[ -s /var/log/fa-api/app.log ]]
  # Traffic for both nginx logs: no API listens on 5000, so nginx answers 502 and logs the error.
  curl -sk -o /dev/null --resolve api.example.com:443:127.0.0.1 https://api.example.com/health
  # Until the first rotation nginx'"'"'s own files are root:root 0644 (readable by anyone), so the
  # defect shows only from the next day. Rotate once to reach the steady state (*:adm 0640).
  logrotate -f /etc/logrotate.d/nginx /etc/logrotate.d/fa-api
  logger -t fa-api "{\"level\":30,\"msg\":\"after rotation\"}"
  sleep 1
  ls -l /var/log/fa-api/app.log /var/log/nginx/fa-api.access.log /var/log/nginx/fa-api.error.log'

echo "== 1. the defect: the AWS package alone leaves cwagent unable to read the logs"
out="$(run_in 'curl -fsSL -o /tmp/a.deb https://amazoncloudwatch-agent.s3.amazonaws.com/ubuntu/$(dpkg --print-architecture)/latest/amazon-cloudwatch-agent.deb
  dpkg -i /tmp/a.deb >/dev/null && rm -f /tmp/a.deb && id cwagent
  for f in /var/log/fa-api/app.log /var/log/nginx/fa-api.access.log /var/log/nginx/fa-api.error.log; do
    runuser -u cwagent -- head -c 1 "$f" >/dev/null 2>&1 && echo "readable $f" || echo "unreadable $f"
  done')"
echo "$out"
[[ "$(grep -c '^unreadable' <<<"$out")" -eq 3 ]] || fail "expected the three logs to be unreadable before the fix"
# Remove it again so step 2 exercises the script's own download and signature check.
run_in 'dpkg --purge amazon-cloudwatch-agent >/dev/null 2>&1'

echo "== 2. setup-cloudwatch-agent.sh (install, verify signature, adm, configure, restart, check)"
# Test-only: a region for the agent outside EC2 (the service re-reads it at every start).
run_in 'jq "del(.metrics)" /d/cloudwatch/amazon-cloudwatch-agent.json > /root/cw-test.json
  mkdir -p /etc/systemd/system/amazon-cloudwatch-agent.service.d
  printf "[Service]\nEnvironment=AWS_REGION=eu-west-1\n" > /etc/systemd/system/amazon-cloudwatch-agent.service.d/test-region.conf
  systemctl daemon-reload'
setup='AWS_REGION=eu-west-1 FA_CWAGENT_MODE=onPremise FA_CWAGENT_CONFIG=/root/cw-test.json /d/scripts/setup-cloudwatch-agent.sh'
check='FA_CWAGENT_CONFIG=/root/cw-test.json /d/scripts/setup-cloudwatch-agent.sh --check'
run_in "$setup" || fail "setup-cloudwatch-agent.sh did not pass"
echo "== 2b. the running agent has actually opened the three log files"
opened="$(run_in 'sleep 15; pid=$(systemctl show -p MainPID --value amazon-cloudwatch-agent)
  for f in /var/log/fa-api/app.log /var/log/nginx/fa-api.access.log /var/log/nginx/fa-api.error.log; do
    if [[ "$(readlink /proc/$pid/fd/* 2>/dev/null)" == *"$f"* ]]; then echo "open $f"; else echo "not-open $f"; fi
  done')"
echo "$opened"
[[ "$(grep -c '^open' <<<"$opened")" -eq 3 ]] || fail "the agent did not open all three log files"

echo "== 3. access survives another rotation"
run_in 'curl -sk -o /dev/null --resolve api.example.com:443:127.0.0.1 https://api.example.com/health
  logrotate -f /etc/logrotate.d/nginx /etc/logrotate.d/fa-api
  logger -t fa-api "{\"level\":30,\"msg\":\"rotated\"}"; sleep 1'
run_in "$check" || fail "--check failed after rotation"

echo "== 4a. --check fails when cwagent is not in adm"
run_in 'gpasswd -d cwagent adm >/dev/null; systemctl restart amazon-cloudwatch-agent; sleep 5'
if run_in "$check"; then fail "--check passed without the adm membership"; fi
echo "== 4b. --check fails when the agent was not restarted after the group change"
run_in 'usermod -aG adm cwagent'
if run_in "$check"; then fail "--check passed although the running agent lacks group adm"; fi
echo "== 4c. re-running the script repairs it (idempotent: the package is not downloaded again)"
run_in "$setup" || fail "re-run did not repair"

echo "ALL CLOUDWATCH AGENT ACCESS TESTS PASSED"
