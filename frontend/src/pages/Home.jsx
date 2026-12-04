import Navbar from '../components/common/Navbar.jsx';
import HeroSlider from '../components/common/HeroSection.jsx';
import OurServices from '../components/OurServices.jsx';
import MissionVision from '../components/MissionVision.jsx';
import FoundersStory from '../components/FounderStory.jsx';
import BlogsMedia from '../components/BlogsMedia.jsx';
import OurPresence from '../components/OurPresence.jsx';
import Footer from '../components/common/Footer.jsx';
import OurPartners from '../components/OurPartners.jsx';

export default function Home() {
  return (
    <>
      <div className="frame">
        <Navbar />
        <HeroSlider />
      </div>

      <OurServices />
      <OurPartners />
      <MissionVision />
      <FoundersStory />
      <BlogsMedia />
      <OurPresence />
      <Footer />
    </>
  );
}