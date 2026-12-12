import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import AboutImg from "../assets/AboutUs/about-us.jpg";
import FoundersStory from "../components/FounderStory";
import Footer from "../components/common/Footer";
import OurPartners from "../components/OurPartners";
import MissionVision from "../components/MissionVision";

export default function About() {
    return(
        <>
        <Navbar />
        <PageHero 
            title="About Us"
            image={AboutImg}
            overlayClass="event-overlay"
        />
        <MissionVision />
        <FoundersStory />
        <OurPartners />
        <Footer />
        </>
    )
}