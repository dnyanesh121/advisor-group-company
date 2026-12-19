import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import AboutImg from "../assets/AboutUs/about-us.jpg";
import FoundersStory from "../components/FounderStory";
import Footer from "../components/common/Footer";
import OurPartners from "../components/OurPartners";
import MissionVision from "../components/MissionVision";
import MainContent from '../components/common/MainContent.jsx';

export default function About() {
    return(
        <>
        <Navbar />
        <MainContent>
            <PageHero 
                title="About Us"
                image={AboutImg}
                overlayClass="event-overlay"
            />
            <MissionVision />
            <FoundersStory />
            <OurPartners />
        </MainContent>
        <Footer />
        </>
    )
}