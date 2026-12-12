import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { pageMeta, NOT_FOUND } from '../../config/seo';

function setMeta(name, content) {
  let el = document.head.querySelector(`meta[name="${name}"]`);
  if (!content) {
    if (el) el.remove();
    return;
  }
  if (!el) {
    el = document.createElement('meta');
    el.setAttribute('name', name);
    document.head.appendChild(el);
  }
  el.setAttribute('content', content);
}

/** Sets the document title, meta description and (for unknown pages) noindex on every route change. */
export default function RouteMeta() {
  const { pathname } = useLocation();
  useEffect(() => {
    const meta = pageMeta(pathname);
    document.title = meta.title;
    setMeta('description', meta.description);
    // Netlify answers unknown paths with 200 (single-page app), so tell crawlers not to index them.
    setMeta('robots', meta === NOT_FOUND ? 'noindex' : '');
  }, [pathname]);
  return null;
}
