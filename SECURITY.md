# Security policy

## Reporting a vulnerability

Please report security problems **privately**, never in a public issue, pull request or
discussion.

- Use GitHub's private vulnerability reporting: the repository's **Security** tab →
  **Report a vulnerability**. (The repository owner must have enabled it under
  Settings → Code security → Private vulnerability reporting.)
- If that button is not available, open a public issue titled only "Security contact request",
  with **no details**, and the maintainer will reply with a private channel.

Include what is affected (URL, endpoint or file), how to reproduce it, and the impact you expect.
Do not include real personal data from enquiries in a report.

## Scope

In scope: this repository (`backend-mysql/`, `frontend/`, `deploy/`, `.github/`) and the services
built from it: the enquiry API and the company website.

Testing rules:

- Do not test against the live website or API without written permission from the owner. Use a
  local copy (`backend-mysql/docs/LOCAL_DEVELOPMENT.md`) instead.
- No denial-of-service, load testing, social engineering, or access to other people's data.
- Do not submit enquiries containing real people's details.

`deploy/aws/tests/staging-security-probe.sh` is a readiness probe for a new deployment that the
operator runs on their own infrastructure; it is not an invitation to probe production.

## Supported versions

Only the `main` branch is maintained. Fixes are made there and deployed from there.

## How security is handled in this repository

- Secrets are never committed. The `secret-scan` workflow (gitleaks) blocks any finding in the
  working tree; GitHub secret scanning and push protection are enabled.
- Dependencies: `npm audit` gates in CI (high for production dependencies, critical for all) and
  weekly Dependabot pull requests (`.github/dependabot.yml`). GitHub Actions are pinned to commit
  SHAs.
- The application's security controls and known gaps are documented in
  `docs/confluence/09-security.md` and `docs/confluence/16-known-issues-pending-decisions.md`.
