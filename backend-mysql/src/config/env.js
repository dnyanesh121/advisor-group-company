'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { parseEnv } = require('node:util');
const { z } = require('zod');

const boolString = z.enum(['true', 'false']).default('false').transform((v) => v === 'true');
const originList = z
  .string()
  .default('')
  .transform((v) => v.split(',').map((s) => s.trim()).filter(Boolean));

/** An exact browser origin: scheme://host[:port], no path, no trailing slash. */
function isExactOrigin(value) {
  try {
    const u = new URL(value);
    return (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === value && !u.hostname.includes('*');
  } catch {
    return false;
  }
}

/** True for an unfilled "<...>" placeholder (any "<" or ">") or any whitespace. */
function hasPlaceholderOrSpace(value) {
  return /[<>\s]/.test(value);
}

/** True for a plain host name or IP address (letters, digits, ".", ":" and "-"). */
function isPlainHost(value) {
  return /^[A-Za-z0-9.:-]+$/.test(value);
}

const schema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(5000),
    // Interface to listen on. Unset: all interfaces outside production (unchanged behaviour),
    // 127.0.0.1 in production so the API is reachable only through the local reverse proxy.
    HOST: z.string().regex(/^[A-Za-z0-9.:-]{1,253}$/).optional(),
    LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
    TRUST_PROXY: z.coerce.number().int().min(0).max(10).default(0),
    // TEMPORARY (finding P2-02): log the proxy-chain shape on admin login. Off by default.
    PROXY_DIAGNOSTICS: boolString,
    DB_HOST: z.string().min(1),
    DB_PORT: z.coerce.number().int().min(1).max(65535).default(3306),
    DB_USER: z.string().min(1),
    DB_PASSWORD: z.string().min(1),
    // Optional migration account, used only by knexfile.js (npm run migrate / migrate:rollback).
    // Both or neither. When unset, migrations fall back to DB_USER / DB_PASSWORD.
    DB_MIGRATION_USER: z.string().min(1).optional(),
    DB_MIGRATION_PASSWORD: z.string().min(1).optional(),
    DB_NAME: z.string().regex(/^[A-Za-z0-9_]+$/),
    DB_SSL: boolString,
    DB_SSL_CA: z.string().min(1).optional(),
    // Local/CI test databases without TLS only. Refused in production.
    DB_ALLOW_PUBLIC_KEY_RETRIEVAL: boolString,
    DB_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
    // Admin session cookie. Production must use the __Host- prefix (Secure, Path=/, no Domain).
    SESSION_COOKIE_NAME: z.string().regex(/^[A-Za-z0-9_-]+$/).default('__Host-fa_admin_sid'),
    // Allowed Origin values for the admin API. Empty in this phase (§4.7).
    CORS_ADMIN_ORIGINS: originList,
    // Website origins allowed to call POST /api/contact from a browser (§5.3, E4).
    CORS_PUBLIC_ORIGINS: originList,
    // Optional. Without it, enquiries are saved and their SMS is recorded as skipped (BL6).
    FAST2SMS_API_KEY: z.string().min(1).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.DB_SSL) {
      ctx.addIssue({ code: 'custom', path: ['DB_SSL'], message: 'TLS is required in production' });
    }
    if (env.NODE_ENV === 'production' && !env.SESSION_COOKIE_NAME.startsWith('__Host-')) {
      ctx.addIssue({ code: 'custom', path: ['SESSION_COOKIE_NAME'], message: 'Production requires a __Host- cookie' });
    }
    for (const key of ['CORS_PUBLIC_ORIGINS', 'CORS_ADMIN_ORIGINS']) {
      const bad = env[key].some((o) => !isExactOrigin(o) || (env.NODE_ENV === 'production' && !o.startsWith('https://')));
      if (bad) ctx.addIssue({ code: 'custom', path: [key], message: 'Each entry must be an exact origin' });
    }
    // Without allowed website origins the browser forms cannot submit: refuse to start.
    if (env.NODE_ENV === 'production' && env.CORS_PUBLIC_ORIGINS.length === 0) {
      ctx.addIssue({ code: 'custom', path: ['CORS_PUBLIC_ORIGINS'], message: 'Required in production' });
    }
    // Refuse values that can never be a working setting: an unfilled "<...>" placeholder
    // (deploy/aws/env/config.env.example) or a value with whitespace. TiDB and RDS host names keep
    // working; check:config warns about other unusual values instead of refusing them.
    if (env.NODE_ENV === 'production' && hasPlaceholderOrSpace(env.DB_HOST)) {
      ctx.addIssue({ code: 'custom', path: ['DB_HOST'], message: 'Unfilled placeholder or whitespace' });
    }
    // Finding B11: with an IP address mysql2 sends no server name, so Node checks the certificate
    // against "localhost" instead of DB_HOST and a certificate for another server can be accepted.
    // The certificate's name can only be verified for a DNS name, so TLS requires one (every
    // environment: a test or staging database with TLS gets the same verification as production).
    if (env.DB_SSL && net.isIP(env.DB_HOST) !== 0) {
      ctx.addIssue({
        code: 'custom',
        path: ['DB_HOST'],
        message: 'With DB_SSL=true, DB_HOST must be the DNS name on the server certificate, not an IP address',
      });
    }
    if (env.NODE_ENV === 'production' && env.DB_ALLOW_PUBLIC_KEY_RETRIEVAL) {
      ctx.addIssue({ code: 'custom', path: ['DB_ALLOW_PUBLIC_KEY_RETRIEVAL'], message: 'Not allowed in production' });
    }
    // A migration user without its password (or the reverse) is a configuration mistake.
    if (Boolean(env.DB_MIGRATION_USER) !== Boolean(env.DB_MIGRATION_PASSWORD)) {
      const missing = env.DB_MIGRATION_USER ? 'DB_MIGRATION_PASSWORD' : 'DB_MIGRATION_USER';
      ctx.addIssue({ code: 'custom', path: [missing], message: 'DB_MIGRATION_USER and DB_MIGRATION_PASSWORD must be set together' });
    }
  })
  .transform((env) => ({ ...env, HOST: env.HOST ?? (env.NODE_ENV === 'production' ? '127.0.0.1' : undefined) }));

/**
 * Validate configuration. Errors list only variable NAMES, never values,
 * so a misconfiguration can never leak a password into logs.
 */
function loadEnv(source = process.env) {
  // Treat empty values (e.g. "DB_SSL_CA=") as unset.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const result = schema.safeParse(cleaned);
  if (!result.success) {
    const names = [...new Set(result.error.issues.map((i) => i.path.join('.')))].sort();
    throw new Error(`Invalid environment configuration: ${names.join(', ')}`);
  }
  return Object.freeze(result.data);
}

/**
 * Local development/test convenience only: load a git-ignored env file.
 * Never used in production, where the host injects environment variables.
 * Variables already present in the environment are not overwritten.
 */
function loadLocalEnvFile(file = '.env', { cwd = process.cwd(), env = process.env } = {}) {
  if (env.NODE_ENV === 'production') return false;
  const full = path.resolve(cwd, file);
  if (!fs.existsSync(full)) return false;
  const parsed = parseEnv(fs.readFileSync(full, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (env[key] === undefined) env[key] = value;
  }
  return true;
}

module.exports = { loadEnv, loadLocalEnvFile, isPlainHost, hasPlaceholderOrSpace };
