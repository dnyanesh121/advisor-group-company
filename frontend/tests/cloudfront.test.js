// S3 + CloudFront hosting (deploy/aws/frontend, deploy/aws/iam). Run with `npm test`.
// - The CloudFront response headers policy is generated from public/_headers and matches it
//   header for header; the committed example is what the generator produces.
// - The SPA routing function behaves like Netlify's "/* /index.html 200" for every route.
// - The distribution, bucket policy and IAM/OIDC policies stay least-privilege.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { addConnectSrc } from '../config/apiCsp.js';
import {
  ASSETS_CACHE_CONTROL,
  ASSETS_PATH,
  CSP_MAX_LENGTH,
  cspOf,
  parseNetlifyHeaders,
  responseHeadersPolicy,
} from '../config/cloudfrontHeaders.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const REPO = join(ROOT, '..');
const DEPLOY = join(REPO, 'deploy', 'aws');
const read = (...p) => readFileSync(join(...p), 'utf8');
const json = (...p) => JSON.parse(read(...p));
const HEADERS = read(ROOT, 'public', '_headers');
const REPO_SLUG = 'dnyanesh121/advisor-group-company';

function spaHandler() {
  const ctx = {};
  vm.runInNewContext(read(DEPLOY, 'frontend', 'spa-routing.js'), ctx);
  return (uri, querystring = {}) => ctx.handler({ request: { uri, querystring, headers: {} } });
}

function appRoutes() {
  return [...read(ROOT, 'src', 'App.jsx').matchAll(/<Route path=['"]([^'"]+)['"]/g)]
    .map((m) => m[1])
    .filter((p) => p !== '*')
    .map((p) => (p.startsWith('/') ? p : `/${p}`));
}

function statements(policy) {
  assert.equal(policy.Version, '2012-10-17');
  return policy.Statement;
}

// ---------------------------------------------------------------- response headers policy

test('response headers policy carries every _headers header with the same value', () => {
  const policy = responseHeadersPolicy(HEADERS, { name: 'fa-website-security-headers' });
  const served = {};
  const sec = policy.SecurityHeadersConfig;
  served['content-security-policy'] = sec.ContentSecurityPolicy.ContentSecurityPolicy;
  served['x-frame-options'] = sec.FrameOptions.FrameOption;
  if (sec.ContentTypeOptions) served['x-content-type-options'] = 'nosniff';
  served['referrer-policy'] = sec.ReferrerPolicy.ReferrerPolicy;
  const hsts = sec.StrictTransportSecurity;
  served['strict-transport-security'] =
    `max-age=${hsts.AccessControlMaxAgeSec}` + (hsts.IncludeSubdomains ? '; includeSubDomains' : '') + (hsts.Preload ? '; preload' : '');
  for (const { Header, Value } of policy.CustomHeadersConfig.Items) served[Header.toLowerCase()] = Value;
  assert.equal(policy.CustomHeadersConfig.Quantity, policy.CustomHeadersConfig.Items.length);

  const expected = Object.fromEntries(parseNetlifyHeaders(HEADERS)['/*'].map(([h, v]) => [h.toLowerCase(), v]));
  assert.deepEqual(served, expected);
  for (const v of Object.values(sec)) assert.equal(v.Override, true, 'CloudFront must override origin headers');
  for (const item of policy.CustomHeadersConfig.Items) assert.equal(item.Override, true);
});

test('the committed example policy is the generator output for an AWS API origin', () => {
  const { text } = addConnectSrc(HEADERS, 'https://<api-domain>');
  const generated = responseHeadersPolicy(text, { name: 'fa-website-security-headers' });
  assert.deepEqual(json(DEPLOY, 'frontend', 'response-headers-policy.example.json'), generated);
  // Render stays allowed while it is the rollback target (ROLLBACK_RUNBOOK.md section 6).
  assert.match(cspOf(text), /connect-src 'self' https:\/\/advisor-group-mysql-api\.onrender\.com https:\/\/<api-domain>;/);
});

