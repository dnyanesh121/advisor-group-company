// Images ko `public/blogs/` folder me rakho
// Homepage Blogs/Media snippets: titles and descriptions are the exact approved text; do not shorten.
// Blog1: investment-linked insurance (coins + arrow), Blog2: family health (family photo),
// Blog3: business insurance (businessman + skyline + charts).
// `href` opens the related full article on the Blogs & Media page (/blog-media#<article slug>,
// slugs in src/js/Articles.js).
import blog1 from '../assets/BlogImages/Blog1.png';
import blog2 from '../assets/BlogImages/Blog2.png';
import blog3 from '../assets/BlogImages/Blog3.png';

const blogs = [
  {
    id: 1,
    title: 'Grow Your Wealth with Investment Insurance',
    desc:
      'Grow your wealth while protecting your family. Investment-linked insurance plans combine life cover with market-linked returns, helping your savings rise. Let First Advisors guide you toward smarter, secure financial growth.',
    image: blog1,
    href: '/blog-media#smart-investment-strategies',
  },
  {
    id: 2,
    title: 'Protect What Matters Most',
    desc:
      "Your family's happiness deserves protection. A family floater health plan covers everyone under one policy, keeping medical worries away. Let First Advisors help you choose the right family cover today.",
    image: blog2,
    href: '/blog-media#health-insurance-guide',
  },
  {
    id: 3,
    title: 'Secure Your Business Growth',
    desc:
      'Running a business means facing risks every day. Business insurance safeguards your assets, employees and operations against unexpected losses. Partner with First Advisors to keep your company growing with confidence.',
    image: blog3,
    href: '/blog-media#business-insurance-guide',
  },
];

export default blogs;