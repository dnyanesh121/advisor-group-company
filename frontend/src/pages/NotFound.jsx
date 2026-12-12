import { Link } from 'react-router-dom';
import Navbar from '../components/common/Navbar';
import Footer from '../components/common/Footer';
import '../css/CommonCss/HeroCta.css';
import '../css/NotFound.css';

// Shown for any path that is not a page of the site (see the catch-all route in App.jsx).
export default function NotFound() {
  return (
    <div>
      <Navbar />
      <main className="notfound">
        <h1>Page not found</h1>
        <p>The page you are looking for does not exist or has moved.</p>
        <Link className="hero__btn" to="/">
          Go to the homepage
        </Link>
      </main>
      <Footer />
    </div>
  );
}
