#!/usr/bin/env bash
# ONE-TIME bootstrap of a fresh Ubuntu Server 24.04 LTS EC2 instance for the API.
# Run as root from a copy of this repository's deploy/aws directory:
#   sudo deploy/aws/scripts/setup-server.sh <api-domain> <letsencrypt-contact-email>
# Idempotent: safe to run again. It does NOT create AWS resources, does NOT write secrets and
# does NOT start the API (that needs /etc/fa-api/secrets.env and a release: see README.md).
# Prerequisites: DNS A/AAAA record of <api-domain> already points at this instance's Elastic IP,
# and the security group allows TCP 80 and 443 (needed for the Let's Encrypt HTTP challenge).
# It also installs the reviewed Amazon RDS CA bundle (deploy/aws/rds) for DB_SSL_CA, after
# checking its SHA-256: the database connection verifies the RDS certificate against it.
set -euo pipefail
die() { echo "ERROR: $*" >&2; exit 2; }
[[ $EUID -eq 0 ]] || die "run with sudo"
domain="${1:-}"; email="${2:-}"
[[ "$domain" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || die "usage: setup-server.sh <api-domain> <email>"
[[ "$email" == *@*.* ]] || die "a contact e-mail for Let's Encrypt expiry notices is required"
here="$(cd "$(dirname "$0")/.." && pwd)"

echo "== packages"
export DEBIAN_FRONTEND=noninteractive
apt-get update -q
apt-get install -y -q ca-certificates curl gnupg jq nginx certbot rsyslog logrotate unattended-upgrades
dpkg-reconfigure -f noninteractive unattended-upgrades

echo "== Node.js 22 (NodeSource signed apt repository)"
# grep reads a here-string, not a pipe: with pipefail, grep -q exiting early could fail the check (SC2337).
if ! grep -q '^v22\.' <<<"$(node --version 2>/dev/null)"; then
  install -d -m 0755 /etc/apt/keyrings
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main" >/etc/apt/sources.list.d/nodesource.list
  apt-get update -q
  apt-get install -y -q nodejs
fi
grep -q '^v22\.' <<<"$(node --version)" || die "Node.js 22 not installed"
echo "node $(node --version), npm $(npm --version)"

echo "== users and directories"
id fa-api >/dev/null 2>&1 || useradd --system --no-create-home --home-dir /nonexistent --shell /usr/sbin/nologin fa-api
id fa-deploy >/dev/null 2>&1 || useradd --system --create-home --home-dir /var/lib/fa-deploy --shell /usr/sbin/nologin fa-deploy
install -d -o root -g root -m 0755 /opt/fa-api /opt/fa-api/releases /opt/fa-api/bin
install -d -o root -g root -m 0750 /etc/fa-api
install -d -o root -g root -m 0755 /var/www/certbot
install -d -o syslog -g adm -m 0750 /var/log/fa-api
for f in fa-api-run healthcheck.sh verify-production.sh; do install -o root -g root -m 0755 "$here/scripts/$f" /opt/fa-api/bin/; done
[[ -f /etc/fa-api/config.env ]] || install -o root -g root -m 0644 "$here/env/config.env.example" /etc/fa-api/config.env

echo "== Amazon RDS CA bundle (reviewed copy from the repository, checksum verified)"
(cd "$here/rds" && sha256sum -c --quiet global-bundle.pem.sha256) || die "deploy/aws/rds/global-bundle.pem does not match its checksum"
# Not under /etc/fa-api: that directory is 0750 root, and the app opens DB_SSL_CA as user
# fa-api. /opt/fa-api/ca is root-owned and world-readable (public certificates only).
install -d -o root -g root -m 0755 /opt/fa-api/ca
install -o root -g root -m 0644 "$here/rds/global-bundle.pem" /opt/fa-api/ca/rds-ca-bundle.pem

echo "== systemd unit (installed, enabled, not started)"
install -o root -g root -m 0644 "$here/systemd/fa-api.service" /etc/systemd/system/fa-api.service
systemctl daemon-reload
systemctl enable fa-api >/dev/null

echo "== logs: journald -> /var/log/fa-api/app.log (for the CloudWatch agent), rotated daily"
install -o root -g root -m 0644 "$here/logrotate/30-fa-api-rsyslog.conf" /etc/rsyslog.d/30-fa-api.conf
install -o root -g root -m 0644 "$here/logrotate/fa-api" /etc/logrotate.d/fa-api
systemctl restart rsyslog

echo "== nginx: default deny + HTTP-only site for the first certificate"
rm -f /etc/nginx/sites-enabled/default
install -o root -g root -m 0644 "$here/nginx/00-default-deny.conf" /etc/nginx/sites-available/00-default-deny
ln -sfn ../sites-available/00-default-deny /etc/nginx/sites-enabled/00-default-deny
sed "s/<api-domain>/${domain}/g" "$here/nginx/fa-api.conf" >/etc/nginx/sites-available/fa-api
if [[ ! -f "/etc/letsencrypt/live/${domain}/fullchain.pem" ]]; then
  cat >/etc/nginx/sites-available/fa-api-bootstrap <<NGINX
server {
    listen 80;
    listen [::]:80;
    server_name ${domain};
    location /.well-known/acme-challenge/ { root /var/www/certbot; }
    location / { return 503; }
}
NGINX
  ln -sfn ../sites-available/fa-api-bootstrap /etc/nginx/sites-enabled/fa-api
  nginx -t && systemctl reload nginx
  certbot certonly --webroot -w /var/www/certbot -d "$domain" --email "$email" --agree-tos --non-interactive --no-eff-email
  rm -f /etc/nginx/sites-available/fa-api-bootstrap
fi
ln -sfn ../sites-available/fa-api /etc/nginx/sites-enabled/fa-api
install -d -m 0755 /etc/letsencrypt/renewal-hooks/deploy
printf '#!/bin/sh\nnginx -t && systemctl reload nginx\n' >/etc/letsencrypt/renewal-hooks/deploy/reload-nginx
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/reload-nginx
nginx -t
systemctl reload nginx
certbot renew --dry-run

echo
echo "Server prepared. Next (see deploy/aws/README.md):"
echo "  1. edit /etc/fa-api/config.env (DB_HOST = the RDS endpoint name, CORS_PUBLIC_ORIGINS)"
echo "  2. create /etc/fa-api/secrets.env (render-secrets.sh or by hand, root 0600)"
echo "  3. check the database path: RDS security group allows 3306 from this instance's group"
echo "  4. deploy a release: deploy-release.sh <sha> <tarball> (a fresh database: GO_LIVE_PRODUCTION.md phase E)"
