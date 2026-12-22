// Page titles and meta descriptions, one entry per route in src/App.jsx.
// Descriptions only repeat what the pages themselves say (no new claims).
// tests/seo.test.js keeps this list, the routes, public/sitemap.xml and public/robots.txt in step.

export const SITE_NAME = 'First Advisor Group of Companies';

// Public production address of the website. Used only for public/sitemap.xml and robots.txt;
// update those two files (and this value) if a custom domain is added (decision E4).
export const SITE_ORIGIN = 'https://advisor-group-company.netlify.app';

export const PAGES = Object.freeze({
  '/': {
    title: `${SITE_NAME} | Insurance, Mutual Funds, Loans, Real Estate & Digital`,
    description:
      'First Advisor Group of Companies: insurance, mutual funds, loans, real estate advisory and web and digital marketing services.',
  },
  '/insurance': {
    title: `Insurance | ${SITE_NAME}`,
    description:
      'General insurance matched to your needs: health, travel, home, mobility, term and business insurance from First Advisor Group.',
  },
  '/mutual-funds': {
    title: `Mutual Funds | ${SITE_NAME}`,
    description: 'Invest and help your money grow: large cap, mid cap and small cap mutual funds with First Advisor Group.',
  },
  '/loans': {
    title: `Loans | ${SITE_NAME}`,
    description:
      'Funding for your next big step: home loans, personal loans, business loans and loans against property with First Advisor Group.',
  },
  '/real-estate': {
    title: `Real Estate | ${SITE_NAME}`,
    description:
      'Trusted advice for your next property: residential and commercial advisory, office and retail leasing, industrial and warehousing, land and weekend homes and pre-leased investments.',
  },
  '/web-digital': {
    title: `Web and Digital | ${SITE_NAME}`,
    description:
      'Built to be seen, made to be shared: social media marketing, influencer marketing, performance marketing and brand voice from First Advisor Group.',
  },
  '/about': {
    title: `About Us | ${SITE_NAME}`,
    description: 'About First Advisor Group of Companies: our mission, vision, founders and partners.',
  },
  '/event-news': {
    title: `Events and News | ${SITE_NAME}`,
    description: 'Events, celebrations and news from First Advisor Group of Companies.',
  },
  '/blog-media': {
    title: `Blogs and Media | ${SITE_NAME}`,
    description: 'Articles and guides on insurance and investing from First Advisor Group of Companies.',
  },
  '/career': {
    title: `Careers | ${SITE_NAME}`,
    description: 'Careers at First Advisor Group of Companies: current openings and life at First Advisor.',
  },
  '/contact-us': {
    title: `Contact Us | ${SITE_NAME}`,
    description: 'Contact First Advisor Group of Companies: send an enquiry, call us or visit our offices.',
  },
  // Legal pages: the descriptions only name what the pages contain (src/js/legal).
  '/privacy': {
    title: `Privacy Policy | ${SITE_NAME}`,
    description: 'Privacy Policy of First Advisor Insurance Brokers Pvt. Ltd.',
  },
  '/grievance': {
    title: `Grievance Redressal | ${SITE_NAME}`,
    description: 'Grievance redressal and contact details of First Advisor Insurance Brokers Pvt. Ltd.',
  },
  '/disclaimer': {
    title: `Disclaimer | ${SITE_NAME}`,
    description: 'Regulatory disclaimer of First Advisor Insurance Brokers Pvt. Ltd.',
  },
  '/terms': {
    title: `Terms and Conditions | ${SITE_NAME}`,
    description: 'Terms and Conditions of First Advisor Insurance Brokers Pvt. Ltd.',
  },
});

export const NOT_FOUND = Object.freeze({
  title: `Page not found | ${SITE_NAME}`,
  description: 'The page you are looking for does not exist.',
});

/** Title and description for a path; unknown paths get NOT_FOUND. Trailing slashes are ignored. */
export function pageMeta(pathname) {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
  return PAGES[path] || NOT_FOUND;
}
