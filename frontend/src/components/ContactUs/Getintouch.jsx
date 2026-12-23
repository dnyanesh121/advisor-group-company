import { useEffect, useId, useRef, useState } from 'react';
import { MESSAGES, submitEnquiry } from '../../lib/enquiryApi';
import { startSlowNotice } from '../../lib/slowNotice';
import {
  FIX_FIELDS_MESSAGE,
  LIMITS,
  normaliseEnquiry,
  serverFieldErrors,
  validateEnquiry,
  validateField,
} from '../../lib/enquiryValidation';
import '../../css/ContactUs/Getintouch.css';
import emailIcon from '../../assets/ContactUs/email.png';
import phoneIcon from '../../assets/ContactUs/phone.png';
import sheildIcon from '../../assets/ContactUs/sheild.png';

const INFO_ITEMS = [
  { text: 'support@firstadvisorsinsurance.com', href: 'mailto:support@firstadvisorsinsurance.com', icon: emailIcon, },
  { text: '1800-890-9195 (Toll-Free)', href: 'tel:18008909195',  icon: phoneIcon, },
  { text: 'IRDAI registered broker — trusted by thousands across India',  icon: sheildIcon, },
];

const INITIAL = { name: '', email: '', mobile: '', subject: '', message: '' };
const FIELDS = Object.keys(INITIAL);

const GENERIC_ERROR = 'Something went wrong. Please try again.';

// Default onSubmit: sends the enquiry through the shared API client (VITE_API_URL, no fallback
// backend). It throws on failure, as custom onSubmit handlers may; `userMessage` carries a
// message that is safe to show to the visitor and `fieldErrors` the server's per-field errors.
const saveContact = async (values) => {
  const result = await submitEnquiry(values);
  if (!result.ok) {
    const err = new Error(result.message);
    err.userMessage = result.message;
    err.fieldErrors = result.fieldErrors;
    throw err;
  }
  return result;
};

/**
 * Reusable contact section (left info panel + right form).
 * Props:
 *  title (navy), highlight (red), subtitle        : section heading
 *  panelTitle, panelText, infoItems [{text, href?}] : left blue panel
 *  formTitle, formHint                            : form ka heading + chhota text
 *  buttonText                                     : default "Send Message"
 *  onSubmit(values) => Promise|void               : default: backend /api/contact pe save karta hai (src/lib/enquiryApi.js); throw = error
 *                                                   (called only after the field rules in src/lib/enquiryValidation.js pass)
 *  id                                             : section id
 */
