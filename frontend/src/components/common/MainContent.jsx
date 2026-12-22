/**
 * The page's single <main> landmark (finding B8). The skip link (SkipLink.jsx) targets its id;
 * tabIndex -1 lets the skip link move keyboard focus here without adding a tab stop.
 */
export const MAIN_CONTENT_ID = 'main-content';

export default function MainContent({ className, children }) {
  return (
    <main id={MAIN_CONTENT_ID} tabIndex={-1} className={className}>
      {children}
    </main>
  );
}