test('the /assets/* cache block is left to S3 metadata: same policy with or without it, same value as deploy-frontend.sh', () => {
  const opts = { name: 'fa-website-security-headers' };
  const rules = parseNetlifyHeaders(HEADERS);
  assert.deepEqual(rules[ASSETS_PATH], [['Cache-Control', ASSETS_CACHE_CONTROL]]);
  const withoutAssets = HEADERS.replace(/\n\/assets\/\*\n[^\n]*\n?$/, '\n');
  assert.equal(parseNetlifyHeaders(withoutAssets)[ASSETS_PATH], undefined);
  assert.deepEqual(responseHeadersPolicy(HEADERS, opts), responseHeadersPolicy(withoutAssets, opts));
  assert.ok(read(DEPLOY, 'scripts', 'deploy-frontend.sh').includes(`sync "$dist/assets" "\${dest}/assets" --no-progress --only-show-errors \\\n  --cache-control '${ASSETS_CACHE_CONTROL}'`));
});

test('CSP stays inside the CloudFront limit, with room for a long API origin', () => {
  const { text } = addConnectSrc(HEADERS, `https://${'a'.repeat(63)}.${'b'.repeat(63)}.example.com`);
  assert.ok(cspOf(text).length <= CSP_MAX_LENGTH, `CSP is ${cspOf(text).length} characters`);
  assert.throws(() => responseHeadersPolicy(`/*\n  Content-Security-Policy: default-src 'self'; ${'x'.repeat(1800)}\n`, { name: 'n' }), /1783/);
});

test('generator refuses what CloudFront could not serve faithfully', () => {
  const opts = { name: 'fa-website-security-headers' };
  const onlyAll = `/*\n  X-Frame-Options: DENY\n`;
  assert.throws(() => responseHeadersPolicy(`${onlyAll}/other/*\n  Cache-Control: no-store\n`, opts), /exactly one/);
  assert.throws(() => responseHeadersPolicy(`${onlyAll}/assets/*\n  Cache-Control: no-store\n`, opts), /may only set/);
  assert.throws(
    () => responseHeadersPolicy(`${onlyAll}/assets/*\n  Cache-Control: ${ASSETS_CACHE_CONTROL}\n  X-Frame-Options: DENY\n`, opts),
    /may only set/,
  );
  assert.throws(() => responseHeadersPolicy(`/*\n  X-Unknown: 1\n`, opts), /no CloudFront mapping for X-Unknown/);
  assert.throws(() => responseHeadersPolicy(`/*\n  X-Frame-Options: ALLOW-FROM https://a.example\n`, opts), /X-Frame-Options/);
  assert.throws(() => responseHeadersPolicy(`/*\n  Strict-Transport-Security: includeSubDomains\n`, opts), /max-age/);
  assert.throws(() => responseHeadersPolicy(`/*\n  X-Frame-Options: DENY\n  x-frame-options: DENY\n`, opts), /twice/);
  assert.throws(() => responseHeadersPolicy(HEADERS, { name: 'bad name' }), /policy name/);
  const hsts = responseHeadersPolicy(`/*\n  Strict-Transport-Security: max-age=63072000; includeSubDomains; preload\n`, opts);
  assert.deepEqual(hsts.SecurityHeadersConfig.StrictTransportSecurity, {
    Override: true,
    AccessControlMaxAgeSec: 63072000,
    IncludeSubdomains: true,
    Preload: true,
  });
});

// ---------------------------------------------------------------- SPA routing function

test('spa-routing: every page route, with or without a trailing slash, serves /index.html', () => {
  const handle = spaHandler();
  for (const route of ['/', ...appRoutes()]) {
    assert.equal(handle(route).uri, '/index.html', route);
    assert.equal(handle(`${route.replace(/\/$/, '')}/`).uri, '/index.html', `${route}/`);
  }
  assert.equal(handle('/no/such/page').uri, '/index.html', 'unknown routes reach the app 404 page');
});

test('spa-routing: files are fetched as they are; the query string is kept', () => {
  const handle = spaHandler();
  for (const uri of ['/assets/index-AbC123.js', '/assets/x.css', '/robots.txt', '/sitemap.xml', '/favicon.png', '/index.html']) {
    assert.equal(handle(uri).uri, uri);
  }
  const qs = { utm_source: { value: 'x' } };
  assert.equal(handle('/loans', qs).querystring, qs);
});

