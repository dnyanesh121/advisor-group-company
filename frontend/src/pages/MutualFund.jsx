import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';
import MutualHero from '../components/MutualFund/MutualHero';
import MutualFunds from '../components/MutualFund/MutualInvest';
import ReturnsCalculator from '../components/MutualFund/ReturnsCalculator';
import FAQ from '../components/common/Faq';
import { mutualFundFaqs, DISCLAIMER_MF } from '../js/Faqdata';
import ContactUs from '../components/Contactus';
import MainContent from '../components/common/MainContent.jsx';

export default function MutualFund() {
  return (
    <>
      <Navbar />

      <MainContent>
        <MutualHero />
        <MutualFunds />
        <ReturnsCalculator />
        <FAQ faqs={mutualFundFaqs} disclaimer={DISCLAIMER_MF} />
        <ContactUs defaultInterest="Mutual Funds" />
      </MainContent>
      <Footer />
    </>
  );
}