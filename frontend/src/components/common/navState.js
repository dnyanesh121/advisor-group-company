// State logic for the Navbar, kept free of React and the DOM so it can be unit-tested
// (tests/navbar.test.js). The dropdown and the mobile menu are visible only when this
// state says so: the CSS no longer opens the dropdown on :hover or :focus-within, which
// kept it open after a Back/Forward restore from the browser's back/forward cache.

export const CLOSED = Object.freeze({ menuOpen: false, ddOpen: false });

export function navReducer(state, action) {
  switch (action.type) {
    case 'toggleMenu': // hamburger (mobile)
      return { menuOpen: !state.menuOpen, ddOpen: false };
    case 'toggleDropdown': // "Our Businesses" button (click, Enter, Space)
      return { ...state, ddOpen: !state.ddOpen };
    case 'openDropdown': // mouse hover on desktop
      return state.ddOpen ? state : { ...state, ddOpen: true };
    case 'closeDropdown': // mouse leaves, focus leaves, click outside, Escape
      return state.ddOpen ? { ...state, ddOpen: false } : state;
    case 'closeAll': // link chosen, route changed, page restored from the back/forward cache
      return state.menuOpen || state.ddOpen ? CLOSED : state;
    default:
      return state;
  }
}

/** Top-level links: active only on their exact path. */
export const isLinkActive = (pathname, href) => pathname === href;

/** Business pages (same rule as before: the path prefix). */
export const isBusinessPath = (pathname, path) => pathname.startsWith(path);
