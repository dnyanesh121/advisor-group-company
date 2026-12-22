import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';
import MainContent from '../components/common/MainContent.jsx';
import LegalDocument from '../components/common/LegalDocument.jsx';
import { LEGAL_PAGES } from '../js/legal/index.js';

// /disclaimer: the Disclaimer, from the company's official published text (src/js/legal).
export default function Disclaimer() {
  return (
    <>
      <Navbar />
      <MainContent>
        <LegalDocument page={LEGAL_PAGES['/disclaimer']} />
      </MainContent>
      <Footer />
    </>
  );
}
