import { Routes, Route } from 'react-router-dom';
import Home from './pages/Home.jsx';
import Insurance from './pages/Insurance.jsx';
import MutualFund from './pages/MutualFund.jsx';
import Loans from './pages/Loans.jsx';
import RealEstate from './pages/RealEstate.jsx';
import WebDigital from './pages/WebDigital.jsx';
import EventNews from './pages/EventNews.jsx';
import BlogMedia from './pages/BlogMedia.jsx';
import Career from "./pages/Careeer.jsx"
import ContactUs from './pages/ContactUs.jsx';
import About from './pages/About.jsx';
import NotFound from './pages/NotFound.jsx';
import Privacy from './pages/Privacy.jsx';
import Grievance from './pages/Grievance.jsx';
import Disclaimer from './pages/Disclaimer.jsx';
import Terms from './pages/Terms.jsx';
import RouteMeta from './components/common/RouteMeta.jsx';
import SkipLink from './components/common/SkipLink.jsx';

export default function App() {
  return (
    <>
    <RouteMeta />
    {/* First focusable element on every page (finding B8). */}
    <SkipLink />
    <Routes>
      <Route path="/" element={<Home />} />
      <Route path="/insurance" element={<Insurance />} />
      <Route path="/mutual-funds" element={<MutualFund />} />
      <Route path="/loans" element={<Loans />} />
      <Route path='/real-estate' element={<RealEstate />} />
      <Route path='/web-digital' element={<WebDigital />} />
      <Route path='/about' element={<About />} />
      <Route path='/event-news' element={<EventNews />} />
      <Route path='/blog-media' element={<BlogMedia />} />
      <Route path='career' element={<Career />} />
      <Route path='contact-us' element={<ContactUs />} />
      <Route path='/privacy' element={<Privacy />} />
      <Route path='/grievance' element={<Grievance />} />
      <Route path='/disclaimer' element={<Disclaimer />} />
      <Route path='/terms' element={<Terms />} />
      <Route path='*' element={<NotFound />} />
    </Routes>
    </>
  );
}