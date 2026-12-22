import { MAIN_CONTENT_ID } from './MainContent.jsx';

/**
 * "Skip to main content" (finding B8, WCAG 2.4.1 Bypass Blocks): the first focusable element on
 * every page. Hidden until focused with the keyboard, then shown above the fixed navbar.
 */
export default function SkipLink() {
  return (
    <a className="skip-link" href={`#${MAIN_CONTENT_ID}`}>
      Skip to main content
    </a>
  );
}
