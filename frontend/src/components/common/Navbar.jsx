import { useEffect, useReducer, useRef, useState } from 'react';
import '../../css/CommonCss/Navbar.css';
import logo from '../../assets/BannerImg/logonew.png';
import { BUSINESSES } from '../../js/Site';
import { NavLink, useLocation } from 'react-router-dom';
import { CLOSED, navReducer, isLinkActive, isBusinessPath } from './navState';

const links = [
  { label: 'Home', href: '/' },
  { label: 'About Us', href: '/about'},
  { label: 'Events & News', href: '/event-news' },
  { label: 'Blogs & Media', href: '/blog-media' },
  { label: 'Career', href: '/career' },
  {label: 'Contact Us', href: '/contact-us'},
]

export default function Navbar() {
  const [{ menuOpen: open, ddOpen }, dispatch] = useReducer(navReducer, CLOSED);
  const [, setActive] = useState(null); // sirf hash links (#partners etc.) ke click ke liye
  const [scrolled, setScrolled] = useState(false);
  const ddRef = useRef(null);
  const ddBtnRef = useRef(null);
  const toggleRef = useRef(null);
  const lastPointer = useRef(null); // pointer type of the last press on the dropdown button
  const { pathname, key: locationKey } = useLocation();

  // Active underline URL se decide hoti hai (taaki Insurance page par Home pe red line na aaye)
  const isBusinessPage = BUSINESSES.some((b) => isBusinessPath(pathname, b.path));
  const isActive = (href) => isLinkActive(pathname, href);

  // Scroll karte hi navbar ko white background + shadow do
  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 10);
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // Close everything when the route changes (link, Back/Forward inside the app).
  useEffect(() => {
    dispatch({ type: 'closeAll' });
  }, [pathname, locationKey]);

  // Back/Forward can restore this page from the browser's back/forward cache with the
  // menu state of the moment it was left: close everything again.
  useEffect(() => {
    const onPageShow = (event) => {
      if (event.persisted) dispatch({ type: 'closeAll' });
    };
    window.addEventListener('pageshow', onPageShow);
    return () => window.removeEventListener('pageshow', onPageShow);
  }, []);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (ddRef.current && !ddRef.current.contains(event.target)) {
        dispatch({ type: 'closeDropdown' });
      }
    };
    document.addEventListener('click', handleClickOutside);
    return () => document.removeEventListener('click', handleClickOutside);
  }, []);

  // Escape closes the dropdown (focus back on its button), otherwise the mobile menu.
  useEffect(() => {
    if (!ddOpen && !open) return undefined;
    const onKeyDown = (event) => {
      if (event.key !== 'Escape') return;
      if (ddOpen) {
        const focusWasInside = ddRef.current && ddRef.current.contains(document.activeElement);
        dispatch({ type: 'closeDropdown' });
        if (focusWasInside) ddBtnRef.current?.focus();
      } else {
        dispatch({ type: 'closeAll' });
        toggleRef.current?.focus();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [ddOpen, open]);

  const closeMenu = () => dispatch({ type: 'closeAll' });

  return (
    <header className={`navbar ${scrolled || open ? 'is-scrolled' : ''}`}>
      <div className="navbar__inner">

        {/* Logo */}
        <NavLink
          to="/"
          className="navbar__logo"
          aria-label="1Advisor home"
          onClick={closeMenu}
        >
          <img src={logo} alt="1Advisor - Your Happiness, Our Commitment" />
        </NavLink>

        {/* Mobile Hamburger */}
        <button
          ref={toggleRef}
          type="button"
          className={`navbar__toggle ${open ? 'is-open' : ''}`}
          onClick={() => dispatch({ type: 'toggleMenu' })}
          aria-label="Toggle menu"
          aria-expanded={open}
          aria-controls="navbar-menu"
        >
          <span />
          <span />
          <span />
        </button>

        {/* Navigation */}
        <nav id="navbar-menu" className={`navbar__menu ${open ? 'is-open' : ''}`}>
          <ul>
            {links.slice(0, 1).map((link) => (
              <li key={link.label}>
                <a
                  href={link.href}
                  className={isActive(link.href) ? 'active' : ''}
                  onClick={() => {
                    setActive(link.label);
                    closeMenu();
                  }}
                >
                  {link.label}
                </a>
              </li>
            ))}

            {/* Our Businesses Dropdown */}
            <li
              ref={ddRef}
              className={`dd ${ddOpen ? 'open' : ''}`}
              // Hover opens it for a mouse on desktop only (a tap must not open and toggle at once).
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse' && window.innerWidth > 860) dispatch({ type: 'openDropdown' });
              }}
              onPointerLeave={(e) => {
                if (e.pointerType === 'mouse' && window.innerWidth > 860) dispatch({ type: 'closeDropdown' });
              }}
              // Keyboard: close when focus moves past the last item (Tab) or back out of the menu.
              onBlur={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget)) dispatch({ type: 'closeDropdown' });
              }}
            >
              <button
                ref={ddBtnRef}
                type="button"
                className={`dd-btn ${isBusinessPage ? 'active' : ''}`}
                onPointerDown={(e) => {
                  lastPointer.current = e.pointerType;
                }}
                onClick={() => {
                  // Desktop mouse: hovering already opened it, so the click keeps it open.
                  // Keyboard (Enter/Space, no pointer) and touch toggle it.
                  const desktopMouse = lastPointer.current === 'mouse' && window.innerWidth > 860;
                  lastPointer.current = null;
                  dispatch({ type: desktopMouse ? 'openDropdown' : 'toggleDropdown' });
                }}
                aria-expanded={ddOpen}
                aria-controls="businesses-menu"
              >
                Our Businesses
                <span className="dd-arrow">▾</span>
              </button>

              <ul id="businesses-menu" className="dd-menu">
                {BUSINESSES.map((business) => (
                  <li key={business.path}>
                    <a
                      href={business.path}
                      className={isBusinessPath(pathname, business.path) ? 'active' : ''}
                      onClick={closeMenu}
                    >
                      {business.name}
                    </a>
                  </li>
                ))}
              </ul>
            </li>

            {/* Remaining Navigation Links */}
            {links.slice(1).map((link) => (
              <li key={link.label}>
                <a
                  href={link.href}
                  className={isActive(link.href) ? 'active' : ''}
                  onClick={() => {
                    setActive(link.label);
                    closeMenu();
                  }}
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        </nav>

      </div>
    </header>
  );
}