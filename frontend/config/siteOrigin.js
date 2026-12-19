// Build step: points dist/robots.txt and dist/sitemap.xml at the site's real public address.
//
// - public/robots.txt and public/sitemap.xml stay the source of truth (written for SITE_ORIGIN in
//   src/config/seo.js, today the Netlify address); only the copies in the build output change.
// - VITE_SITE_ORIGIN unset: nothing changes (the Netlify build is byte-identical).
// - VITE_SITE_ORIGIN set: it must be an exact https origin ("https://host", no path, no trailing
//   slash), otherwise the build FAILS, so a typo can never publish a sitemap for the wrong site.
//   The AWS deploy (.github/workflows/frontend-deploy.yml) sets it from the SITE_URL variable.
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { SITE_ORIGIN } from '../src/config/seo.js';

export const SEO_FILES = Object.freeze(['robots.txt', 'sitemap.xml']);

/** The value as an exact https origin, or null when it is not one. */
export function siteOrigin(value) {
  if (typeof value !== 'string') return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.origin !== value) return null;
  return url.origin;
}

/** Replaces every occurrence of `from` with `to` in a robots.txt / sitemap.xml text. */
export function retarget(text, from, to) {
  return text.split(from).join(to);
}

/** Vite plugin (build only). */
export function siteOriginPlugin({ log = console } = {}) {
  let outDir;
  let value;
  return {
    name: 'advisor-group:site-origin',
    apply: 'build',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
      value = config.env.VITE_SITE_ORIGIN;
    },
    closeBundle() {
      if (value === undefined || value === '') return;
      const origin = siteOrigin(value);
      if (!origin) {
        throw new Error('[site-origin] VITE_SITE_ORIGIN must be an exact https origin such as https://www.example.com');
      }
      if (origin === SITE_ORIGIN) return;
      for (const name of SEO_FILES) {
        const file = join(outDir, name);
        if (!existsSync(file)) throw new Error(`[site-origin] ${name} missing from the build output`);
        const before = readFileSync(file, 'utf8');
        if (!before.includes(SITE_ORIGIN)) throw new Error(`[site-origin] ${name} does not use ${SITE_ORIGIN}`);
        writeFileSync(file, retarget(before, SITE_ORIGIN, origin));
      }
      log.warn(`[site-origin] robots.txt and sitemap.xml now use ${origin}`);
    },
  };
}
