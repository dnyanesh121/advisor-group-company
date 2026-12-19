import Navbar from '../components/common/Navbar.jsx';
import InsuranceProducts from '../components/Insurance/InsuranceProducts.jsx';
import Footer from '../components/common/Footer.jsx';
import '../css/Insurance/InsurancePage.css';
import InsuranceHero from '../components/Insurance/InsuranceHero.jsx';
import OurPartners from '../components/OurPartners.jsx';
import FAQ from '../components/common/Faq.jsx';
import { DISCLAIMER_INSURANCE, insuranceFaqs } from '../js/Faqdata.js';
import ContactUs from '../components/Contactus.jsx';
import MainContent from '../components/common/MainContent.jsx';

export default function Insurance() {
  return (
    <>
      <Navbar />
      {/* <HeroSlider /> */}
      <MainContent>
        <div className="insurance-page">
          <InsuranceHero />
          <InsuranceProducts />
        </div>
        <OurPartners />
        <FAQ faqs={insuranceFaqs} disclaimer={DISCLAIMER_INSURANCE} />
        <ContactUs defaultInterest="Insurance" />
      </MainContent>
      <Footer />
    </>
  );
}