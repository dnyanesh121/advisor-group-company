#!/usr/bin/env bash
# Refresh or check the reviewed copy of the Amazon RDS CA bundle in deploy/aws/rds/.
# Run on a developer machine, never on the server. The result is reviewed in a pull request:
# setup-server.sh installs only the committed copy, and only if its SHA-256 matches.
#   deploy/aws/scripts/update-rds-ca-bundle.sh --check   # validate the committed copy
#   deploy/aws/scripts/update-rds-ca-bundle.sh --fetch   # download, validate, replace, show changes
# Every certificate must be a self-signed Amazon RDS root CA that is valid now. AWS publishes no
# checksum for the bundle, so the checks below plus the review of the diff are the integrity check.
# Needs bash, curl, openssl and sha256sum.
set -euo pipefail
die() { echo "ERROR: $*" >&2; exit 2; }
URL="https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem"
dir="$(cd "$(dirname "$0")/../rds" && pwd)"
bundle="$dir/global-bundle.pem"

# Prints one line per certificate ("<sha256 fingerprint> <subject CN>") or fails.
validate() {
  local file="$1" work n total cert subject issuer
  work="$(mktemp -d)"
  # shellcheck disable=SC2064  # expand now: the directory name is fixed
  trap "rm -rf '$work'" RETURN
  awk -v d="$work" '/-----BEGIN CERTIFICATE-----/{n++} n{print > (d "/" n ".pem")} /-----END CERTIFICATE-----/{close(d "/" n ".pem")}' "$file"
  grep -q -- '-----BEGIN' <(grep -v -- 'CERTIFICATE-----' "$file") && die "$file holds something other than certificates"
  total="$(grep -c -- '-----BEGIN CERTIFICATE-----' "$file" || true)"
  [[ "$total" -gt 0 ]] || die "$file holds no certificate"
  for ((n = 1; n <= total; n++)); do
    cert="$work/$n.pem"
    subject="$(openssl x509 -in "$cert" -noout -subject -nameopt RFC2253)" || die "certificate $n does not parse"
    issuer="$(openssl x509 -in "$cert" -noout -issuer -nameopt RFC2253)"
    [[ "${subject#subject=}" == "${issuer#issuer=}" ]] || die "certificate $n is not self-signed: ${subject#subject=}"
    [[ "${subject#subject=}" == *"OU=Amazon RDS"* && "${subject#subject=}" == *'O=Amazon Web Services\, Inc.'* ]] ||
      die "certificate $n is not an Amazon RDS CA: ${subject#subject=}"
    grep -q 'CA:TRUE' <<<"$(openssl x509 -in "$cert" -noout -ext basicConstraints)" || die "certificate $n is not a CA"
    openssl verify -no-CApath -no-CAstore -CAfile "$cert" "$cert" >/dev/null 2>&1 || die "certificate $n: bad self-signature"
    openssl x509 -in "$cert" -noout -checkend 0 >/dev/null || die "certificate $n has expired"
    printf '%s %s\n' "$(openssl x509 -in "$cert" -noout -fingerprint -sha256 | cut -d= -f2)" \
      "$(sed -n 's/.*CN=\([^,]*\).*/\1/p' <<<"${subject#subject=}")"
  done
}

case "${1:-}" in
  --check)
    (cd "$dir" && sha256sum -c --quiet global-bundle.pem.sha256) || die "global-bundle.pem does not match global-bundle.pem.sha256"
    count="$(validate "$bundle" | wc -l)"
    echo "OK: $count Amazon RDS root CA certificates, sha256 $(cut -d' ' -f1 "$dir/global-bundle.pem.sha256")"
    ;;
  --fetch)
    tmp="$(mktemp)"
    trap 'rm -f "$tmp" "$tmp.old" "$tmp.new"' EXIT
    curl -fsS --proto '=https' --tlsv1.2 -o "$tmp" "$URL"
    validate "$tmp" | sort >"$tmp.new"
    validate "$bundle" | sort >"$tmp.old" 2>/dev/null || : >"$tmp.old"
    if cmp -s "$tmp" "$bundle"; then echo "unchanged"; exit 0; fi
    echo "Certificates removed (-) and added (+):"
    diff "$tmp.old" "$tmp.new" | grep '^[<>]' | sed 's/^</-/; s/^>/+/' || true
    install -m 0644 "$tmp" "$bundle"
    (cd "$dir" && sha256sum global-bundle.pem >global-bundle.pem.sha256)
    echo "Replaced $bundle ($(wc -l <"$tmp.new") certificates). Review the changes above in a pull request."
    ;;
  *) die "usage: update-rds-ca-bundle.sh --check|--fetch" ;;
esac
