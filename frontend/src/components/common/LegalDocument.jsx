import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { lastUpdated } from '../../js/legal/index.js';
import '../../css/Legal.css';

/** Route of the page that shows an official document in full. */
const DOC_ROUTES = { 'Privacy Policy': '/privacy', 'Terms and Conditions': '/terms' };

/** One run of text: plain, <strong>, a line break, or a mailto:/tel: link (as in the source). */
function Segment({ seg }) {
  if (typeof seg === 'string') return seg;
  if (seg.strong !== undefined) return <strong>{seg.strong}</strong>;
  if (seg.br) return <br />;
  if (/^(mailto|tel):/.test(seg.href)) return <a href={seg.href}>{seg.text}</a>;
  return seg.text;
}

function Inline({ value }) {
  const segs = Array.isArray(value) ? value : [value];
  return segs.map((seg, i) => <Segment key={i} seg={seg} />);
}

function Section({ section }) {
  return (
    <section className="legal__section">
      {section.heading && <h2>{section.heading}</h2>}
      {section.blocks.map((block, i) =>
        block.ul ? (
          <ul key={i}>
            {block.ul.map((item, j) => (
              <li key={j}>
                <Inline value={item} />
              </li>
            ))}
          </ul>
        ) : (
          <p key={i}>
            <Inline value={block.p} />
          </p>
        ),
      )}
    </section>
  );
}

/** Where the text comes from: the document's own meta line, or (chosen sections) the sources. */
function Sources({ parts }) {
  const isWhole = parts.length === 1 && parts[0].sections === parts[0].doc.sections;
  if (isWhole) return <p className="legal__meta">{parts[0].doc.meta.join(' | ')}</p>;
  return (
    <p className="legal__meta">
      Source:{' '}
      {parts.map(({ doc, sections }, i) => (
        <Fragment key={doc.title}>
          {i > 0 && '; '}
          <Link to={DOC_ROUTES[doc.title]}>{doc.title}</Link>, {sections.map((s) => `section ${s.heading.split('.')[0]}`).join(', ')}
          {` (${doc.meta[0]}, ${lastUpdated(doc)})`}
        </Fragment>
      ))}
    </p>
  );
}

/** A legal page: heading, sources, then the official sections exactly as published. */
export default function LegalDocument({ page }) {
  return (
    <article className="legal">
      <h1>{page.title}</h1>
      <Sources parts={page.parts} />
      {page.parts.flatMap(({ doc, sections }) => sections.map((s) => <Section key={`${doc.title}/${s.heading}`} section={s} />))}
    </article>
  );
}
