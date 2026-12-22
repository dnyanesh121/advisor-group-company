import ContactUs from "../components/Contactus";
import FAQ from "../components/common/Faq";
import Navbar from "../components/common/Navbar";
import DigitalSolutions from "../components/WebDigital/DigitalSolutions";
import WebHero from "../components/WebDigital/WebHero";
import Footer from '../components/common/Footer';
import { DISCLAIMER_WebDigital, webDigitalFaqs } from "../js/Faqdata";
import MainContent from '../components/common/MainContent.jsx';

export default function WebDigital() {
    return(
        <>
        <Navbar />
        <MainContent>
            <WebHero />
            <DigitalSolutions />
            <FAQ faqs={webDigitalFaqs} disclaimer={DISCLAIMER_WebDigital} />
            <ContactUs defaultInterest="Web and Digital" />
        </MainContent>
        <Footer />
        </>
    )
}