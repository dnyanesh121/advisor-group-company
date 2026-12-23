import Navbar from "../components/common/Navbar";
import PageHero from "../components/common/PageHero";
import blogMediaImg from "../assets/BlogImages/blog-banner.webp"
import LatestArticles from "../components/BlogsMedia/Latestarticles";
import Footer from "../components/common/Footer";
import MainContent from '../components/common/MainContent.jsx';

export default function BlogMedia() {
    return(
        <>
        <Navbar />
        <MainContent>
            <PageHero 
                title="Blogs and Media"
              image={blogMediaImg}
              overlayClass="event-overlay"
            />
            <LatestArticles />
        </MainContent>
        <Footer />
        </>
    )
}