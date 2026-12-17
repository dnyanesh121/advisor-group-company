#!/usr/bin/env node
// Prints the CloudFront response headers policy (JSON) for a built _headers file.
//
//   npm run cloudfront:headers -- dist/_headers [--name fa-website-security-headers]
//   npm run cloudfront:headers -- dist/_headers --csp      (the Content-Security-Policy only)
//
// Build first with the production VITE_API_URL, so dist/_headers has the API in connect-src.
// See deploy/aws/frontend/README.md.
import { readFileSync } from 'node:fs';
import { cspOf, responseHeadersPolicy } from '../config/cloudfrontHeaders.js';

const args = process.argv.slice(2);
let file = null;
let name = 'fa-website-security-headers';
let cspOnly = false;
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === '--name') name = args[++i];
  else if (args[i] === '--csp') cspOnly = true;
  else if (!file && !args[i].startsWith('--')) file = args[i];
  else {
    console.error(`unknown argument: ${args[i]}`);
    process.exit(2);
  }
}
if (!file) {
  console.error('usage: cloudfront-headers-policy.js <_headers file> [--name <policy-name>] [--csp]');
  process.exit(2);
}
try {
  const text = readFileSync(file, 'utf8');
  const policy = responseHeadersPolicy(text, { name });
  process.stdout.write(cspOnly ? `${cspOf(text)}\n` : `${JSON.stringify(policy, null, 2)}\n`);
} catch (err) {
  console.error(err.message);
  process.exit(1);
}
