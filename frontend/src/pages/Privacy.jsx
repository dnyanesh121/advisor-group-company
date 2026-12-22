import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';
import MainContent from '../components/common/MainContent.jsx';
import LegalDocument from '../components/common/LegalDocument.jsx';
import { LEGAL_PAGES } from '../js/legal/index.js';

// /privacy: the Privacy Policy, from the company's official published text (src/js/legal).
export default function Privacy() {
  return (
    <>
      <Navbar />
      <MainContent>
        <LegalDocument page={LEGAL_PAGES['/privacy']} />
      </MainContent>
      <Footer />
    </>
  );
}
