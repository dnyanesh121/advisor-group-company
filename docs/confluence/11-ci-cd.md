# 11. CI/CD – GitHub Actions

| | |
|---|---|
| Documented commit | `3353a37`; §11.0 and §11.5 updated for `main` at `45548bb` plus the repository-readiness change (2026-12-19) |
| Workflows | `.github/workflows/backend-mysql-ci.yml`, `frontend-ci.yml`, `secret-scan.yml`; added by the AWS-readiness work: `deploy-config-ci.yml`, `backend-release.yml`, `frontend-deploy.yml`; added by the repository-readiness change: `ci-gate.yml` |
| Continuous deployment | **None.** No workflow deploys anything. Netlify builds the site itself; Render deploys the API through its own settings. On AWS, `backend-release` builds a verified release artifact and an operator deploys it with `deploy/aws/scripts/deploy-release.sh` (page 14) |

## 11.0 Changes since `3353a37` (summary)

Sections 11.1–11.4b describe the pipeline as first documented; these changes apply on top:

| Change | Where |
|---|---|
| `backend-mysql-ci` runs the tests twice, on MySQL `8.0` and `8.4` (matrix), and additionally fails on any **critical** `npm audit` finding in all dependencies (high level still checked for production dependencies) | `backend-mysql-ci.yml` |
| `frontend-ci` also runs for changes to `deploy/aws/frontend/**`, `deploy/aws/iam/**`, `deploy-frontend.sh` and `frontend-deploy.yml`; lint now has 0 warnings; it builds the site a second time with `VITE_SITE_ORIGIN=https://www.example.com` (AWS-style) and checks `robots.txt` / `sitemap.xml`, and checks that the Netlify build leaves them identical to `public/`; critical audit of all dependencies | `frontend-ci.yml` |
| `deploy-config-ci` has a second job, `cloudwatch-agent`, testing the CloudWatch agent setup script | `deploy-config-ci.yml` |
| `frontend-deploy` (manual, `production` environment, GitHub OIDC, no stored AWS keys): builds a verified commit and uploads it to S3 + CloudFront with `deploy-frontend.sh`. **Never run**; its variables do not exist yet (page 13 §13.3) | `frontend-deploy.yml` |
| Every third-party action is pinned to a full commit SHA (version in a comment); checkouts use `persist-credentials: false`; the gitleaks download is checked against a SHA-256 checksum | all workflows |
| **`ci-gate`** (new, every push to `main` and every pull request, never path-filtered): job `required checks passed` waits until every other workflow run for the same commit and event has finished (at least `secret-scan`, which always runs), then fails if any of them failed or was cancelled. Path-filtered workflows that did not run are not required. Its own script is tested first with fixed `gh` replies (`.github/scripts/test-ci-gate.sh`). After re-running a failed workflow, re-run `ci-gate` too | `ci-gate.yml`, `.github/scripts/ci-gate.sh` |
| **Dependabot** version updates (weekly; GitHub Actions grouped, npm minor/patch grouped, at most 5 open pull requests each) for the actions and both npm projects. Dependabot keeps the SHA pins and their version comments up to date. Nothing is merged automatically; every update goes through the same CI | `.github/dependabot.yml` |
| `CODEOWNERS` names the repository owner for everything, with `.github/`, `deploy/`, backend `src/` and migrations, and the frontend build configuration listed explicitly. Enforced only if branch protection requires Code Owner review | `.github/CODEOWNERS` |

Latest result on `main` (`c72d012`, 2026-12-19): backend 662/662 on MySQL 8.0 and on 8.4 (100 % coverage), frontend 71/71, every workflow green. Actions were updated by Dependabot (PR #16) to checkout v7.0.1, setup-node v7.2.0, upload-artifact v7.0.2 and configure-aws-credentials v6.3.3, still pinned to commit SHAs.

Why a gate: a path-filtered workflow that does not run produces no check, and a required check that never appears blocks a pull request forever. So the path-filtered workflows cannot themselves be required checks; `required checks passed` can, because it always runs.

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
| Working branch | Short-lived feature branches merged by pull request (`fix/app-level-blockers` was merged; `main` is at `45548bb` on 2026-12-19) |
| Merge to `main` | By the owner, after CI passes |
| Branch protection / required checks on `main` | **Enabled:** required checks `required checks passed` and `gitleaks (current tree, blocking)`; no required reviews (checked 2026-12-22; item I8) |
| Deployment | Manual or platform-driven (Netlify, Render). AWS deployment is not started |

Recommended (not yet in place):

1. Protect `main`: require pull requests and the status checks **`required checks passed`** (`ci-gate`) and **`gitleaks (current tree, blocking)`**. Do not require the path-filtered `backend-mysql-ci`, `frontend-ci` or `deploy-config-ci` checks directly (see §11.0). Optionally require Code Owner review.
2. Make the history scan blocking once the old credential is confirmed revoked (I4).
3. If automated AWS deployment is wanted later: GitHub OIDC → an IAM role allowed only `ssm:SendCommand` on the instance → SSM Run Command executing `deploy-release.sh`, in a GitHub `production` environment with required reviewers. Outlined in page 14; not implemented (needs AWS resources and decision AWS-6).
4. Note: gitleaks' default rules do **not** flag the old `backend/.env` (`MONGO_URI`) that is still in Git history (commit `dc42461`); a clean history scan therefore does not close item S1/I4.
