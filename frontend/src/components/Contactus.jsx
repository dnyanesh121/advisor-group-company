import { useEffect, useRef, useState } from 'react';
import '../css/Contact.css';
import { MESSAGES, submitEnquiry } from '../lib/enquiryApi';
import { startSlowNotice } from '../lib/slowNotice';
import {
  FIX_FIELDS_MESSAGE,
  LIMITS,
  normaliseEnquiry,
  serverFieldErrors,
  validateEnquiry,
  validateField,
} from '../lib/enquiryValidation';

const INTERESTS = ['Insurance', 'Mutual Funds', 'Loans', 'Real Estate', 'Web and Digital'];

const EMPTY = { name: '', mobile: '', email: '', interest: '', message: '' };
const FIELDS = Object.keys(EMPTY);
const RULES = { interests: INTERESTS };

// The API URL comes from VITE_API_URL (see src/lib/enquiryApi.js); there is no fallback backend.
// Field rules: src/lib/enquiryValidation.js (the backend enforces the same rules again).
// defaultInterest: optional; must exactly match one of INTERESTS (the backend business names),
// otherwise the dropdown starts empty. The visitor can still change it.
export default function ContactUs({ defaultInterest = '' }) {
  const initialInterest = INTERESTS.includes(defaultInterest) ? defaultInterest : '';
  const initial = { ...EMPTY, interest: initialInterest };

  const [form, setForm] = useState(initial);
  const [errors, setErrors] = useState({});
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState({ type: 'idle', text: '' }); // idle | info | success | error
  const inFlight = useRef(false);
  const statusRef = useRef(null);
  const [refusals, setRefusals] = useState(0); // refused submissions shown so far (see the effect below)

  // After a refused submission the focus goes to the first invalid field. On a phone the summary
  // under the button can then be out of view: scroll it into view too, but only if the focused
  // field stays visible below the fixed navigation bar (html scroll-padding-top).
  useEffect(() => {
    const status = statusRef.current;
    const field = document.activeElement;
    if (!refusals || !status || !field || !status.closest('form')?.contains(field)) return;
    if (!window.matchMedia('(max-width: 560px)').matches) return; // phones only (Contact.css layout)
    const below = status.getBoundingClientRect().bottom + 8 - window.innerHeight;
    if (below <= 0) return;
    const top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    if (field.getBoundingClientRect().top - below >= top) window.scrollBy(0, below);
  }, [refusals]);

const handleChange = (e) => {
  const { name, value } = e.target;
  setForm((f) => ({
    ...f,
    [name]: value,
  }));
  // A field already marked invalid is re-checked as the visitor types; the error goes once it is fixed.
  if (errors[name]) {
    const next = { ...errors };
    const message = validateField(name, value, RULES);
    if (message) next[name] = message;
    else delete next[name];
    setErrors(next);
    if (Object.keys(next).length === 0 && status.text === FIX_FIELDS_MESSAGE) setStatus({ type: 'idle', text: '' });
  }
};

const showErrors = (formEl, next, text) => {
  setErrors(next);
  setStatus({ type: 'error', text });
  const first = FIELDS.find((f) => next[f]);
  if (first && formEl) formEl.elements[first]?.focus();
  setRefusals((n) => n + 1);
};

const handleSubmit = async (e) => {
  e.preventDefault();
  if (inFlight.current) return; // no duplicate requests while one is in progress
  const formEl = e.currentTarget;

  const found = validateEnquiry(form, FIELDS, RULES);
  if (Object.keys(found).length > 0) {
    showErrors(formEl, found, FIX_FIELDS_MESSAGE);
    return;
  }

  inFlight.current = true;
  setSending(true);
  setStatus({ type: 'idle', text: '' });
  // A slow answer (the API waking up) gets an explanation instead of silence; the result
  // below replaces it. The form fields are left as they are until a confirmed success.
  const cancelSlowNotice = startSlowNotice(() => setStatus({ type: 'info', text: MESSAGES.slow }));

  try {
    const result = await submitEnquiry(normaliseEnquiry(form));

    if (result.ok) {
      setStatus({
        type: 'success',
        text: 'Thank you, we’ve received your enquiry. Our team will contact you shortly.',
      });
      setErrors({});
      setForm(initial);
    } else {
      const server = serverFieldErrors(result.fieldErrors, FIELDS);
      if (Object.keys(server.errors).length > 0) {
        showErrors(formEl, server.errors, server.unshown ? result.message : FIX_FIELDS_MESSAGE);
      } else {
        setStatus({ type: 'error', text: result.message });
      }
    }
  } finally {
    cancelSlowNotice();
    inFlight.current = false;
    setSending(false);
  }
};

  // aria-invalid / aria-describedby for a field, plus its inline message.
  const invalid = (name) => (errors[name] ? { 'aria-invalid': true, 'aria-describedby': `c-${name}-error` } : {});
  const fieldError = (name) =>
    errors[name] && (
      <span id={`c-${name}-error`} className="contact__error">
        {errors[name]}
      </span>
    );

  return (
    <section className="contact">
      <h2 className="contact__heading">
        Contact <span>Us</span>
      </h2>

      <form className="contact__card" onSubmit={handleSubmit} noValidate>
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
              maxLength={LIMITS.name}
              required
              {...invalid('name')}
            />
            {fieldError('name')}
          </div>

          <div className="contact__field">
            <label htmlFor="c-mobile">Mobile Number</label>
            <input
              id="c-mobile"
              name="mobile"
              type="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              title="10-digit mobile number"
              maxLength={10}
              value={form.mobile}
              onChange={handleChange}
              autoComplete="tel-national"
              required
              {...invalid('mobile')}
            />
            {fieldError('mobile')}
          </div>

          <div className="contact__field">
            <label htmlFor="c-email">Email Address</label>
            <input
              id="c-email"
              name="email"
              type="email"
              inputMode="email"
              value={form.email}
              onChange={handleChange}
              autoComplete="email"
              maxLength={LIMITS.email}
              required
              {...invalid('email')}
            />
            {fieldError('email')}
          </div>

          <div className="contact__field">
            <label htmlFor="c-interest">Interested in</label>
            <select
              id="c-interest"
              name="interest"
              value={form.interest}
              onChange={handleChange}
              {...invalid('interest')}
            >
              <option value="" />
              {INTERESTS.map((i) => (
                <option key={i} value={i}>{i}</option>
              ))}
            </select>
            {fieldError('interest')}
          </div>

          <div className="contact__field contact__field--full">
            <label htmlFor="c-message">Message</label>
            <textarea
              id="c-message"
              name="message"
              rows={4}
              value={form.message}
              onChange={handleChange}
              maxLength={LIMITS.message}
              required
              {...invalid('message')}
            />
            {fieldError('message')}
          </div>
        </div>

        <button type="submit" className="contact__btn" disabled={sending}>
          {sending ? 'Sending…' : 'Submit Enquiry'}
        </button>

        <p ref={statusRef} className={`contact__status contact__status--${status.type}`} role="status" aria-live="polite">
          {status.text}
        </p>
      </form>
    </section>
  );
}
