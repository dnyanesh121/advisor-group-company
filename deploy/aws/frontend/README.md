# deploy/aws/frontend — website on S3 + CloudFront

The React/Vite website (`frontend/`) is served from a private S3 bucket through one CloudFront
distribution. It is published by `.github/workflows/frontend-deploy.yml`, which uses GitHub OIDC
(no stored AWS keys) and needs approval in the GitHub `production` environment.

**Nothing here creates AWS resources.** The files are templates with `<placeholders>`. The steps
below are for the operator, once the AWS account, region and site domain are decided (AWS-0,
AWS-1, E4/FE-1). Until then Netlify keeps serving the site unchanged.

## Files

| Path | Used for |
|---|---|
| `spa-routing.js` | CloudFront Function (cloudfront-js-2.0, viewer-request). It does what Netlify's `/* /index.html 200` does: a path whose last segment has no `.` is answered with `/index.html` and status 200. A file path is served as is, so a missing file stays a 403 and never becomes HTML. |
| `response-headers-policy.example.json` | Response headers policy, generated from `frontend/public/_headers` with an example API origin. **Generate the real one from the production build** (below); do not edit it by hand. |
| `origin-access-control.json` | Origin access control (SigV4): CloudFront reads the bucket and the bucket is never public |
| `distribution-config.json` | `create-distribution` input: HTTPS only (`redirect-to-https`), TLSv1.2_2021, HTTP/2 and 3, IPv6, managed `CachingOptimized` cache policy, the headers policy and routing function attached, `PriceClass_200` (includes India). No custom error pages. |
| `site-bucket-policy.json` | Only this distribution may `GetObject` (`AWS:SourceArn`); any non-TLS request is denied |
| `site-lifecycle.json` | Replaced object versions expire after 30 days (versioning is on, so a bad upload can be undone) |
| `../iam/github-oidc-frontend-deploy-trust.json` | Trust policy of the role `fa-website-deploy`. Only `repo:dnyanesh121/advisor-group-company:environment:production`, audience `sts.amazonaws.com`. |
| `../iam/frontend-deploy-policy.json` | That role's permissions: list, put and delete objects in the site bucket; create and read invalidations of this distribution. Nothing else. |
| `../iam/ec2-instance-trust.json`, `../iam/ec2-instance-policy.json` | API instance role `fa-api-ec2` (`DEPLOYMENT_AWS.md` §2 row 7). It may read the runtime secret only, and set the retention of its own `/fa-api/prod/*` log groups (needed because the CloudWatch agent config sets `retention_in_days`). Also attach the AWS managed policies `AmazonSSMManagedInstanceCore` and `CloudWatchAgentServerPolicy`. |
| `../scripts/deploy-frontend.sh` | Upload in a safe order, invalidate, then run smoke checks (used by the workflow) |
| `../tests/deploy-frontend.sh`, `../tests/fake-site-curl.mjs` | Tests of the script with a stubbed `aws` and a simulated CloudFront site (run in frontend-ci) |

How headers and routing compare between Netlify and AWS:

| Netlify | S3 + CloudFront |
|---|---|
| `public/_headers` | Response headers policy generated from the built `dist/_headers` (`npm run cloudfront:headers`). Same values; `Override` is on, so S3 cannot change them. |
| `public/_redirects` `/* /index.html 200` | `spa-routing.js` |
| Netlify cache rules | `deploy-frontend.sh`: `assets/*` cached for one day (`public, max-age=86400`, hashed names; same as Netlify `_headers`); `index.html` `no-cache`; other files revalidated |
| Netlify instant rollback | Run `frontend-deploy` again for the previous commit; S3 versioning keeps the replaced objects |

## Decisions needed (owner)

| ID | Question | Proposed |
|---|---|---|
| **FE-1** (with E4) | Site domain, and where its DNS lives | A custom domain (e.g. `www.<company-domain>`) with an ACM certificate in **us-east-1**. Without a domain, the `*.cloudfront.net` name works for testing only: set `CloudFrontDefaultCertificate: true` and no `Aliases`. |
| **FE-2** | AWS WAF, CloudFront access logs, price class | No WAF (static site; the API has its own rate limits); no access logs at first; `PriceClass_200`. Each one adds cost. |
| **FE-3** | When Netlify is retired | After the agreed period on CloudFront (like AWS-17). Keep the Netlify site unchanged until then; it is the rollback. |
| AWS-6 | Who approves `frontend-deploy` | Required reviewers on the GitHub `production` environment, plus a deployment branch rule limited to `main` |

The SEO files (`frontend/src/config/seo.js`, `public/robots.txt`, `public/sitemap.xml`) still
name the Netlify address. Change them in the same pull request that fixes FE-1/E4. Until then
`deploy-frontend.sh` prints a warning.

## One-time setup (operator, after AWS-0/AWS-1/FE-1; not done)

Account-wide, once: the GitHub OIDC provider (no thumbprint needed for GitHub):

```bash
aws iam create-open-id-connect-provider --url https://token.actions.githubusercontent.com --client-id-list sts.amazonaws.com
```

1. **Bucket** `fa-website-prod-<account-id>` in `<region>`:
   - Block Public Access on (all four settings);
   - Object Ownership "bucket owner enforced" (ACLs off);
   - default encryption SSE-S3;
   - versioning on;
   - `site-lifecycle.json` as its lifecycle.
2. **ACM certificate** for `<site-domain>` in `us-east-1` (DNS validation).
3. **Origin access control** from `origin-access-control.json`.
4. **Response headers policy.** Build with the production API URL, then generate the policy:

   ```bash
   cd frontend && VITE_API_URL=https://<api-domain> npm run build && npm run --silent cloudfront:headers -- dist/_headers > /tmp/rhp.json
   ```

   ```bash
   aws cloudfront create-response-headers-policy --response-headers-policy-config file:///tmp/rhp.json
   ```
