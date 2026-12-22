// The four legal pages. Every word shown comes from the company's official published documents
// (privacyPolicy.js and termsAndConditions.js, copied from www.firstadvisorsinsurance.com):
// these pages only choose which sections to show. Do not write legal text here.
import { PRIVACY_POLICY } from './privacyPolicy.js';
import { TERMS_AND_CONDITIONS } from './termsAndConditions.js';

export { PRIVACY_POLICY, TERMS_AND_CONDITIONS };

/** The section of an official document whose heading is exactly `heading` (throws if absent). */
export function sectionOf(doc, heading) {
  const section = doc.sections.find((s) => s.heading === heading);
  if (!section) throw new Error(`${doc.title}: no section "${heading}"`);
  return section;
}

/** "Last Updated: …" of an official document, from its meta line. */
export function lastUpdated(doc) {
  return doc.meta.find((m) => m.startsWith('Last Updated:'));
}

const whole = (doc) => ({ doc, sections: doc.sections });

/**
 * route → page. `parts` are whole documents or chosen sections of them; a page made of chosen
 * sections names its sources (document, section, date) instead of the document's own meta line.
 */
export const LEGAL_PAGES = Object.freeze({
  '/privacy': { title: PRIVACY_POLICY.title, parts: [whole(PRIVACY_POLICY)] },
  '/grievance': {
    title: 'Grievance Redressal',
    parts: [
      { doc: PRIVACY_POLICY, sections: [sectionOf(PRIVACY_POLICY, '10. Grievance Officer / Contact Us')] },
      { doc: TERMS_AND_CONDITIONS, sections: [sectionOf(TERMS_AND_CONDITIONS, '12. Grievance Redressal')] },
    ],
  },
  '/disclaimer': {
    title: 'Disclaimer',
    parts: [{ doc: PRIVACY_POLICY, sections: [sectionOf(PRIVACY_POLICY, '11. Regulatory Disclaimer')] }],
  },
  '/terms': { title: TERMS_AND_CONDITIONS.title, parts: [whole(TERMS_AND_CONDITIONS)] },
});
