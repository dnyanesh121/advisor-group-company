import '../../css/CommonCss/HeroSlider.css';
import HeroCta from './HeroCta';

/**
 * Reusable static hero (HeroSlider ke same CSS classes use karta hai).
 * Props: image, label (red text), text (navy text), title (page heading for screen readers and
 * search engines when the hero shows no text: rendered as a visually hidden <h1>).
 */
export default function PageHero({ image, label, text, title, id, buttonText, href, newTab, overlayClass = "" }) {
  const hasVisibleHeading = Boolean(label || text);
  return (
    <section className="hero" id={id}>
      {/* .hero__slide ko slider ke CSS ki wajah se is-active chahiye (warna opacity 0 rahegi) */}
      <div className={`hero__slide is-active ${overlayClass}`}>
        <img className="hero__img" src={image} alt="" />
        <div className="hero__fade" />
        <div className="hero__content">
          {hasVisibleHeading ? (
            <h1>
              <span className="hero__label">{label}</span>{' '}
              <span className="hero__text">{text}</span>
            </h1>
          ) : (
            title && <h1 className="sr-only">{title}</h1>
          )}
          <HeroCta text={buttonText} href={href} newTab={newTab} />
        </div>
      </div>
    </section>
  );
}