5. **Function:**

   ```bash
   aws cloudfront create-function --name fa-website-spa-routing --function-config Comment="SPA routing",Runtime=cloudfront-js-2.0 --function-code fileb://deploy/aws/frontend/spa-routing.js
   ```

   Test it, then publish it:

   ```bash
   aws cloudfront test-function --name fa-website-spa-routing --if-match <etag> --event-object '{"version":"1.0","context":{"eventType":"viewer-request"},"viewer":{"ip":"192.0.2.1"},"request":{"method":"GET","uri":"/loans","querystring":{},"headers":{},"cookies":{}}}'
   ```

   ```bash
   aws cloudfront publish-function --name fa-website-spa-routing --if-match <etag>
   ```
6. **Distribution** from `distribution-config.json`, with the placeholders filled in.
7. **Bucket policy** `site-bucket-policy.json`, with the new distribution id.
8. **Deploy role** `fa-website-deploy`:
   - trust policy `../iam/github-oidc-frontend-deploy-trust.json`;
   - inline policy `../iam/frontend-deploy-policy.json`;
   - maximum session 1 hour.
9. **GitHub, environment `production`:**
   - required reviewers;
   - deployment branches: `main` only;
   - variables `AWS_REGION`, `FRONTEND_DEPLOY_ROLE_ARN`, `FRONTEND_BUCKET`,
     `CLOUDFRONT_DISTRIBUTION_ID`, `SITE_URL`, `VITE_API_URL` (see the workflow header). None of
     them is a secret.
   - **`SITE_URL` must reach this distribution.** Until the site domain's DNS points at
     CloudFront, use the distribution's own `https://<id>.cloudfront.net` address (a
     distribution with a custom domain still answers on it). Otherwise the CSP pre-check and the
     smoke checks would test Netlify. Change it to `https://<site-domain>` after the DNS switch.
10. **API CORS:** add the new site origin to `CORS_PUBLIC_ORIGINS` in `/etc/fa-api/config.env`.
    Keep the Netlify origin, comma-separated, until FE-3. Then restart `fa-api`. For a test
    enquiry before the DNS switch, also add the `https://<id>.cloudfront.net` origin for the
    test only, and remove it afterwards.

## Each deployment

1. The commit is on `main`, and `frontend-ci` and `secret-scan` passed for it. Start
   `frontend-ci` by hand on `main` if the commit changed no frontend file.
2. If `_headers` or `VITE_API_URL` changed, update the response headers policy **first** (setup
   step 4, with `update-response-headers-policy --id <id> --if-match <etag>`). The deploy refuses
   to upload while CloudFront serves a different CSP than the build.
3. Actions → `frontend-deploy` → Run workflow → the commit SHA. A reviewer approves the
   `production` environment.
4. The job:
   - tests and builds;
   - keeps the build and its headers policy as an artifact for 30 days;
   - assumes the role through OIDC for 15 minutes;
   - uploads `assets/`, then the other files, then `index.html`;
   - invalidates `/*` and waits;
   - runs the smoke checks.
5. Also run `deploy/aws/scripts/verify-production.sh --api https://<api-domain> --origin
   https://<site-domain> --frontend https://<site-domain>`. Without `--origin` it checks CORS for
   the Netlify origin.

**First deployment:** while the bucket is still empty, CloudFront answers `/` with a 403, so
the CSP pre-check is skipped with a warning. The smoke checks after the upload still compare the
served CSP with the build.

**Rollback:** run `frontend-deploy` for the previous good commit, which takes a few minutes.
If the workflow itself is broken, an operator with the deploy role can restore the previous
object versions (versioning) and invalidate `/*`. During the transition, pointing DNS back at
Netlify is also a rollback (`backend-mysql/docs/ROLLBACK_RUNBOOK.md` section 6a).

## Moving the site from Netlify to CloudFront

This is a separate step from the API cutover (`GO_LIVE_PRODUCTION.md`). Do it after the API has
been stable on AWS. It needs a custom domain (FE-1): the current address,
`advisor-group-company.netlify.app`, belongs to Netlify and cannot be pointed at CloudFront.
Without a domain, visitors stay on Netlify.

1. Complete the setup above.
2. Deploy, then check the site on its new address (smoke checks, `verify-production.sh`, a test
   enquiry approved by the owner).
3. Switch DNS for the site domain to the distribution. With Route 53, use an alias `A`/`AAAA`
   record.
4. Keep Netlify unchanged until FE-3.

## Verified locally (2026-12-17, no AWS)

- Unit tests (`frontend/tests/cloudfront.test.js`):
  - the generated policy equals `_headers` header for header;
  - routing works for every route, and every published file is served as a file;
  - the distribution, bucket and IAM templates are least privilege.
- `deploy/aws/tests/deploy-frontend.sh`:
  - upload order and cache headers;
  - refusal on a stale CSP, a wrong API origin or bad arguments;
  - `--dry-run`;
  - smoke failure when the routing function is missing.
- botocore's offline AWS API models accept the distribution, headers policy, OAC, function and
  lifecycle inputs.
- parliament finds no issue in the permission policies.
- The real script and AWS CLI ran against moto (a local S3/CloudFront emulator):
  - correct objects and metadata;
  - `_headers` and `_redirects` not uploaded;
  - a stale file deleted while old assets were kept;
  - the invalidation completed.
- Chromium against the built site, served through the real routing function with the generated
  headers:
  - every route, deep links and the 404 page render;
  - no CSP violations;
  - a missing asset returns 403.
