import { useCallback, useEffect, useRef, useState } from 'react';
import '../../css/Loans/LoanProducts.css';
// 👇 apni images ke sahi path daalo
import homeLoanImg from '../../assets/LoanImg/HomeLoan.png';
import personalLoanImg from '../../assets/LoanImg/Personal.png';
import businessLoanImg from '../../assets/LoanImg/Business.png';
import loanPropertyImg from "../../assets/LoanImg/LoanProperty.png";
 
// Card text is general information only: no rates, fees, approval timelines, eligibility
// promises or lender names (those depend on the lender and are not confirmed here).
// Naya loan add karna ho to bas yahan ek object jod do — scroll apne aap ban jayega
const LOANS = [
  {
    id: 'home',
    title: 'Home Loan',
    desc:
      'Finance the purchase or construction of your home and repay it in instalments over a long tenure. We help you understand the options, documents and costs involved so you can compare offers with confidence. Approval and terms depend on the lender.',
    image: homeLoanImg,
  },
  {
    id: 'personal',
    title: 'Personal Loan',
    desc:
      'An unsecured loan for planned or urgent needs such as medical bills, education, travel or a family event. Borrow only what you can comfortably repay, and check the total cost, charges and repayment schedule before you sign.',
    image: personalLoanImg,
  },
  {
    id: 'business',
    title: 'Business Loan',
    desc:
      'Funds for working capital, inventory, equipment or expansion. We help you prepare business and financial documents and understand the repayment terms. Eligibility, amount and pricing are decided by the lender.',
    image: businessLoanImg,
  },
  {
    id: 'loan-against-property',
    title: 'Loan Against Property',
    desc:
      'Raise funds by pledging a residential or commercial property you own, for business or personal needs. Your property remains the security until the loan is repaid, so plan repayments carefully and read all terms before borrowing.',
    image: loanPropertyImg,
  },
];

export default function LoanProducts({ loans = LOANS }) {
  const trackRef = useRef(null);
  const [canPrev, setCanPrev] = useState(false);
  const [canNext, setCanNext] = useState(false);

  const updateArrows = useCallback(() => {
    const el = trackRef.current;
    if (!el) return;
    setCanPrev(el.scrollLeft > 4);
    setCanNext(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateArrows();
    const el = trackRef.current;
    el.addEventListener('scroll', updateArrows, { passive: true });
    window.addEventListener('resize', updateArrows);
    return () => {
      el.removeEventListener('scroll', updateArrows);
      window.removeEventListener('resize', updateArrows);
    };
  }, [updateArrows, loans.length]);

  const scrollByCard = (dir) => {
    const el = trackRef.current;
    const card = el.firstElementChild;
    if (!card) return;
    const gap = parseFloat(getComputedStyle(el).columnGap) || 0;
    el.scrollBy({ left: dir * (card.offsetWidth + gap), behavior: 'smooth' });
  };

  return (
    <section className="loans">
      <h2 className="loans__heading">
        Loan <span>Products</span>
      </h2>

      <div className="loans__wrap">
        {canPrev && (
          <button
            type="button"
            className="loans__arrow loans__arrow--prev"
            onClick={() => scrollByCard(-1)}
            aria-label="Previous loans"
          >
            ‹
          </button>
        )}

        {/* Scrollable region reachable by keyboard (finding B9): Tab focuses it, then the arrow
            keys scroll it; the label says what the region holds. */}
        <div
          className="loans__track"
          ref={trackRef}
          tabIndex={0}
          role="region"
          aria-label="Loan products"
        >
          {loans.map(({ id, title, desc, image }) => (
            <article key={id} className="loan-card">
              <img src={image} alt="" className="loan-card__img" />
              <div className="loan-card__body">
                <h3 className="loan-card__title">{title}</h3>
                <p className="loan-card__desc">{desc}</p>
                {/* Apply / View More buttons are hidden until real loan pages exist
                    (there are no /loans/<type> routes yet). */}
              </div>
            </article>
          ))}
        </div>

        {canNext && (
          <button
            type="button"
            className="loans__arrow loans__arrow--next"
            onClick={() => scrollByCard(1)}
            aria-label="Next loans"
          >
            ›
          </button>
        )}
      </div>
    </section>
  );
}