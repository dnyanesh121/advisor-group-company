'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ENQUIRY_PATHS } = require('../../src/routes/public');
const { ENQUIRY_LIMITS } = require('../../src/config/limits');
const { PUBLIC_LIMIT_MESSAGE } = require('../../src/middlewares/rateLimiters');

const root = path.join(__dirname, '..', '..');
const doc = JSON.parse(fs.readFileSync(path.join(root, 'docs', 'openapi.json'), 'utf8'));
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];

/** Every route registered in the source, as "METHOD /full/path" with {param} syntax. */
function implementedRoutes() {
  const routes = new Set(['GET /', 'GET /health', 'GET /api/contact']);
  for (const p of ENQUIRY_PATHS) routes.add(`POST ${p}`);
  const dir = path.join(root, 'src', 'modules');
  for (const mod of fs.readdirSync(dir)) {
    const file = path.join(dir, mod, 'routes.js');
    if (!fs.existsSync(file)) continue;
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(/router\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
      routes.add(`${m[1].toUpperCase()} /api/v1/admin${m[2].replace(/:(\w+)/g, '{$1}')}`);
    }
  }
  return routes;
}

function documentedRoutes() {
  const routes = new Set();
  for (const [p, ops] of Object.entries(doc.paths)) {
    for (const m of METHODS) if (ops[m]) routes.add(`${m.toUpperCase()} ${p}`);
  }
  return routes;
}

describe('OpenAPI document (docs/openapi.json)', () => {
  test('is OpenAPI 3.1 JSON', () => {
    expect(doc.openapi).toBe('3.1.0');
    expect(doc.info.title).toMatch(/backend-mysql/);
  });

  test('documents exactly the implemented routes (no missing, no stale)', () => {
    const implemented = [...implementedRoutes()].sort();
    const documented = [...documentedRoutes()].sort();
    expect(implemented.length).toBeGreaterThan(25);
    expect(documented).toEqual(implemented);
  });

  test('every $ref resolves', () => {
    const refs = JSON.stringify(doc).match(/"\$ref":"[^"]+"/g) || [];
    expect(refs.length).toBeGreaterThan(10);
    for (const raw of refs) {
      const target = raw.slice(8, -1).replace(/^#\//, '').split('/');
      const resolved = target.reduce((node, key) => (node ? node[key] : undefined), doc);
      expect({ ref: raw, resolved: resolved !== undefined }).toEqual({ ref: raw, resolved: true });
    }
  });

  test('public submission schema states the final limits from the shared constant', () => {
    const p = doc.components.schemas.EnquirySubmission.properties;
    expect(p.name.maxLength).toBe(ENQUIRY_LIMITS.name);
    expect(p.subject.maxLength).toBe(ENQUIRY_LIMITS.subject);
    expect(p.message.maxLength).toBe(ENQUIRY_LIMITS.message);
    expect(p.email.maxLength).toBe(ENQUIRY_LIMITS.email);
    for (const f of ['name', 'subject', 'message']) expect(p[f].description).toContain(`Max ${ENQUIRY_LIMITS[f]} characters`);
    expect(JSON.stringify(doc)).not.toMatch(/PROVISIONAL|E13/);
    expect(doc.components.responses.TooManyRequests.description).toContain(PUBLIC_LIMIT_MESSAGE);
  });

  test('success body of the public endpoint has no PII fields (AS3)', () => {
    expect(Object.keys(doc.components.schemas.EnquiryCreated.properties).sort()).toEqual(['createdAt', 'id']);
  });
});
