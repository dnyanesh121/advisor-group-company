import { useRef, useState } from 'react';
import '../css/Contact.css';
import { submitEnquiry } from '../lib/enquiryApi';

const INTERESTS = ['Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital'];

const EMPTY = { name: '', mobile: '', email: '', interest: '', message: '' };

// The API URL comes from VITE_API_URL (see src/lib/enquiryApi.js); there is no fallback backend.
// defaultInterest: optional; must exactly match one of INTERESTS (the backend business names),
// otherwise the dropdown starts empty. The visitor can still change it.
export default function ContactUs({ defaultInterest = '' }) {
  const initialInterest = INTERESTS.includes(defaultInterest) ? defaultInterest : '';
  const initial = { ...EMPTY, interest: initialInterest };

  const [form, setForm] = useState(initial);
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState({ type: 'idle', text: '' }); // idle | success | error
  const inFlight = useRef(false);

const handleChange = (e) =>
  setForm((f) => ({
    ...f,
    [e.target.name]: e.target.value,
  }));

const handleSubmit = async (e) => {
  e.preventDefault();
  if (inFlight.current) return; // no duplicate requests while one is in progress
  inFlight.current = true;

  setSending(true);
  setStatus({ type: 'idle', text: '' });

  try {
    const result = await submitEnquiry({ ...form, name: form.name.trim() });

    if (result.ok) {
      setStatus({
        type: 'success',
        text: 'Thank you, we’ve received your enquiry. Our team will contact you shortly.',
      });
      setForm(initial);
    } else {
      setStatus({ type: 'error', text: result.message });
    }
  } finally {
    inFlight.current = false;
    setSending(false);
  }
};

  return (
    <section className="contact">
      <h2 className="contact__heading">
        Contact <span>Us</span>
      </h2>

      <form className="contact__card" onSubmit={handleSubmit}>
        <div className="contact__grid">
          <div className="contact__field">
            <label htmlFor="c-name">Full Name</label>
            <input
              id="c-name"
              name="name"
              type="text"
              value={form.name}
              onChange={handleChange}
              autoComplete="name"
              required
            />
          </div>

          <div className="contact__field">
            <label htmlFor="c-mobile">Mobile Number</label>
            <input
              id="c-mobile"
              name="mobile"
              type="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              title="10 digit mobile number daalo"
              maxLength={10}
              value={form.mobile}
              onChange={handleChange}
              autoComplete="tel"
              required
            />
          </div>

          <div className="contact__field">
            <label htmlFor="c-email">Email Address</label>
            <input
              id="c-email"
              name="email"
              type="email"
              value={form.email}
              onChange={handleChange}
              autoComplete="email"
              required
            />
          </div>

          <div className="contact__field">
            <label htmlFor="c-interest">Interested in</label>
            <select
              id="c-interest"
              name="interest"
              value={form.interest}
              onChange={handleChange}
            >
              <option value="" />
              {INTERESTS.map((i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
          </div>

          <div className="contact__field contact__field--full">
            <label htmlFor="c-message">Message</label>
            <textarea
              id="c-message"
              name="message"
              rows={4}
              value={form.message}
              onChange={handleChange}
            />
          </div>
        </div>

        <button type="submit" className="contact__btn" disabled={sending}>
          {sending ? 'Sending…' : 'Submit Enquiry'}
        </button>

        <p className={`contact__status contact__status--${status.type}`} role="status" aria-live="polite">
          {status.text}
        </p>
      </form>
    </section>
  );
}