test('spa-routing: every published file has a "." in its name, no page route has one', () => {
  const files = (dir, prefix = '') =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) =>
      d.isDirectory() ? files(join(dir, d.name), `${prefix}${d.name}/`) : [`${prefix}${d.name}`],
    );
  const published = files(join(ROOT, 'public')).filter((f) => f !== '_headers' && f !== '_redirects');
  for (const f of published) assert.ok(f.split('/').pop().includes('.'), `public/${f} would be routed to index.html`);
  for (const r of appRoutes()) assert.ok(!r.includes('.'), `route ${r} would be fetched as a file`);
});

test('spa-routing: fits the CloudFront Functions limits (10 KB, handler only)', () => {
  const code = read(DEPLOY, 'frontend', 'spa-routing.js');
  assert.ok(Buffer.byteLength(code) < 10240);
  assert.match(code, /^function handler\(event\) \{$/m);
  assert.doesNotMatch(code, /\b(require|import|export|module\.exports|fetch|async|await)\b/);
});

// ---------------------------------------------------------------- distribution and bucket

test('distribution: HTTPS only, modern TLS, OAC origin, headers policy and routing function attached', () => {
  const d = json(DEPLOY, 'frontend', 'distribution-config.json');
  assert.equal(d.DefaultRootObject, 'index.html');
  assert.equal(d.Origins.Quantity, 1);
  const origin = d.Origins.Items[0];
  assert.match(origin.DomainName, /^<site-bucket>\.s3\.<region>\.amazonaws\.com$/, 'S3 REST endpoint, not the public website endpoint');
  assert.equal(origin.S3OriginConfig.OriginAccessIdentity, '', 'OAC, not the legacy OAI');
  assert.equal(origin.OriginAccessControlId, '<origin-access-control-id>');
  const b = d.DefaultCacheBehavior;
  assert.equal(b.TargetOriginId, origin.Id);
  assert.equal(b.ViewerProtocolPolicy, 'redirect-to-https');
  assert.deepEqual(b.AllowedMethods.Items, ['GET', 'HEAD']);
  assert.equal(b.CachePolicyId, '658327ea-f89d-4fab-a63d-7e88639e58f6', 'managed CachingOptimized');
  assert.equal(b.ResponseHeadersPolicyId, '<response-headers-policy-id>');
  assert.deepEqual(b.FunctionAssociations, {
    Quantity: 1,
    Items: [{ EventType: 'viewer-request', FunctionARN: 'arn:aws:cloudfront::<account-id>:function/fa-website-spa-routing' }],
  });
  assert.equal(d.ViewerCertificate.MinimumProtocolVersion, 'TLSv1.2_2021');
  assert.equal(d.ViewerCertificate.SSLSupportMethod, 'sni-only');
  assert.match(d.ViewerCertificate.ACMCertificateArn, /^arn:aws:acm:us-east-1:/, 'CloudFront certificates live in us-east-1');
  assert.equal(d.CustomErrorResponses, undefined, 'no error-page rewrite: missing files must not become HTML 200');
});

test('site bucket policy: only this distribution reads, nobody else, TLS only', () => {
  const [read_, deny] = statements(json(DEPLOY, 'frontend', 'site-bucket-policy.json'));
  assert.deepEqual(read_.Principal, { Service: 'cloudfront.amazonaws.com' });
  assert.equal(read_.Action, 's3:GetObject');
  assert.equal(read_.Resource, 'arn:aws:s3:::<site-bucket>/*');
  assert.deepEqual(read_.Condition, {
    StringEquals: { 'AWS:SourceArn': 'arn:aws:cloudfront::<account-id>:distribution/<distribution-id>' },
  });
  assert.equal(deny.Effect, 'Deny');
  assert.deepEqual(deny.Condition, { Bool: { 'aws:SecureTransport': 'false' } });
});

// ---------------------------------------------------------------- IAM and GitHub OIDC

test('OIDC trust: only this repository, only the production environment, only STS audience', () => {
  const [s, ...rest] = statements(json(DEPLOY, 'iam', 'github-oidc-frontend-deploy-trust.json'));
  assert.equal(rest.length, 0);
  assert.equal(s.Action, 'sts:AssumeRoleWithWebIdentity');
  assert.deepEqual(s.Principal, {
    Federated: 'arn:aws:iam::<account-id>:oidc-provider/token.actions.githubusercontent.com',
  });
  assert.deepEqual(s.Condition, {
    StringEquals: {
      'token.actions.githubusercontent.com:aud': 'sts.amazonaws.com',
      'token.actions.githubusercontent.com:sub': `repo:${REPO_SLUG}:environment:production`,
    },
  });
  assert.doesNotMatch(JSON.stringify(s), /StringLike|\*/, 'no wildcard subject');
});

test('frontend deploy role: write this bucket and invalidate this distribution, nothing else', () => {
  const all = statements(json(DEPLOY, 'iam', 'frontend-deploy-policy.json'));
  const actions = all.flatMap((s) => [].concat(s.Action)).sort();
  assert.deepEqual(actions, [
    'cloudfront:CreateInvalidation',
    'cloudfront:GetInvalidation',
    's3:DeleteObject',
    's3:ListBucket',
    's3:PutObject',
  ]);
  for (const s of all) {
    assert.equal(s.Effect, 'Allow');
    assert.ok(!('NotAction' in s) && !('NotResource' in s));
    for (const r of [].concat(s.Resource)) {
      assert.ok(
        ['arn:aws:s3:::<site-bucket>', 'arn:aws:s3:::<site-bucket>/*', 'arn:aws:cloudfront::<account-id>:distribution/<distribution-id>'].includes(r),
        `unexpected resource ${r}`,
      );
    }
  }
});

test('EC2 role: assumed by EC2 only; reads the runtime secret only; sets retention of its own log groups', () => {
  const [trust] = statements(json(DEPLOY, 'iam', 'ec2-instance-trust.json'));
  assert.deepEqual(trust.Principal, { Service: 'ec2.amazonaws.com' });
  assert.equal(trust.Action, 'sts:AssumeRole');
  const all = statements(json(DEPLOY, 'iam', 'ec2-instance-policy.json'));
  assert.deepEqual(all.map((s) => s.Action), ['secretsmanager:GetSecretValue', 'logs:PutRetentionPolicy']);
  assert.equal(all[0].Resource, 'arn:aws:secretsmanager:<region>:<account-id>:secret:fa-api/prod/runtime-??????');
  assert.doesNotMatch(JSON.stringify(all), /migration/, 'the migration secret is a separate decision (AWS-11)');
  // The CloudWatch agent config sets retention_in_days; the managed CloudWatchAgentServerPolicy
  // does not include logs:PutRetentionPolicy. Every configured log group must be covered.
  assert.equal(all[1].Resource, 'arn:aws:logs:<region>:<account-id>:log-group:/fa-api/prod/*');
  const agent = json(DEPLOY, 'cloudwatch', 'amazon-cloudwatch-agent.json');
  const groups = agent.logs.logs_collected.files.collect_list;
  assert.ok(groups.length > 0);
  for (const g of groups) {
    assert.ok(g.log_group_name.startsWith('/fa-api/prod/'), g.log_group_name);
    assert.ok(Number.isInteger(g.retention_in_days));
  }
});

test('frontend-deploy workflow: manual, production environment, OIDC, role from the environment', () => {
  const wf = read(REPO, '.github', 'workflows', 'frontend-deploy.yml');
  assert.match(wf, /^on:\n {2}workflow_dispatch:/m);
  assert.doesNotMatch(wf, /^ {2}(push|pull_request|schedule|workflow_run):/m);
  assert.match(wf, /^ {4}environment: production$/m, 'the OIDC subject is environment:production');
  assert.match(wf, /^ {6}id-token: write$/m);
  assert.match(wf, /^permissions:\n {2}contents: read\n/m);
  assert.match(wf, /role-to-assume: \$\{\{ vars\.FRONTEND_DEPLOY_ROLE_ARN \}\}/);
  assert.doesNotMatch(wf, /aws-access-key-id|aws-secret-access-key|secrets\.AWS/i, 'no long-lived AWS keys');
  assert.match(wf, /merge-base --is-ancestor "\$REF" origin\/main/);
  assert.match(wf, /for wf in frontend-ci\.yml secret-scan\.yml/);
  assert.match(wf, /deploy\/aws\/scripts\/deploy-frontend\.sh --dist frontend\/dist .*--api-origin "\$VITE_API_URL" --site "\$SITE_URL"/s);
});
