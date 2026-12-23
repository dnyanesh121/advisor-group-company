import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import EventImg from "../assets/BannerImg/EventNews.webp"
import Footer from "../components/common/Footer";
import CultureGallery from "../components/EventNews/Culturegallery";
import MainContent from '../components/common/MainContent.jsx';

export default function EventNews() {
    return(
        <>
        <Navbar />
        <MainContent>
            <PageHero 
                title="Events and News"
              image={EventImg}
              overlayClass="event-overlay"
            />
            <CultureGallery />
        </MainContent>
        <Footer />
        </>
    )
}