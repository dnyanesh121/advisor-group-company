import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import '../../css/BlogsMedia/Latestarticles.css';
import ARTICLES, { ARTICLE_DISCLAIMER } from '../../js/Articles';

/**
 * Reusable article/blog card grid.
 * Props:
 *  title (navy), highlight (red)  : heading
 *  articles : [{ title, excerpt, image, author, date, href?, sections? }] (content: src/js/Articles.js)
 *  id       : section id (navbar scroll ke liye, jaise "blogs")
 *
 * Deep links: each card's id is its `slug`, so /blog-media#<slug> (used by the homepage blog
 * cards) scrolls to that article and opens its full text. Works on direct visits and refresh.
 */

// Opens the article whose slug is in the URL hash and scrolls it into view. Runs again once the
// page has loaded, because images above the grid can shift the layout after the first scroll.
function useOpenArticleFromHash(articles) {
  const { hash } = useLocation();

  useEffect(() => {
    let slug = '';
    try {
      slug = decodeURIComponent(hash.replace(/^#/, ''));
    } catch {
      return undefined;
    }
    if (!slug || !articles.some((a) => a.slug === slug)) return undefined;

    const el = document.getElementById(slug);
    if (!el) return undefined;
    const details = el.querySelector('details');
    if (details) details.open = true;

    const reveal = () => el.scrollIntoView({ block: 'start' });
    const frame = requestAnimationFrame(reveal);
    if (document.readyState !== 'complete') {
      window.addEventListener('load', reveal, { once: true });
    }
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('load', reveal);
    };
  }, [hash, articles]);
}
export default function LatestArticles({
  title = 'Discover Our',
  highlight = 'Latest Articles',
  articles = ARTICLES,
  id,
}) {
  useOpenArticleFromHash(articles);

  return (
    <section className="la" id={id}>
      <h2 className="la__heading">
        {title} {highlight && <span>{highlight}</span>}
      </h2>

      <div className="la__grid">
        {articles.map(({ slug, title: t, excerpt, image, author, date, href, sections }) => {
          const inner = (
            <>
              <span className="la-card__media">
                <img src={image} alt="" className="la-card__img" />
              </span>

              <div className="la-card__body">
                <h3 className="la-card__title">{t}</h3>
                <p className="la-card__excerpt">{excerpt}</p>

                {!href && sections?.length > 0 && (
                  <details className="la-card__more">
                    <summary className="la-card__toggle">Read the full article</summary>
                    <div className="la-card__article">
                      {sections.map((sec, i) => (
                        <div key={sec.heading || i} className="la-card__section">
                          {sec.heading && <h4>{sec.heading}</h4>}
                          {sec.paragraphs?.map((para) => <p key={para}>{para}</p>)}
                          {sec.list?.length > 0 && (
                            <ul>
                              {sec.list.map((item) => <li key={item}>{item}</li>)}
                            </ul>
                          )}
                        </div>
                      ))}
                    </div>
                  </details>
                )}

                <span className="la-card__meta">
                  <span className="la-card__author">{author}</span>
                  <span className="la-card__date">{date}</span>
                </span>
              </div>
            </>
          );
          return href ? (
            <a key={t} id={slug} href={href} className="la-card la-card--link">
              {inner}
            </a>
          ) : (
            <article key={t} id={slug} className="la-card">
              {inner}
            </article>
          );
        })}
      </div>

      {ARTICLE_DISCLAIMER && <p className="la__disclaimer">{ARTICLE_DISCLAIMER}</p>}
    </section>
  );
}