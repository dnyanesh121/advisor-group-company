import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import ContactImg from "../assets/BannerImg/Contact-us.webp";
import GetInTouch from "../components/ContactUs/Getintouch";
import Offices from "../components/ContactUs/Offices";
import RegulatoryInfo from "../components/ContactUs/RegulatoryInfo";
import Footer from "../components/common/Footer";
import MainContent from '../components/common/MainContent.jsx';

export default function ContactUs() {
    return(
        <div>
        <Navbar />
        <MainContent>
            <PageHero  
                title="Contact Us"
                image={ContactImg}
                overlayClass="event-overlay"
            />
            <GetInTouch />
            <Offices />
            <RegulatoryInfo />
        </MainContent>
        <Footer />
        </div>
    )
}