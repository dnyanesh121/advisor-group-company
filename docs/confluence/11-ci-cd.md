# 11. CI/CD – GitHub Actions

| | |
|---|---|
| Documented commit | `3353a37` |
| Workflows | `.github/workflows/backend-mysql-ci.yml`, `frontend-ci.yml`, `secret-scan.yml`; added by the AWS-readiness work: `deploy-config-ci.yml`, `backend-release.yml` |
| Continuous deployment | **None.** No workflow deploys anything. Netlify builds the site itself; Render deploys the API through its own settings. On AWS, `backend-release` builds a verified release artifact and an operator deploys it with `deploy/aws/scripts/deploy-release.sh` (page 14) |

## 11.1 Pipeline overview

```mermaid
flowchart LR
    P[push / pull_request] --> B{Changed paths}
    B -->|backend-mysql/**<br/>Contactus.jsx<br/>workflow file| BE[backend-mysql-ci]
    B -->|frontend/**<br/>workflow file| FE[frontend-ci]
    P --> SS[secret-scan<br/>every push and PR]
    BE --> BE1[Disposable MySQL 8.0<br/>random masked password] --> BE2[npm ci] --> BE3[npm audit high] --> BE4[npm run test:ci<br/>coverage ≥ 80 %]
    FE --> FE1[npm ci] --> FE2[npm audit high] --> FE3[lint] --> FE4[test] --> FE5[build with Render URL] --> FE6[cmp dist/_headers public/_headers]
    SS --> SS1[gitleaks tree<br/>blocking]
    SS --> SS2[gitleaks history<br/>report only]
```

All workflows run with `permissions: contents: read`.

## 11.2 `backend-mysql-ci`

| Item | Value |
|---|---|
| Triggers | `push` and `pull_request` touching `backend-mysql/**`, `deploy/**` (added: the unit tests check the deployment files), `frontend/src/components/Contactus.jsx` (its business list must match the database) or the workflow file |
| Runner | `ubuntu-latest`, Node 22 with npm cache |
| Database | `mysql:8.0` started with `docker run` (not a `services:` container, so credentials never appear in logs). The user password is generated per run with `openssl rand` and masked; the root password is random inside the container; container output is discarded |
| Job environment | `NODE_ENV=test`, `LOG_LEVEL=silent`, `DB_HOST=127.0.0.1`, `DB_NAME=fa_test`, `DB_SSL=false`, `DB_ALLOW_PUBLIC_KEY_RETRIEVAL=true` |
| Steps | checkout → start MySQL and wait for healthy → setup-node → `npm ci` → `npm audit --omit=dev --audit-level=high` → `npm run test:ci` → remove the container (always) |
| Result on `3353a37` | Success: 592 tests, 100 % coverage, 0 high vulnerabilities |

## 11.3 `frontend-ci`

| Item | Value |
|---|---|
| Triggers | `push` and `pull_request` touching `frontend/**` or the workflow file |
| Steps | `npm ci` → `npm audit --omit=dev --audit-level=high` → `npm run lint` → `npm test` → `npm run build` with `VITE_API_URL=https://advisor-group-mysql-api.onrender.com` (public URL, not a secret) → `cmp dist/_headers public/_headers` |
| Purpose of the last step | Proves that, while the API is on Render, the build-time CSP plugin does not change the headers file |
| Result on `3353a37` | Success: 30 tests, lint 0 errors / 7 warnings, build OK |

> **When the API moves to AWS**, the `cmp` step will fail by design, because the build adds the new origin. At that point, update `connect-src` in `public/_headers` and the build URL in this workflow in the same change (page 15).

## 11.4 `secret-scan`

| Job | Command | Blocking |
|---|---|---|
| gitleaks (current tree) | `gitleaks dir . --redact --no-banner --exit-code 1` | **Yes** |
| gitleaks (full history) | `gitleaks git . --redact --no-banner --exit-code 0` | No: report only "until P5", because a legacy `backend/.env` with an old MongoDB credential is in history (item I4) |

gitleaks version 8.21.2; findings are redacted in the log.

## 11.4a `deploy-config-ci` (new)

| Item | Value |
|---|---|
| Triggers | `push` and `pull_request` touching `deploy/**` or the workflow file |
| Jobs | shellcheck (`-S warning`) on `deploy/aws/scripts`; `nginx -t` on both site files inside `ubuntu:24.04` with a throwaway self-signed certificate (IPv6 listeners removed, as runners have no IPv6); `systemd-analyze verify` on a copy of the unit |
| Permissions | `contents: read` |

## 11.4b `backend-release` (new, manual)

| Item | Value |
|---|---|
| Trigger | `workflow_dispatch`, input `ref` = a full 40-character commit SHA |
| Gate | Refuses unless `backend-mysql-ci` **and** `secret-scan` succeeded for exactly that SHA (`gh run list`) |
| Output | `fa-api-<sha>.tar.gz` (`git archive` of `backend-mysql/`, so no ignored or untracked files such as `.env`) + `.sha256`; checks `src/server.js` is present and no `.env` is included; artifact kept 30 days |
| Permissions | `contents: read`, `actions: read`. It has no AWS access and **does not deploy** |

## 11.5 Branch and release process (current practice)

| Item | State |
|---|---|
| Working branch | `fix/app-level-blockers` (commit `3353a37`, parent `35035b4` = `main`) |
| Merge to `main` | **Pending owner approval** |
| Branch protection / required checks on `main` | **Not verified / not configured from the repository** (item I8) |
| Deployment | Manual or platform-driven (Netlify, Render). AWS deployment is not started |

Recommended (not yet in place):

1. Protect `main`: require pull requests and the `backend-mysql-ci`, `frontend-ci` and `secret-scan` checks.
2. Make the history scan blocking once the old credential is confirmed revoked (I4).
3. If automated AWS deployment is wanted later: GitHub OIDC → an IAM role allowed only `ssm:SendCommand` on the instance → SSM Run Command executing `deploy-release.sh`, in a GitHub `production` environment with required reviewers. Outlined in page 14; not implemented (needs AWS resources and decision AWS-6).
4. Note: gitleaks' default rules do **not** flag the old `backend/.env` (`MONGO_URI`) that is still in Git history (commit `dc42461`); a clean history scan therefore does not close item S1/I4.
