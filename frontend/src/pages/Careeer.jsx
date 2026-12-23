import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import CareerImg from "../assets/BannerImg/Career.webp"
import CareerHighlights from "../components/Career/Careerhighlight";
import OpenPositions from "../components/Career/Openposition";
import Footer from "../components/common/Footer";
import MainContent from '../components/common/MainContent.jsx';

export default function Career() {
    return(
        <>
        <Navbar />
        <MainContent>
            <PageHero 
                title="Careers"
                image={CareerImg}
                overlayClass="event-overlay"
            />
            <CareerHighlights />
            <OpenPositions />
        </MainContent>
        <Footer />
        </>
    )
}