export default function GetInTouch({
  title = 'Get in',
  highlight = 'Touch',
  subtitle = 'Have a question about insurance or need support? Our team is ready to assist you with quick, friendly guidance.',
  panelTitle = 'Need Support?',
  panelText = 'Send us a message and our team will get back to you as soon as possible. We’re here for all your insurance queries.',
  infoItems = INFO_ITEMS,
  formTitle = 'Send us a message',
  formHint = 'Fill in the form below and we’ll respond promptly.',
  buttonText = 'Send Message',
  onSubmit = saveContact,
  id,
}) {
  const uid = useId();
  const [form, setForm] = useState(INITIAL);
  const [status, setStatus] = useState('idle'); // idle | sending | success | error
  const [sentName, setSentName] = useState('');
  const [errorText, setErrorText] = useState(GENERIC_ERROR);
  const [slow, setSlow] = useState(false); // still sending after SLOW_NOTICE_MS
  const [errors, setErrors] = useState({});
  const inFlight = useRef(false);
  const statusRef = useRef(null);
  const [refusals, setRefusals] = useState(0); // refused submissions shown so far (see the effect below)

  // As in Contactus.jsx: after a refused submission the focus goes to the first invalid field, and
  // on a phone the summary under the button can then be out of view. Scroll it into view too, but
  // only on phone widths (the 520px layout) and only if the focused field stays visible below the
  // fixed navigation bar (html scroll-padding-top).
  useEffect(() => {
    const statusEl = statusRef.current;
    const field = document.activeElement;
    if (!refusals || !statusEl || !field || !statusEl.closest('form')?.contains(field)) return;
    if (!window.matchMedia('(max-width: 520px)').matches) return;
    const below = statusEl.getBoundingClientRect().bottom + 8 - window.innerHeight;
    if (below <= 0) return;
    const top = Number.parseFloat(getComputedStyle(document.documentElement).scrollPaddingTop) || 0;
    if (field.getBoundingClientRect().top - below >= top) window.scrollBy(0, below);
  }, [refusals]);

  const handleChange = (e) => {
    const { name, value } = e.target;
    setForm((f) => ({ ...f, [name]: value }));
    // A field already marked invalid is re-checked as the visitor types; the error goes once it is fixed.
    if (errors[name]) {
      const next = { ...errors };
      const message = validateField(name, value);
      if (message) next[name] = message;
      else delete next[name];
      setErrors(next);
      if (Object.keys(next).length === 0 && status === 'error' && errorText === FIX_FIELDS_MESSAGE) setStatus('idle');
    }
  };

  const showErrors = (formEl, next, text) => {
    setErrors(next);
    setErrorText(text);
    setStatus('error');
    const first = FIELDS.find((f) => next[f]);
    if (first && formEl) formEl.elements[first]?.focus();
    setRefusals((n) => n + 1);
  };

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (inFlight.current) return; // no duplicate requests while one is in progress
    const formEl = e.currentTarget;

    const found = validateEnquiry(form, FIELDS);
    if (Object.keys(found).length > 0) {
      showErrors(formEl, found, FIX_FIELDS_MESSAGE);
      return;
    }

    inFlight.current = true;
    setStatus('sending');
    // A slow answer (the API waking up) gets an explanation instead of silence. The form
    // fields are left as they are until a confirmed success.
    const cancelSlowNotice = startSlowNotice(() => setSlow(true));
    try {
      const values = normaliseEnquiry(form);
      await onSubmit(values);
      setSentName(values.name);
      setErrors({});
      setForm(INITIAL);
      setStatus('success');
    } catch (err) {
      const message = err && typeof err.userMessage === 'string' ? err.userMessage : GENERIC_ERROR;
      const server = serverFieldErrors(err && err.fieldErrors, FIELDS);
      if (Object.keys(server.errors).length > 0) {
        showErrors(formEl, server.errors, server.unshown ? message : FIX_FIELDS_MESSAGE);
      } else {
        setErrorText(message);
        setStatus('error');
      }
    } finally {
      cancelSlowNotice();
      setSlow(false);
      inFlight.current = false;
    }
  };

  const fid = (name) => `${uid}-${name}`;
  // aria-invalid / aria-describedby for a field, plus its inline message.
  const invalid = (name) => (errors[name] ? { 'aria-invalid': true, 'aria-describedby': fid(`${name}-error`) } : {});
  const fieldError = (name) =>
    errors[name] && (
      <span id={fid(`${name}-error`)} className="gt__error">
        {errors[name]}
      </span>
    );

  return (
    <section className="gt" id={id}>
      <h2 className="gt__heading">
        {title} {highlight && <span>{highlight}</span>}
      </h2>
      {subtitle && <p className="gt__sub">{subtitle}</p>}

      <div className="gt__card">
        {/* ---------- Left: info panel ---------- */}
        <aside className="gt__panel">
          <span className="gt__circle gt__circle--tl" aria-hidden="true" />
          <span className="gt__circle gt__circle--tr" aria-hidden="true" />
          <span className="gt__circle gt__circle--bl" aria-hidden="true" />
          <span className="gt__circle gt__circle--br" aria-hidden="true" />

          <div className="gt__panel-body">
            <h3 className="gt__panel-title">{panelTitle}</h3>
            <p className="gt__panel-text">{panelText}</p>
            <hr className="gt__rule" />

             <ul className="gt__info">
            {infoItems.map(({ text, href, icon }) => (
              <li key={text}>
                <span style={{width: '20px', height: '20px', borderRadius: '50%', background: '#fff'}}>
                <img
                  src={icon}
                  alt=""
                  className="gt__icon"
                />
                </span>
                {href ? (
                  <a href={href} style={{width: '207px'}}>{text}</a>
                ) : (
                  <span style={{width: '200px'}}>{text}</span>
                )}
              </li>
            ))}
          </ul>
          </div>
        </aside>

        {/* ---------- Right: form ---------- */}
        <form className="gt__form" onSubmit={handleSubmit} noValidate>
          <h3 className="gt__form-title">{formTitle}</h3>
          {formHint && <p className="gt__form-hint">{formHint}</p>}

          <div className="gt__row">
            <div className="gt__field">
              <label htmlFor={fid('name')}>Your Name</label>
              <input id={fid('name')} name="name" type="text" placeholder="Enter your name"
                value={form.name} onChange={handleChange} autoComplete="name" maxLength={LIMITS.name} required {...invalid('name')} />
              {fieldError('name')}
            </div>
            <div className="gt__field">
              <label htmlFor={fid('email')}>Your Email</label>
              <input id={fid('email')} name="email" type="email" placeholder="Enter your email"
                value={form.email} onChange={handleChange} autoComplete="email" inputMode="email" maxLength={LIMITS.email} required {...invalid('email')} />
              {fieldError('email')}
            </div>
          </div>

          <div className="gt__field">
            <label htmlFor={fid('mobile')}>Mobile Number</label>
            <input id={fid('mobile')} name="mobile" type="tel" inputMode="numeric"
              pattern="[0-9]{10}" maxLength={10} title="10-digit mobile number"
              placeholder="Enter your 10-digit mobile number"
              value={form.mobile} onChange={handleChange} autoComplete="tel-national" required {...invalid('mobile')} />
            {fieldError('mobile')}
          </div>

          <div className="gt__field">
            <label htmlFor={fid('subject')}>Subject</label>
            <input id={fid('subject')} name="subject" type="text" placeholder="What is this regarding?"
              value={form.subject} onChange={handleChange} maxLength={LIMITS.subject} {...invalid('subject')} />
            {fieldError('subject')}
          </div>

          <div className="gt__field">
            <label htmlFor={fid('message')}>Message</label>
            <textarea id={fid('message')} name="message" rows={3} placeholder="Write your message..."
              value={form.message} onChange={handleChange} maxLength={LIMITS.message} required {...invalid('message')} />
            {fieldError('message')}
          </div>

          <div className="gt__actions">
            <button type="submit" className="gt__btn" disabled={status === 'sending'}>
              {status === 'sending' ? 'Sending…' : buttonText}
            </button>

            <p ref={statusRef} className={`gt__status gt__status--${status}`} role="status" aria-live="polite">
              {status === 'success' &&
                `Thank you${sentName ? `, ${sentName}` : ''}! We’ve received your enquiry. Our team will contact you shortly.`}
              {status === 'sending' && slow && MESSAGES.slow}
              {status === 'error' && errorText}
            </p>
          </div>
        </form>
      </div>
    </section>
  );
}