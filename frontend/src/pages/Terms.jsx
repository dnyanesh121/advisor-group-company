import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';
import MainContent from '../components/common/MainContent.jsx';
import LegalDocument from '../components/common/LegalDocument.jsx';
import { LEGAL_PAGES } from '../js/legal/index.js';

// /terms: the Terms and Conditions, from the company's official published text (src/js/legal).
export default function Terms() {
  return (
    <>
      <Navbar />
      <MainContent>
        <LegalDocument page={LEGAL_PAGES['/terms']} />
      </MainContent>
      <Footer />
    </>
  );
}
