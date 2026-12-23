// Blogs & Media articles (Blog/Media page). Original content written for First Advisors.
// Rules for editing: no promised returns, no guaranteed benefits or claim approvals, no
// statistics, testimonials or regulatory claims that cannot be verified. General information only.
//
// Shape: { slug, title, excerpt, image, author, date, href?, sections: [{ heading?, paragraphs?, list? }] }
// `slug` is the card's anchor id: /blog-media#<slug> opens that article (homepage cards link
// there). Keep slugs stable once published.
// `excerpt` is the card text; `sections` is the full article shown under "Read the full article".

import healthImg from '../assets/BlogImages/health-insurance.webp';
import investImg from '../assets/BlogImages/investment.webp';
import homeImg from '../assets/BlogImages/dream-home.webp';
import carImg from '../assets/BlogImages/car-insurance.webp';
import homeLoanImg from '../assets/BlogImages/home.webp';
import planningImg from '../assets/BlogImages/land-insurance.webp';
import businessImg from '../assets/BlogImages/Blog3.png';

export const ARTICLE_DISCLAIMER =
  'This article is for general information only and is not financial, tax or legal advice. Policy terms, premiums, loan conditions and investment outcomes vary by provider and by individual. Mutual fund and market-linked investments are subject to market risks; read all scheme- and policy-related documents carefully before deciding.';

const AUTHOR = 'First Advisor';
const DATE = 'November 27, 2025';

