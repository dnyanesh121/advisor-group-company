import Navbar from '../components/common/Navbar.jsx';
import HeroSlider from '../components/common/HeroSection.jsx';
import OurServices from '../components/OurServices.jsx';
import MissionVision from '../components/MissionVision.jsx';
import FoundersStory from '../components/FounderStory.jsx';
import BlogsMedia from '../components/BlogsMedia.jsx';
import OurPresence from '../components/OurPresence.jsx';
import Footer from '../components/common/Footer.jsx';
import OurPartners from '../components/OurPartners.jsx';
import MainContent from '../components/common/MainContent.jsx';
import { SITE_NAME } from '../config/seo.js';

export default function Home() {
  return (
    <>
      <Navbar />
      <MainContent>
        {/* The page's only <h1> (finding B7); the hero slides use <h2>. */}
        <h1 className="sr-only">{SITE_NAME}</h1>
        <HeroSlider />
        <OurServices />
        <OurPartners />
        <MissionVision />
        <FoundersStory />
        <BlogsMedia />
        <OurPresence />
      </MainContent>
      <Footer />
    </>
  );
}