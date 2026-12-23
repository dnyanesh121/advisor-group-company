// Shared test fixtures. Every test gets the network guard automatically:
//   - requests to the local test server pass through;
//   - requests to the test API are answered by mockEnquiryApi (e2e/support/mockApi.js); one
//     that no mock answers is blocked and fails the test;
//   - every other request is blocked. The site's known third-party embeds (Google Fonts and the
//     Maps frame, listed in public/_headers) are only recorded; a request to a production
//     host (the API on Render, Netlify, the company domain, AWS) or to any other host fails
//     the test.
import { test as base, expect } from '@playwright/test';
import { API_ORIGIN, mockEnquiryApi } from './mockApi.js';

const PRODUCTION = [
  /(^|\.)onrender\.com$/i,
  /(^|\.)render\.com$/i,
  /(^|\.)netlify\.app$/i,
  /(^|\.)netlify\.com$/i,
  /(^|\.)firstadvisorsinsurance\.com$/i,
  /(^|\.)amazonaws\.com$/i,
  /(^|\.)cloudfront\.net$/i,
];
const THIRD_PARTY = new Set(['fonts.googleapis.com', 'fonts.gstatic.com', 'maps.google.com', 'www.google.com']);

export const test = base.extend({
  network: [
    async ({ context, baseURL }, use) => {
      const local = new URL(baseURL).origin;
      const log = { thirdParty: [], production: [], unexpected: [], unmocked: [] };
      await context.route('**/*', (route) => {
        const raw = route.request().url();
        const url = new URL(raw);
        if (url.origin === local) return route.continue();
        if (url.origin === API_ORIGIN) log.unmocked.push(`${route.request().method()} ${raw}`);
        else if (PRODUCTION.some((p) => p.test(url.hostname))) log.production.push(raw);
        else if (THIRD_PARTY.has(url.hostname)) log.thirdParty.push(raw);
        else log.unexpected.push(raw);
        return route.abort('blockedbyclient');
      });
      await use(log);
      expect(log.production, 'requests to a production host').toEqual([]);
      expect(log.unexpected, 'requests to an unexpected external host').toEqual([]);
      expect(log.unmocked, 'test API requests no mock answered').toEqual([]);
    },
    { auto: true },
  ],

  /** The mocked enquiry API for this page: await enquiryApi() → { requests }. */
  enquiryApi: async ({ page, baseURL }, use) => {
    const siteOrigin = new URL(baseURL).origin;
    await use((options = {}) => mockEnquiryApi(page, { siteOrigin, ...options }));
  },
});

export { expect };