const articles = [
  {
    slug: 'health-insurance-guide',
    title: 'A Complete Guide to Choosing the Right Health Insurance',
    excerpt:
      'A medical emergency can disturb both your health and your savings. This guide explains how to compare health insurance plans, which policy terms deserve a close look, and how to choose cover that suits you and your family.',
    image: healthImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'Health insurance helps pay for hospital treatment so that an illness or accident does not force you to dip into long-term savings. With many plans available, the right choice depends less on the lowest premium and more on how well the policy fits your family, your health and your budget.',
        ],
      },
      {
        heading: 'Individual or family floater?',
        paragraphs: [
          'An individual policy gives each insured person their own sum insured. A family floater shares one sum insured among all members named in the policy. A floater can be convenient for young families, while older members or people with existing conditions may be better served by separate cover. Compare both options before deciding.',
        ],
      },
      {
        heading: 'Policy terms worth reading carefully',
        list: [
          'Sum insured: whether it is realistic for treatment costs in the city where you are likely to be treated.',
          'Waiting periods: for pre-existing diseases and specific treatments, and when cover for them begins.',
          'Room rent limits and co-payment clauses, which can reduce the amount the insurer pays.',
          'Pre- and post-hospitalisation cover, day-care procedures and any sub-limits on particular illnesses.',
          'The insurer’s network hospitals near you and the cashless and reimbursement claim process.',
          'Exclusions: what the policy does not cover, as listed in the policy wording.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Disclose your medical history fully and honestly in the proposal form; non-disclosure can affect claims later.',
          'Buy cover while you are healthy, as age and health conditions influence premiums and acceptance.',
          'Review your cover when your family grows or your circumstances change.',
          'Keep policy documents, the insurer’s helpline number and your health card easily accessible.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'The right health insurance plan is one you understand completely before you need it. Take time to read the policy wording, compare options on terms rather than price alone, and ask questions where anything is unclear. First Advisors can help you compare available plans and understand their terms so that you can make an informed decision.',
        ],
      },
    ],
  },
  {
    slug: 'smart-investment-strategies',
    title: 'Smart Investment Strategies for a Better Financial Future',
    excerpt:
      'Investing works best with a plan. Learn how clear goals, an emergency fund, sensible diversification and regular reviews can help you build a disciplined approach to growing your savings over time.',
    image: investImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'Good investing is rarely about finding a single perfect product. It is about matching your money to your goals, understanding the risks you are taking, and staying disciplined through market ups and downs. A simple, well-thought-out plan is usually easier to follow than a complicated one.',
        ],
      },
      {
        heading: 'Start with goals and time horizon',
        paragraphs: [
          'List what you are investing for, such as a child’s education, buying a home or retirement, and when you will need the money. Short-term goals generally call for more stable options, while long-term goals may allow for investments that fluctuate more in value. Your goals and time horizon should guide every investment decision.',
        ],
      },
      {
        heading: 'Build the foundation first',
        paragraphs: [
          'Before investing for growth, keep an emergency fund for unexpected expenses and make sure you have adequate life and health insurance. This protects your investments from being withdrawn at the wrong time because of an emergency.',
        ],
      },
      {
        heading: 'Diversify and invest regularly',
        paragraphs: [
          'Spreading money across different asset types, such as equity, debt and other instruments, can reduce the impact of any single investment performing poorly. Investing a fixed amount at regular intervals, for example through a Systematic Investment Plan (SIP) in mutual funds, builds discipline and avoids the need to time the market. Neither approach removes risk or guarantees returns.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Understand a product’s risks, costs, lock-in period and liquidity before investing.',
          'Read the scheme information document or policy terms; do not rely only on past performance.',
          'Avoid offers that promise unusually high or assured returns.',
          'Review your portfolio at least once a year and rebalance it when your goals change.',
          'Keep your KYC details and nominations up to date.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'A better financial future is built through clear goals, steady investing and regular reviews rather than quick wins. Mutual fund investments are subject to market risks, so choose investments that suit your risk profile. First Advisors can help you understand the available options and put together a plan that fits your needs.',
        ],
      },
    ],
  },
  {
    slug: 'buying-your-dream-home',
    title: 'Everything You Need to Know Before Buying Your Dream Home',
    excerpt:
      'Buying a home is one of the biggest financial decisions you will make. Before you book a property, plan your budget, check the legal paperwork, understand the full cost of ownership and protect your purchase.',
    image: homeImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'A home is both an emotional milestone and a long-term financial commitment. Careful preparation before you sign anything helps you avoid surprises and choose a property you can comfortably afford for years to come.',
        ],
      },
      {
        heading: 'Plan your budget realistically',
        paragraphs: [
          'Look beyond the property price. Include the down payment, stamp duty and registration charges, brokerage if any, interiors, moving costs and monthly maintenance. If you plan to take a home loan, make sure the EMI leaves enough room for your other expenses, savings and emergencies.',
        ],
      },
      {
        heading: 'Check the property and the paperwork',
        list: [
          'Verify the title and ownership documents, ideally with help from a qualified legal professional.',
          'For under-construction projects, check the project’s registration with the state real estate regulatory authority and the approved plans.',
          'Confirm the carpet area, possession timeline and what is included in the price in the written agreement.',
          'Visit the location at different times of day to assess connectivity, water supply and the neighbourhood.',
        ],
      },
      {
        heading: 'Protect your purchase',
        paragraphs: [
          'Home insurance can cover the structure and contents against risks such as fire and certain natural events, depending on the policy. If you have a home loan, consider life cover so that your family is not burdened with the loan in your absence. Read the policy terms to understand exactly what is covered.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'Your dream home should bring security, not financial stress. Set a realistic budget, verify every document and plan for the ongoing costs of ownership. First Advisors can guide you through financing and protection options so that you can move ahead with confidence.',
        ],
      },
    ],
  },
  {
    slug: 'car-insurance-explained',
    title: 'Car Insurance Explained: Coverage, Benefits & Tips',
    excerpt:
      'Car insurance is more than a legal requirement. Understand the difference between third-party and comprehensive cover, what add-ons can do, and how to make the claim process smoother when you need it.',
    image: carImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'In India, third-party motor insurance is mandatory for vehicles used on public roads. Many owners choose broader cover as well, because repairs after an accident, theft or damage can be expensive. Knowing what each type of policy covers helps you choose sensibly.',
        ],
      },
      {
        heading: 'Types of cover',
        list: [
          'Third-party liability: covers your legal liability for injury to others or damage to their property. It does not pay for damage to your own car.',
          'Comprehensive: includes third-party liability and also covers damage to your own vehicle from events listed in the policy, such as accidents, fire or theft.',
          'Standalone own-damage: covers your own vehicle and can be combined with a separate third-party policy.',
        ],
      },
      {
        heading: 'Add-ons and key terms',
        paragraphs: [
          'Optional add-ons such as zero depreciation, engine protection or roadside assistance can widen your cover for an additional premium. Also check the Insured Declared Value (IDV), deductibles and how the No Claim Bonus works on your policy, because these affect both your premium and what you receive in a claim.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Renew your policy before it expires to stay protected and keep any eligible No Claim Bonus.',
          'Inform the insurer promptly after an incident and follow the claim process described in your policy.',
          'Keep your registration certificate, driving licence and policy copy handy.',
          'Choose add-ons based on your car’s age and how you use it, not by default.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'The right car insurance balances adequate protection with a premium that suits you. Claims are assessed by the insurer according to the policy terms, so understanding those terms in advance avoids disappointment later. First Advisors can help you compare policies and add-ons before you buy or renew.',
        ],
      },
    ],
  },
  {
    slug: 'home-loans-first-time-buyers',
    title: 'Home Loans Made Simple: A Guide for First-Time Buyers',
    excerpt:
      'A home loan makes owning a home possible for many families. This guide explains eligibility, the documents lenders usually ask for, interest rate types and the questions every first-time borrower should ask.',
    image: homeLoanImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'For most first-time buyers, a home loan is a long-term commitment that can last many years. Understanding how lenders assess applications and how loans are priced helps you borrow an amount you can repay comfortably.',
        ],
      },
      {
        heading: 'How eligibility is assessed',
        paragraphs: [
          'Lenders typically consider your income and its stability, existing loans and EMIs, age, credit history and the property itself. A healthy credit history and a manageable level of existing debt can make the process smoother. The final loan amount, rate and terms are decided by the lender according to its own policies.',
        ],
      },
      {
        heading: 'Documents usually required',
        list: [
          'Identity and address proof, with KYC documents as requested by the lender.',
          'Income proof, such as salary slips and bank statements, or business financials if self-employed.',
          'Property documents, including the sale agreement and approvals.',
          'Details of existing loans, if any.',
        ],
      },
      {
        heading: 'Understand the cost of the loan',
        paragraphs: [
          'Interest rates may be fixed or floating; a floating rate can change during the loan tenure. Besides the interest rate, ask about processing fees, prepayment terms and any other charges. A longer tenure lowers the EMI but usually increases the total interest paid over the life of the loan.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Compare offers from more than one lender on total cost, not on the interest rate alone.',
          'Keep the EMI at a level that still leaves room for savings and emergencies.',
          'Read the sanction letter and loan agreement carefully before signing.',
          'Consider life insurance cover so that the loan does not become a burden on your family.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'A well-planned home loan can turn the goal of owning a home into a manageable commitment. Borrow within your means, understand every charge and keep your documents ready. First Advisors can help you understand your options and prepare your application.',
        ],
      },
    ],
  },
  {
    slug: 'smart-financial-planning',
    title: 'Building Wealth Through Smart Financial Planning',
    excerpt:
      'Wealth is built step by step: knowing where your money goes, protecting your family, investing with purpose and reviewing your plan regularly. Here is a practical framework to get started.',
    image: planningImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'Financial planning is the process of organising your income, expenses, protection and investments around the goals that matter to you. It does not require a large income to begin; it requires clarity and consistency.',
        ],
      },
      {
        heading: 'Know your current position',
        paragraphs: [
          'Start by tracking your monthly income and expenses, listing what you own and what you owe. This shows how much you can realistically save and which high-cost debts should be reduced first.',
        ],
      },
      {
        heading: 'Protect before you grow',
        paragraphs: [
          'An emergency fund, adequate health insurance and life cover for earning members form the base of any plan. They help ensure that an unexpected event does not undo years of saving. Property and other assets can also be protected through suitable general insurance.',
        ],
      },
      {
        heading: 'Invest with purpose',
        paragraphs: [
          'Link each investment to a specific goal and time frame. Long-term goals may suit growth-oriented investments that can fluctuate in value, while near-term goals usually need more stable options. Market-linked investments carry risk, and their returns are not guaranteed.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Automate savings on payday so that saving comes before spending.',
          'Keep nominations updated on bank accounts, investments and insurance policies.',
          'Review your plan at least once a year and after major life events such as marriage, a new child or a job change.',
          'Keep important financial documents organised and let a trusted family member know where they are.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'Building wealth is a long-term journey shaped by steady habits rather than quick decisions. With clear goals, the right protection and regular reviews, you can move towards your goals with greater confidence. First Advisors can help you bring insurance, investments and loans together into one coherent plan.',
        ],
      },
    ],
  },
  {
    slug: 'business-insurance-guide',
    title: 'Business Insurance: Protecting Your Company, People and Growth',
    excerpt:
      'Every business faces risks, from fire and theft to legal claims and interrupted operations. Learn which types of business insurance to consider, how to assess your needs and what to check before you buy.',
    image: businessImg,
    author: AUTHOR,
    date: DATE,
    sections: [
      {
        paragraphs: [
          'Running a business means taking risks every day. A fire at your premises, damage to stock, an injury to an employee or a claim from a customer can lead to costs that are difficult to absorb, particularly for small and growing businesses. Business insurance helps transfer part of these financial risks to an insurer, so that one unexpected event does not undo years of effort.',
        ],
      },
      {
        heading: 'Start with your risks',
        paragraphs: [
          'Before comparing policies, list what your business depends on: buildings, machinery, stock, vehicles, data, key people and customer relationships. Then think about what could go wrong, how likely it is and how much it could cost. This simple risk review shows which covers matter most for your business and helps you avoid paying for protection you do not need.',
        ],
      },
      {
        heading: 'Common types of business cover',
        list: [
          'Property or fire insurance: for buildings, machinery, furniture and stock against damage from fire and other perils named in the policy.',
          'Business interruption cover: for loss of income and continuing expenses when operations stop after an insured event, usually taken along with property insurance.',
          'Liability insurance: for legal liability to customers, visitors or the public for injury or property damage, including public, product and general liability policies.',
          'Employee-related cover: such as group health insurance and employees’ compensation insurance for work-related injuries.',
          'Professional indemnity: for businesses that give advice or professional services, against claims of negligence or errors.',
          'Marine and transit insurance: for goods while they are being transported.',
          'Commercial vehicle insurance: third-party cover is mandatory for vehicles used on public roads, and own-damage cover can be added.',
          'Cyber insurance: for losses that can follow a data breach or cyber attack, depending on the policy.',
        ],
      },
      {
        heading: 'What to check before you buy',
        paragraphs: [
          'Make sure the sum insured reflects the realistic value of what you are protecting, because under-insurance can reduce the amount paid in a claim. Read the exclusions, deductibles and any conditions, such as safety or security requirements, that you must follow. Disclose information about your business accurately in the proposal form, and tell the insurer when your premises, activities or assets change.',
        ],
      },
      {
        heading: 'Practical tips',
        list: [
          'Keep an up-to-date record of assets, stock and their values, with invoices where possible.',
          'Review your cover every year at renewal and whenever your business expands or changes.',
          'Maintain safety measures such as fire extinguishers, alarms and proper storage, and keep records of them.',
          'Understand the claim process in advance and keep policy documents and the insurer’s contact details easily accessible.',
        ],
      },
      {
        heading: 'Conclusion',
        paragraphs: [
          'Business insurance is not one product but a combination of covers chosen to match the risks your business actually faces. A thoughtful mix, reviewed regularly, helps you keep operating with greater confidence when something goes wrong. Claims are assessed by the insurer according to the policy terms, so understanding those terms in advance matters. First Advisors can help you identify the covers relevant to your business and compare options from insurers.',
        ],
      },
    ],
  },
];

export default articles;
